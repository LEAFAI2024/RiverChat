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
  `ALTER TABLE leaf_whatsapp_company.summary_state ADD COLUMN IF NOT EXISTS tracked_attempts integer NOT NULL DEFAULT 0`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.daily_summaries (
    tenant_id text NOT NULL,line_id uuid NOT NULL,identity_generation integer NOT NULL,
    local_date date NOT NULL,payload jsonb NOT NULL,checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id,line_id,identity_generation,local_date),
    FOREIGN KEY (tenant_id,line_id,identity_generation) REFERENCES leaf_whatsapp_company.identity_generations(tenant_id,line_id,generation) ON DELETE RESTRICT
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.summary_date_failures (
    tenant_id text NOT NULL,line_id uuid NOT NULL,identity_generation integer NOT NULL,
    local_date date NOT NULL,policy_revision integer NOT NULL,
    attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),last_error text NOT NULL,
    last_attempt timestamptz NOT NULL,
    PRIMARY KEY (tenant_id,line_id,identity_generation,local_date,policy_revision),
    FOREIGN KEY (tenant_id,line_id,identity_generation) REFERENCES leaf_whatsapp_company.identity_generations(tenant_id,line_id,generation) ON DELETE RESTRICT
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.summary_legacy_holds (
    tenant_id text NOT NULL,line_id uuid NOT NULL,identity_generation integer NOT NULL,
    policy_revision integer NOT NULL,enabled_at timestamptz NOT NULL,time_zone text NOT NULL,
    next_date date NOT NULL,attempts integer NOT NULL,last_error text,last_attempt timestamptz NOT NULL,
    PRIMARY KEY (tenant_id,line_id,identity_generation,policy_revision,last_attempt,attempts),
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
      | 'WHATSAPP_SUMMARY_RETRY_DEFERRED'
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
    let active = false;
    let discard = false;
    try {
      await client.query('BEGIN');
      active = true;
      await client.query(
        `SELECT p.line_id FROM leaf_whatsapp_company.line_policies p
         WHERE EXISTS (SELECT 1 FROM leaf_whatsapp_company.summary_state s
           WHERE s.tenant_id=p.tenant_id AND s.line_id=p.line_id AND s.attempts<>s.tracked_attempts)
         FOR UPDATE OF p`,
      );
      await client.query(
        `UPDATE leaf_whatsapp_company.summary_state SET tracked_attempts=0
         WHERE attempts=0 AND tracked_attempts>0 AND last_error IS NULL AND last_attempt IS NULL`,
      );
      await client.query(
        `WITH held AS (
           INSERT INTO leaf_whatsapp_company.summary_legacy_holds
             (tenant_id,line_id,identity_generation,policy_revision,enabled_at,time_zone,next_date,attempts,last_error,last_attempt)
           SELECT s.tenant_id,s.line_id,s.identity_generation,s.policy_revision,s.enabled_at,s.time_zone,s.next_date,s.attempts,s.last_error,s.last_attempt
           FROM leaf_whatsapp_company.summary_state s JOIN leaf_whatsapp_company.line_policies p USING (tenant_id,line_id)
           WHERE s.attempts>s.tracked_attempts AND s.last_attempt IS NOT NULL AND p.daily_summary_enabled
           ON CONFLICT (tenant_id,line_id,identity_generation,policy_revision,last_attempt,attempts)
           DO UPDATE SET attempts=summary_legacy_holds.attempts
           WHERE summary_legacy_holds.next_date=EXCLUDED.next_date
             AND summary_legacy_holds.enabled_at=EXCLUDED.enabled_at
             AND summary_legacy_holds.time_zone=EXCLUDED.time_zone
             AND summary_legacy_holds.last_error IS NOT DISTINCT FROM EXCLUDED.last_error
           RETURNING *
         ) UPDATE leaf_whatsapp_company.summary_state s SET
           next_date=CASE WHEN held.enabled_at=p.summary_enabled_at AND held.time_zone=p.time_zone
             THEN GREATEST(s.next_date,(held.last_attempt AT TIME ZONE held.time_zone)::date+1)
             ELSE (p.summary_enabled_at AT TIME ZONE p.time_zone)::date END,
           enabled_at=p.summary_enabled_at,time_zone=p.time_zone,policy_revision=p.revision,attempts=0,tracked_attempts=0
         FROM held JOIN leaf_whatsapp_company.line_policies p ON p.tenant_id=held.tenant_id AND p.line_id=held.line_id
         WHERE s.tenant_id=held.tenant_id AND s.line_id=held.line_id
           AND s.identity_generation=held.identity_generation AND s.policy_revision=held.policy_revision`,
        [],
      );
      await client.query('COMMIT');
      active = false;
      await client.query(
        `UPDATE leaf_whatsapp_company.summary_state s SET policy_revision=p.revision
         FROM leaf_whatsapp_company.line_policies p
         WHERE p.tenant_id=s.tenant_id AND p.line_id=s.line_id AND p.daily_summary_enabled
           AND p.summary_enabled_at=s.enabled_at AND p.time_zone=s.time_zone AND p.revision<>s.policy_revision
           AND EXISTS (SELECT 1 FROM leaf_whatsapp_company.summary_date_failures f
             WHERE f.tenant_id=s.tenant_id AND f.line_id=s.line_id AND f.identity_generation=s.identity_generation)`,
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.summary_state
           (tenant_id,line_id,identity_generation,enabled_at,time_zone,next_date,policy_revision)
         SELECT f.tenant_id,f.line_id,f.identity_generation,p.summary_enabled_at,p.time_zone,f.local_date+1,p.revision
         FROM leaf_whatsapp_company.summary_date_failures f
         JOIN leaf_whatsapp_company.line_policies p USING (tenant_id,line_id)
         WHERE p.daily_summary_enabled AND p.revision=f.policy_revision
           AND f.local_date=(p.summary_enabled_at AT TIME ZONE p.time_zone)::date
           AND f.attempts>=3 AND f.last_error='WHATSAPP_SUMMARY_PENDING'
           AND f.last_attempt<=$1::timestamptz-interval '10 minutes'
         ON CONFLICT DO NOTHING`,
        [now],
      );
      await client.query(
        `UPDATE leaf_whatsapp_company.summary_state s SET next_date=s.next_date+1
         FROM leaf_whatsapp_company.summary_date_failures f,leaf_whatsapp_company.line_policies p
         WHERE f.tenant_id=s.tenant_id AND f.line_id=s.line_id AND f.identity_generation=s.identity_generation
           AND f.local_date=s.next_date AND f.policy_revision=p.revision AND f.attempts>=3
           AND f.last_error='WHATSAPP_SUMMARY_PENDING' AND f.last_attempt<=$1::timestamptz-interval '10 minutes'
           AND p.tenant_id=s.tenant_id AND p.line_id=s.line_id AND p.revision=s.policy_revision
           AND p.daily_summary_enabled AND p.summary_enabled_at=s.enabled_at AND p.time_zone=s.time_zone`,
        [now],
      );
      // A post-hold source update permits a bounded new attempt; the old failed snapshot is unknown.
      // generate() compares the full snapshot hash before calling the model and keeps the old summary on failure.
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
            AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.summary_legacy_holds h
              WHERE h.tenant_id=g.tenant_id AND h.line_id=g.line_id AND h.identity_generation=g.generation
                AND h.enabled_at=p.summary_enabled_at AND h.time_zone=p.time_zone
                AND candidate.local_date<=(h.last_attempt AT TIME ZONE h.time_zone)::date
                AND NOT EXISTS (
                  SELECT 1 FROM leaf_whatsapp_company.daily_summaries previous
                  JOIN leaf_whatsapp_company.messages changed ON changed.tenant_id=previous.tenant_id
                    AND changed.line_id=previous.line_id AND changed.identity_generation=previous.identity_generation
                    AND changed.updated_at>h.last_attempt
                    AND ((changed.source_timestamp AT TIME ZONE p.time_zone)::date=previous.local_date
                      OR EXISTS (SELECT 1 FROM jsonb_array_elements(previous.payload->'sourceRefs') ref
                        WHERE ref->>'chatId'=changed.chat_id AND ref->>'messageId'=changed.message_id))
                  WHERE previous.tenant_id=g.tenant_id AND previous.line_id=g.line_id
                    AND previous.identity_generation=g.generation AND previous.local_date=candidate.local_date))
            AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.summary_date_failures f
              WHERE f.tenant_id=g.tenant_id AND f.line_id=g.line_id AND f.identity_generation=g.generation
                AND f.policy_revision=p.revision AND f.local_date=candidate.local_date
                AND (f.attempts>=3 OR f.last_attempt>$1::timestamptz-interval '10 minutes'))
        ) repair ON true
        WHERE p.daily_summary_enabled AND g.lifecycle IN ('active','disconnected')
          AND (s.policy_revision IS DISTINCT FROM p.revision OR s.attempts=s.tracked_attempts)
          AND (repair.local_date IS NOT NULL AND repair.local_date<COALESCE(s.next_date,(p.summary_enabled_at AT TIME ZONE p.time_zone)::date)
            OR NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.summary_date_failures f
              WHERE f.tenant_id=g.tenant_id AND f.line_id=g.line_id AND f.identity_generation=g.generation
                AND f.policy_revision=p.revision AND f.local_date=COALESCE(s.next_date,(p.summary_enabled_at AT TIME ZONE p.time_zone)::date)
                AND (f.attempts>=3 OR f.last_attempt>$1::timestamptz-interval '10 minutes')))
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
    } catch (error) {
      if (active) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          discard = true;
          throw new WhatsAppCompanyPolicyRollbackError(error, rollbackError);
        }
      }
      throw error;
    } finally {
      client.release(discard);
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
    onFailure: (error: unknown, client: WhatsAppCompanyPolicyClient) => Promise<boolean>,
    now: Date,
  ): Promise<'generated' | 'empty'> {
    const client = await this.pool.connect();
    const key = JSON.stringify(['company-whatsapp-summary', ...scope(job), date]);
    let locked = false;
    let active = false;
    let reserved = false;
    let previousAttempt: { attempts: number; last_error: string; last_attempt: Date } | undefined;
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
        AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.summary_state s
          WHERE s.tenant_id=g.tenant_id AND s.line_id=g.line_id AND s.identity_generation=g.generation
            AND s.policy_revision=p.revision AND s.attempts>s.tracked_attempts)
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
      await client.query('BEGIN');
      active = true;
      await check(true);
      await client.query(
        `INSERT INTO leaf_whatsapp_company.summary_state
          (tenant_id,line_id,identity_generation,enabled_at,time_zone,next_date,policy_revision)
         VALUES($1,$2,$3,$4::timestamptz,$5,$6::date,$7) ON CONFLICT DO NOTHING`,
        [...scope(job), job.enabledAt, job.timeZone, job.nextDate ?? date, job.policyRevision],
      );
      const prior = await client.query<{
        attempts: number;
        last_error: string;
        last_attempt: Date;
      }>(
        `SELECT attempts,last_error,last_attempt FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3 AND local_date=$4::date AND policy_revision=$5 FOR UPDATE`,
        [...scope(job), date, job.policyRevision],
      );
      previousAttempt = prior.rows[0];
      const attempt = await client.query<{ attempts: number }>(
        `INSERT INTO leaf_whatsapp_company.summary_date_failures
          (tenant_id,line_id,identity_generation,local_date,policy_revision,attempts,last_error,last_attempt)
        VALUES($1,$2,$3,$4::date,$5,1,'WHATSAPP_SUMMARY_PENDING',$6)
        ON CONFLICT(tenant_id,line_id,identity_generation,local_date,policy_revision) DO UPDATE SET
          attempts=summary_date_failures.attempts+1,last_error=EXCLUDED.last_error,last_attempt=EXCLUDED.last_attempt
        WHERE summary_date_failures.attempts<3 AND summary_date_failures.last_attempt<=$6::timestamptz-interval '10 minutes'
        RETURNING attempts`,
        [...scope(job), date, job.policyRevision, now],
      );
      if (attempt.rows.length !== 1)
        throw new WhatsAppCompanySummaryError('WHATSAPP_SUMMARY_RETRY_DEFERRED');
      await client.query('COMMIT');
      active = false;
      reserved = true;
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
        `DELETE FROM leaf_whatsapp_company.summary_date_failures
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3 AND local_date=$4::date AND policy_revision=$5`,
        [...scope(job), date, job.policyRevision],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.summary_state(tenant_id,line_id,identity_generation,enabled_at,time_zone,next_date,last_error,policy_revision)
        VALUES($1,$2,$3,$4,$5,$6::date,NULL,$7) ON CONFLICT(tenant_id,line_id,identity_generation) DO UPDATE SET
        enabled_at=EXCLUDED.enabled_at,time_zone=EXCLUDED.time_zone,next_date=EXCLUDED.next_date,last_error=NULL,attempts=0,tracked_attempts=0,last_attempt=NULL,policy_revision=EXCLUDED.policy_revision`,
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
      if (reserved && !discard) {
        try {
          const recorded = await onFailure(error, client);
          if (!recorded) {
            if (previousAttempt) {
              await client.query(
                `UPDATE leaf_whatsapp_company.summary_date_failures SET attempts=$6,last_error=$7,last_attempt=$8
                 WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3 AND local_date=$4::date AND policy_revision=$5`,
                [
                  ...scope(job),
                  date,
                  job.policyRevision,
                  previousAttempt.attempts,
                  previousAttempt.last_error,
                  previousAttempt.last_attempt,
                ],
              );
            } else {
              await client.query(
                `DELETE FROM leaf_whatsapp_company.summary_date_failures
                 WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3 AND local_date=$4::date AND policy_revision=$5`,
                [...scope(job), date, job.policyRevision],
              );
            }
          }
        } catch (recordError) {
          if (recordError instanceof WhatsAppCompanyPolicyRollbackError) discard = true;
          failure = new WhatsAppSummaryCleanupError(failure, recordError);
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
    existingClient?: WhatsAppCompanyPolicyClient,
  ): Promise<void> {
    if (!/^WHATSAPP_[A-Z0-9_]+$/.test(code)) throw new Error('WHATSAPP_SUMMARY_ERROR_INVALID');
    const client = existingClient ?? (await this.pool.connect());
    let active = false;
    let discard = false;
    try {
      await client.query('BEGIN');
      active = true;
      const failure = await client.query<{ attempts: number }>(
        `UPDATE leaf_whatsapp_company.summary_date_failures f SET last_error=$5
        FROM leaf_whatsapp_company.line_policies p
        WHERE f.tenant_id=$1 AND f.line_id=$2 AND f.identity_generation=$3 AND f.local_date=$4::date
          AND f.policy_revision=$7 AND f.last_attempt=$6::timestamptz
          AND p.tenant_id=f.tenant_id AND p.line_id=f.line_id AND p.revision=$7 AND p.daily_summary_enabled
        RETURNING f.attempts`,
        [...scope(job), date, code, now, job.policyRevision],
      );
      if (failure.rows.length === 0) {
        await client.query('ROLLBACK');
        active = false;
        return;
      }
      await client.query(
        `INSERT INTO leaf_whatsapp_company.summary_state(tenant_id,line_id,identity_generation,enabled_at,time_zone,next_date,last_error,policy_revision,attempts,tracked_attempts,last_attempt)
        SELECT p.tenant_id,p.line_id,$3,p.summary_enabled_at,p.time_zone,$4::date,$5,p.revision,1,1,$6
        FROM leaf_whatsapp_company.line_policies p WHERE p.tenant_id=$1 AND p.line_id=$2 AND p.revision=$7 AND p.daily_summary_enabled FOR UPDATE OF p
        ON CONFLICT(tenant_id,line_id,identity_generation) DO UPDATE SET
        last_error=EXCLUDED.last_error,last_attempt=EXCLUDED.last_attempt,policy_revision=EXCLUDED.policy_revision,
        enabled_at=EXCLUDED.enabled_at,time_zone=EXCLUDED.time_zone,
        next_date=CASE WHEN summary_state.enabled_at=EXCLUDED.enabled_at AND summary_state.time_zone=EXCLUDED.time_zone
          THEN CASE WHEN $8::boolean AND summary_state.next_date=$9::date THEN summary_state.next_date+1 ELSE summary_state.next_date END
          ELSE EXCLUDED.next_date END,
        attempts=CASE WHEN summary_state.policy_revision=EXCLUDED.policy_revision THEN summary_state.attempts+1 ELSE 1 END,
        tracked_attempts=CASE WHEN summary_state.policy_revision=EXCLUDED.policy_revision THEN summary_state.attempts+1 ELSE 1 END
        WHERE summary_state.policy_revision<=EXCLUDED.policy_revision
          AND (summary_state.policy_revision<EXCLUDED.policy_revision OR summary_state.attempts<=summary_state.tracked_attempts)`,
        [
          ...scope(job),
          job.nextDate ?? date,
          code,
          now,
          job.policyRevision,
          failure.rows[0].attempts >= 3,
          date,
        ],
      );
      await client.query('COMMIT');
      active = false;
    } catch (error) {
      if (active) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          discard = true;
          throw new WhatsAppCompanyPolicyRollbackError(error, rollbackError);
        }
      }
      throw error;
    } finally {
      if (!existingClient) client.release(discard);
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
