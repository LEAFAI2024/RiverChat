import { createHash } from 'node:crypto';
import { whatsappSummarySource } from 'librechat-data-provider';
import type {
  WhatsAppDailySummary,
  WhatsAppMessage,
  WhatsAppSummarySourceRef,
} from 'librechat-data-provider';
import type {
  WhatsAppCompanyPolicyClient,
  WhatsAppCompanyPolicyPool,
} from './whatsappCompanyPolicy';
import { WhatsAppCompanyPolicyRollbackError } from './whatsappCompanyPolicy';
import { companyLineAccessSql } from './whatsappAccess';

export const WHATSAPP_COMPANY_SUMMARY_SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.summary_state (
    tenant_id text NOT NULL,line_id uuid NOT NULL,identity_generation integer NOT NULL,
    enabled_at timestamptz NOT NULL,time_zone text NOT NULL,next_date date NOT NULL,
    last_error text,attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),last_attempt timestamptz,policy_revision integer NOT NULL,
    PRIMARY KEY (tenant_id,line_id,identity_generation),
    FOREIGN KEY (tenant_id,line_id,identity_generation) REFERENCES leaf_whatsapp_company.identity_generations(tenant_id,line_id,generation) ON DELETE RESTRICT
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.daily_summaries (
    tenant_id text NOT NULL,line_id uuid NOT NULL,identity_generation integer NOT NULL,
    local_date date NOT NULL,payload jsonb NOT NULL,checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id,line_id,identity_generation,local_date),
    FOREIGN KEY (tenant_id,line_id,identity_generation) REFERENCES leaf_whatsapp_company.identity_generations(tenant_id,line_id,generation) ON DELETE RESTRICT
  )`,
];

export interface WhatsAppCompanySummarySchedule {
  tenantId: string;
  lineId: string;
  generation: number;
  policyRevision: number;
  timeZone: string;
  enabledAt: string;
  nextDate: string | null;
  lastError: string | null;
  repairDate: string | null;
}

export interface WhatsAppCompanySummarySnapshot {
  messages: WhatsAppMessage[];
  sourceRefs: WhatsAppSummarySourceRef[];
  hash: string;
}

interface ScheduleRow {
  tenant_id: string;
  line_id: string;
  generation: number;
  revision: number;
  time_zone: string;
  summary_enabled_at: Date;
  next_date: string | null;
  last_error: string | null;
  repair_date: string | null;
}

export class WhatsAppCompanySummaryError extends Error {
  constructor(
    readonly code:
      | 'WHATSAPP_SUMMARY_CONSENT_CHANGED'
      | 'WHATSAPP_SUMMARY_RUNNING'
      | 'WHATSAPP_SUMMARY_SOURCES_CHANGED'
      | 'WHATSAPP_SUMMARY_UNLOCK_FAILED',
  ) {
    super(code);
    this.name = 'WhatsAppCompanySummaryError';
  }
}

const scope = (job: Pick<WhatsAppCompanySummarySchedule, 'tenantId' | 'lineId' | 'generation'>) => [
  job.tenantId,
  job.lineId,
  job.generation,
];

/** Summaries belong to the company phone generation, independently of employee accounts. */
export class WhatsAppCompanySummaryStore {
  constructor(private readonly pool: WhatsAppCompanyPolicyPool) {}

  async schedules(now: Date): Promise<WhatsAppCompanySummarySchedule[]> {
    const client = await this.pool.connect();
    try {
      const rows = await client.query<ScheduleRow>(
        `SELECT p.tenant_id,p.line_id,g.generation,p.revision,p.time_zone,p.summary_enabled_at,
        CASE WHEN s.enabled_at=p.summary_enabled_at AND s.time_zone=p.time_zone THEN s.next_date::text END AS next_date,
        CASE WHEN s.enabled_at=p.summary_enabled_at AND s.time_zone=p.time_zone THEN s.last_error END AS last_error,
        repair.local_date::text AS repair_date
        FROM leaf_whatsapp_company.line_policies p
        JOIN leaf_whatsapp_company.identity_generations g USING (tenant_id,line_id)
        LEFT JOIN leaf_whatsapp_company.summary_state s ON s.tenant_id=g.tenant_id AND s.line_id=g.line_id AND s.identity_generation=g.generation
        LEFT JOIN LATERAL (
          SELECT min(candidate.local_date) AS local_date FROM (
            SELECT (m.source_timestamp AT TIME ZONE p.time_zone)::date AS local_date
            FROM leaf_whatsapp_company.messages m
            LEFT JOIN leaf_whatsapp_company.daily_summaries d ON d.tenant_id=m.tenant_id AND d.line_id=m.line_id
              AND d.identity_generation=m.identity_generation AND d.local_date=(m.source_timestamp AT TIME ZONE p.time_zone)::date
            WHERE m.tenant_id=g.tenant_id AND m.line_id=g.line_id AND m.identity_generation=g.generation AND NOT m.removed
              AND d.local_date IS NULL AND (m.source_timestamp AT TIME ZONE p.time_zone)::date<s.next_date
            UNION ALL
            SELECT d.local_date FROM leaf_whatsapp_company.daily_summaries d
            WHERE d.tenant_id=g.tenant_id AND d.line_id=g.line_id AND d.identity_generation=g.generation
              AND EXISTS(SELECT 1 FROM leaf_whatsapp_company.messages m WHERE m.tenant_id=d.tenant_id AND m.line_id=d.line_id AND m.identity_generation=d.identity_generation
                AND m.updated_at>d.checked_at AND ((m.source_timestamp AT TIME ZONE p.time_zone)::date=d.local_date
                  OR EXISTS(SELECT 1 FROM jsonb_array_elements(d.payload->'sourceRefs') ref WHERE ref->>'chatId'=m.chat_id AND ref->>'messageId'=m.message_id)))
          ) candidate WHERE candidate.local_date>=(p.summary_enabled_at AT TIME ZONE p.time_zone)::date
        ) repair ON true
        WHERE p.daily_summary_enabled AND g.lifecycle IN ('active','disconnected')
          AND (s.policy_revision IS DISTINCT FROM p.revision OR s.attempts<3)
          AND (s.policy_revision IS DISTINCT FROM p.revision OR s.last_attempt IS NULL OR s.last_attempt<=$1::timestamptz-interval '10 minutes')
        ORDER BY p.tenant_id,p.line_id`,
        [now],
      );
      return rows.rows.map((row) => ({
        tenantId: row.tenant_id,
        lineId: row.line_id,
        generation: row.generation,
        policyRevision: row.revision,
        timeZone: row.time_zone,
        enabledAt: row.summary_enabled_at.toISOString(),
        nextDate: row.next_date,
        lastError: row.last_error,
        repairDate: row.repair_date,
      }));
    } finally {
      client.release();
    }
  }

  async snapshot(
    client: WhatsAppCompanyPolicyClient,
    job: Pick<WhatsAppCompanySummarySchedule, 'tenantId' | 'lineId' | 'generation' | 'timeZone'>,
    date: string,
  ): Promise<WhatsAppCompanySummarySnapshot> {
    const result = await client.query<{ payload: WhatsAppMessage }>(
      `SELECT payload FROM leaf_whatsapp_company.messages
      WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3 AND NOT removed
      AND (source_timestamp AT TIME ZONE $4)::date=$5::date ORDER BY chat_id COLLATE "C",message_id COLLATE "C"`,
      [...scope(job), job.timeZone, date],
    );
    const digest = createHash('sha256').update(JSON.stringify([date, job.timeZone]));
    const messages: WhatsAppMessage[] = [];
    const sourceRefs: WhatsAppSummarySourceRef[] = [];
    for (const { payload } of result.rows) {
      const serialized = JSON.stringify(whatsappSummarySource(payload));
      digest.update(JSON.stringify(serialized));
      messages.push(payload);
      sourceRefs.push({
        chatId: payload.chatId,
        messageId: payload.id,
        hash: createHash('sha256').update(serialized).digest('hex'),
      });
    }
    return { messages, sourceRefs, hash: digest.digest('hex') };
  }

  async generate(
    job: WhatsAppCompanySummarySchedule,
    date: string,
    nextDate: string,
    build: (
      snapshot: WhatsAppCompanySummarySnapshot,
      authorize: () => Promise<void>,
    ) => Promise<WhatsAppDailySummary | null>,
  ): Promise<'generated' | 'empty'> {
    const client = await this.pool.connect();
    const key = JSON.stringify(['company-whatsapp-summary', ...scope(job), date]);
    let locked = false;
    let active = false;
    let discard = false;
    let outcome: 'generated' | 'empty' | undefined;
    let failure: Error | undefined;
    const check = async (lock = false) => {
      const rows = await client.query(
        `SELECT p.line_id FROM leaf_whatsapp_company.line_policies p
        JOIN leaf_whatsapp_company.identity_generations g USING (tenant_id,line_id)
        WHERE p.tenant_id=$1 AND p.line_id=$2 AND g.generation=$3 AND p.daily_summary_enabled
        AND p.revision=$4 AND p.time_zone=$5 AND p.summary_enabled_at=$6::timestamptz
        AND g.lifecycle IN ('active','disconnected')
        AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.summary_state s
          WHERE s.tenant_id=g.tenant_id AND s.line_id=g.line_id AND s.identity_generation=g.generation
            AND s.enabled_at=p.summary_enabled_at AND s.time_zone=p.time_zone AND s.next_date<>$7::date)
        ${lock ? 'FOR UPDATE OF g,p' : ''}`,
        [...scope(job), job.policyRevision, job.timeZone, job.enabledAt, job.nextDate ?? date],
      );
      if (rows.rows.length !== 1)
        throw new WhatsAppCompanySummaryError('WHATSAPP_SUMMARY_CONSENT_CHANGED');
    };
    try {
      const lock = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
        [key],
      );
      if (lock.rows[0]?.locked !== true)
        throw new WhatsAppCompanySummaryError('WHATSAPP_SUMMARY_RUNNING');
      locked = true;
      await check();
      const snapshot = await this.snapshot(client, job, date);
      const previous = await client.query<{ payload: WhatsAppDailySummary }>(
        `SELECT payload FROM leaf_whatsapp_company.daily_summaries WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3 AND local_date=$4::date`,
        [...scope(job), date],
      );
      const summary =
        previous.rows[0]?.payload.sourceHash === snapshot.hash
          ? previous.rows[0].payload
          : await build(snapshot, () => check());
      if ((summary === null) !== (snapshot.messages.length === 0))
        throw new Error('WHATSAPP_SUMMARY_MODEL_OUTPUT_INVALID');
      if (
        summary &&
        (summary.date !== date ||
          summary.timeZone !== job.timeZone ||
          summary.sourceHash !== snapshot.hash)
      )
        throw new Error('WHATSAPP_SUMMARY_MODEL_OUTPUT_INVALID');
      await client.query('BEGIN');
      active = true;
      await check(true);
      const current = await this.snapshot(client, job, date);
      if (current.hash !== snapshot.hash)
        throw new WhatsAppCompanySummaryError('WHATSAPP_SUMMARY_SOURCES_CHANGED');
      if (summary)
        await client.query(
          `INSERT INTO leaf_whatsapp_company.daily_summaries(tenant_id,line_id,identity_generation,local_date,payload)
        VALUES($1,$2,$3,$4::date,$5::jsonb) ON CONFLICT(tenant_id,line_id,identity_generation,local_date) DO UPDATE SET payload=EXCLUDED.payload,checked_at=clock_timestamp()`,
          [...scope(job), date, JSON.stringify(summary)],
        );
      else
        await client.query(
          `DELETE FROM leaf_whatsapp_company.daily_summaries WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3 AND local_date=$4::date`,
          [...scope(job), date],
        );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.summary_state(tenant_id,line_id,identity_generation,enabled_at,time_zone,next_date,last_error,policy_revision)
        VALUES($1,$2,$3,$4,$5,$6::date,NULL,$7) ON CONFLICT(tenant_id,line_id,identity_generation) DO UPDATE SET
        enabled_at=EXCLUDED.enabled_at,time_zone=EXCLUDED.time_zone,next_date=EXCLUDED.next_date,last_error=NULL,attempts=0,last_attempt=NULL,policy_revision=EXCLUDED.policy_revision`,
        [...scope(job), job.enabledAt, job.timeZone, nextDate, job.policyRevision],
      );
      await client.query('COMMIT');
      active = false;
      outcome = summary ? 'generated' : 'empty';
    } catch (error) {
      failure = error instanceof Error ? error : new Error('WHATSAPP_COMPANY_SUMMARY_FAILED');
      if (active) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          discard = true;
          failure = new WhatsAppCompanyPolicyRollbackError(error, rollbackError);
        }
      }
    }
    try {
      if (locked) {
        const result = await client.query<{ unlocked: boolean }>(
          'SELECT pg_advisory_unlock(hashtextextended($1,0)) AS unlocked',
          [key],
        );
        if (result.rows[0]?.unlocked !== true)
          throw new WhatsAppCompanySummaryError('WHATSAPP_SUMMARY_UNLOCK_FAILED');
      }
    } catch (error) {
      discard = true;
      failure = new WhatsAppSummaryCleanupError(failure, error);
    } finally {
      client.release(discard);
    }
    if (failure) throw failure;
    if (!outcome) throw new Error('WHATSAPP_COMPANY_SUMMARY_FAILED');
    return outcome;
  }

  async recordFailure(
    job: WhatsAppCompanySummarySchedule,
    date: string,
    code: string,
    now: Date,
  ): Promise<void> {
    if (!/^WHATSAPP_[A-Z0-9_]+$/.test(code)) throw new Error('WHATSAPP_SUMMARY_ERROR_INVALID');
    const client = await this.pool.connect();
    try {
      await client.query(
        `INSERT INTO leaf_whatsapp_company.summary_state(tenant_id,line_id,identity_generation,enabled_at,time_zone,next_date,last_error,policy_revision,attempts,last_attempt)
        SELECT p.tenant_id,p.line_id,$3,p.summary_enabled_at,p.time_zone,$4::date,$5,p.revision,1,$6
        FROM leaf_whatsapp_company.line_policies p WHERE p.tenant_id=$1 AND p.line_id=$2 AND p.revision=$7 AND p.daily_summary_enabled FOR UPDATE OF p
        ON CONFLICT(tenant_id,line_id,identity_generation) DO UPDATE SET
        last_error=EXCLUDED.last_error,last_attempt=EXCLUDED.last_attempt,policy_revision=EXCLUDED.policy_revision,
        enabled_at=EXCLUDED.enabled_at,time_zone=EXCLUDED.time_zone,
        next_date=CASE WHEN summary_state.enabled_at=EXCLUDED.enabled_at AND summary_state.time_zone=EXCLUDED.time_zone THEN summary_state.next_date ELSE EXCLUDED.next_date END,
        attempts=CASE WHEN summary_state.policy_revision=EXCLUDED.policy_revision THEN summary_state.attempts+1 ELSE 1 END
        WHERE summary_state.policy_revision<=EXCLUDED.policy_revision`,
        [...scope(job), job.nextDate ?? date, code, now, job.policyRevision],
      );
    } finally {
      client.release();
    }
  }

  async read(
    tenantId: string,
    lineId: string,
    generation: number,
    userId: string,
    admin: boolean,
    before: string | null,
    client: WhatsAppCompanyPolicyClient,
  ): Promise<WhatsAppDailySummary[]> {
    const result = await client.query<{ payload: WhatsAppDailySummary }>(
      `SELECT d.payload FROM leaf_whatsapp_company.daily_summaries d
      WHERE d.tenant_id=$1 AND d.line_id=$2 AND d.identity_generation=$3
      AND ${companyLineAccessSql('d', '$4', '$5')}
      AND ($6::date IS NULL OR d.local_date<$6::date) ORDER BY d.local_date DESC LIMIT 21`,
      [tenantId, lineId, generation, userId, admin, before],
    );
    const items: WhatsAppDailySummary[] = [];
    for (const { payload } of result.rows) {
      const current = await this.snapshot(
        client,
        { tenantId, lineId, generation, timeZone: payload.timeZone },
        payload.date,
      );
      const stale = current.hash !== payload.sourceHash;
      items.push({
        ...payload,
        state: stale ? 'stale' : 'current',
        text: stale ? null : payload.text,
      });
    }
    return items;
  }
}

class WhatsAppSummaryCleanupError extends Error {
  constructor(
    readonly operationError: Error | undefined,
    readonly cleanupError: unknown,
  ) {
    super('WHATSAPP_SUMMARY_UNLOCK_FAILED');
    this.name = 'WhatsAppSummaryCleanupError';
  }
}
