import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppMessage, WhatsAppPage } from 'librechat-data-provider';
import type {
  WhatsAppDailySummary,
  WhatsAppSummarySettings,
  WhatsAppSummaryGeneration,
  WhatsAppSummarySourceRef,
} from 'librechat-data-provider';
import type { WhatsAppOwner } from './types';
import type { SummaryModel } from './summaryModel';
import { FoundationError, requireId } from '../foundation/types';
import { validateWhatsAppMessage } from './store';

export type SummaryAuthorization = (client: PoolClient) => Promise<void>;
export const summaryDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((date) => {
    const parsed = new Date(`${date}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
  });

export function localSummaryDate(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = (type: string) => parts.find((p) => p.type === type)?.value;
  return summaryDateSchema.parse(`${value('year')}-${value('month')}-${value('day')}`);
}

export function shiftSummaryDate(date: string, days: number): string {
  const value = new Date(`${summaryDateSchema.parse(date)}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function eligibleSummaryDate(now: Date, timeZone: string): string {
  const hour = Number(
    new Intl.DateTimeFormat('en', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(now),
  );
  const today = localSummaryDate(now, timeZone);
  return hour >= 22 ? today : shiftSummaryDate(today, -1);
}

function values(owner: WhatsAppOwner, accountId: string): string[] {
  return [requireId(owner.tenantId), requireId(owner.riverUserId), requireId(accountId)];
}

interface PreferencesRow {
  enabled: boolean;
  revision: number;
  time_zone: string;
  enabled_at: Date | null;
  next_date: string | null;
  last_error: string | null;
}

export interface SummaryDueAccount extends WhatsAppOwner {
  accountId: string;
  settings: WhatsAppSummarySettings;
}

function preferences(row: PreferencesRow): WhatsAppSummarySettings {
  return {
    enabled: row.enabled,
    revision: row.revision,
    time: '22:00',
    timeZone: row.time_zone,
    enabledAt: row.enabled_at?.toISOString() ?? null,
    nextDate: row.next_date,
    lastError: row.last_error,
  };
}

interface Snapshot {
  messages: WhatsAppMessage[];
  sourceRefs: WhatsAppSummarySourceRef[];
  hash: string;
}

export class WhatsAppSummaryStore {
  constructor(private readonly pool: Pool) {}

  private async transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let discard = false;
    try {
      await client.query('BEGIN');
      const result = await run(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        discard = true;
        throw rollbackError;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async bootstrap(): Promise<void> {
    await this.transaction(async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('leaf_whatsapp.summary.bootstrap'))",
      );
      await client.query(`
        CREATE TABLE IF NOT EXISTS leaf_whatsapp.summary_preferences (
          tenant_id text NOT NULL, river_user_id text NOT NULL, account_id text NOT NULL,
          enabled boolean NOT NULL DEFAULT false, revision integer NOT NULL DEFAULT 1 CHECK(revision > 0),
          time_zone text NOT NULL, enabled_at timestamptz, next_date date,
          last_error text, last_attempt timestamptz, attempts integer NOT NULL DEFAULT 0 CHECK(attempts >= 0),
          CHECK(NOT enabled OR (enabled_at IS NOT NULL AND next_date IS NOT NULL)),
          PRIMARY KEY(tenant_id,river_user_id,account_id),
          FOREIGN KEY(tenant_id,river_user_id,account_id) REFERENCES leaf_whatsapp.accounts ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS leaf_whatsapp.daily_summaries (
          tenant_id text NOT NULL, river_user_id text NOT NULL, account_id text NOT NULL,
          local_date date NOT NULL, payload jsonb NOT NULL,
          PRIMARY KEY(tenant_id,river_user_id,account_id,local_date),
          FOREIGN KEY(tenant_id,river_user_id,account_id) REFERENCES leaf_whatsapp.accounts ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS messages_summary_day ON leaf_whatsapp.messages
          (tenant_id,river_user_id,account_id,source_timestamp) WHERE NOT removed;
      `);
    });
  }

  private async account(
    client: PoolClient,
    owner: WhatsAppOwner,
    id: string,
    lock = false,
  ): Promise<string> {
    const row = await client.query<{ time_zone: string }>(
      `SELECT settings->>'timeZone' AS time_zone FROM leaf_whatsapp.accounts
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 ${lock ? 'FOR UPDATE' : ''}`,
      values(owner, id),
    );
    if (!row.rows[0]) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    const zone = row.rows[0].time_zone;
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone });
    } catch {
      throw new FoundationError('WHATSAPP_SETTINGS_INVALID');
    }
    return zone;
  }

  async settings(
    owner: WhatsAppOwner,
    id: string,
    authorize: SummaryAuthorization,
  ): Promise<WhatsAppSummarySettings> {
    return this.transaction(async (client) => {
      await authorize(client);
      const zone = await this.account(client, owner, id);
      const row = await client.query<PreferencesRow>(
        `SELECT *,next_date::text FROM leaf_whatsapp.summary_preferences WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
        values(owner, id),
      );
      await authorize(client);
      if (row.rows[0]) return preferences(row.rows[0]);
      return {
        enabled: false,
        revision: 0,
        time: '22:00',
        timeZone: zone,
        enabledAt: null,
        nextDate: null,
        lastError: null,
      };
    });
  }

  async setSettings(
    owner: WhatsAppOwner,
    id: string,
    enabled: boolean,
    expectedRevision: number,
    authorize: SummaryAuthorization,
    now = new Date(),
  ): Promise<WhatsAppSummarySettings> {
    if (
      !z.boolean().safeParse(enabled).success ||
      !z.number().int().nonnegative().safe().safeParse(expectedRevision).success
    )
      throw new FoundationError('WHATSAPP_SUMMARY_SETTINGS_INVALID');
    return this.transaction(async (client) => {
      await authorize(client);
      const zone = await this.account(client, owner, id, true);
      const existing = await client.query<PreferencesRow>(
        `SELECT *,next_date::text FROM leaf_whatsapp.summary_preferences WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 FOR UPDATE`,
        values(owner, id),
      );
      const old = existing.rows[0];
      if ((old ? old.revision : 0) !== expectedRevision)
        throw new FoundationError('WHATSAPP_REVISION_CONFLICT');
      const activation = enabled && !old?.enabled;
      const result = await client.query<PreferencesRow>(
        `
        INSERT INTO leaf_whatsapp.summary_preferences
          (tenant_id,river_user_id,account_id,enabled,revision,time_zone,enabled_at,next_date)
        VALUES($1,$2,$3,$4,1,$5,$6,$7::date)
        ON CONFLICT(tenant_id,river_user_id,account_id) DO UPDATE SET
          enabled=EXCLUDED.enabled,revision=summary_preferences.revision+1,time_zone=EXCLUDED.time_zone,
          enabled_at=EXCLUDED.enabled_at,next_date=EXCLUDED.next_date,last_error=NULL,last_attempt=NULL,attempts=0
        RETURNING *,next_date::text`,
        [
          ...values(owner, id),
          enabled,
          activation || !old ? zone : old.time_zone,
          activation ? now : (old?.enabled_at ?? null),
          activation ? localSummaryDate(now, zone) : (old?.next_date ?? null),
        ],
      );
      await authorize(client);
      return preferences(result.rows[0]);
    });
  }

  private async snapshot(
    client: PoolClient,
    owner: WhatsAppOwner,
    id: string,
    date: string,
    zone: string,
  ): Promise<Snapshot> {
    const messages: WhatsAppMessage[] = [];
    const sourceRefs: WhatsAppSummarySourceRef[] = [];
    const digest = createHash('sha256');
    const selectedChats = await client.query<{ chat_id: string }>(
      `SELECT chat_id FROM leaf_whatsapp.preferences
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND daily_summary_enabled=true
       ORDER BY chat_id COLLATE "C"`,
      values(owner, id),
    );
    const selectedChatIds = selectedChats.rows.map(({ chat_id }) => chat_id);
    digest.update(JSON.stringify([date, zone, selectedChatIds]));
    if (!selectedChatIds.length) return { messages, sourceRefs, hash: digest.digest('hex') };

    let after: { chatId: string; id: string } | undefined;
    while (true) {
      const page = await client.query<{ payload: WhatsAppMessage }>(
        `
        SELECT payload FROM leaf_whatsapp.messages WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
          AND NOT removed AND (source_timestamp AT TIME ZONE $4)::date=$5::date
          AND chat_id=ANY($6::text[])
          AND ($7::text IS NULL OR (chat_id,message_id)>($7::text COLLATE "C",$8::text COLLATE "C"))
        ORDER BY chat_id,message_id LIMIT 250`,
        [
          ...values(owner, id),
          zone,
          date,
          selectedChatIds,
          after?.chatId ?? null,
          after?.id ?? null,
        ],
      );
      for (const row of page.rows) {
        const message = validateWhatsAppMessage(row.payload);
        const serialized = JSON.stringify(message);
        digest.update(JSON.stringify(serialized));
        messages.push(message);
        sourceRefs.push({
          chatId: message.chatId,
          messageId: message.id,
          hash: createHash('sha256').update(serialized).digest('hex'),
        });
      }
      if (page.rows.length < 250) break;
      const last = messages[messages.length - 1];
      after = { chatId: last.chatId, id: last.id };
    }
    return { messages, sourceRefs, hash: digest.digest('hex') };
  }

  async list(
    owner: WhatsAppOwner,
    id: string,
    authorize: SummaryAuthorization,
    cursor?: string,
  ): Promise<WhatsAppPage<WhatsAppDailySummary>> {
    let after: string | null = null;
    if (cursor !== undefined) {
      if (cursor.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(cursor))
        throw new FoundationError('WHATSAPP_CURSOR_INVALID');
      try {
        if (Buffer.from(cursor, 'base64url').toString('base64url') !== cursor)
          throw new FoundationError('WHATSAPP_CURSOR_INVALID');
        const parsed = z
          .object({ scope: z.string(), date: summaryDateSchema })
          .strict()
          .parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
        if (
          parsed.scope !==
          createHash('sha256')
            .update(JSON.stringify(values(owner, id)))
            .digest('hex')
        )
          throw new Error('scope');
        after = parsed.date;
      } catch {
        throw new FoundationError('WHATSAPP_CURSOR_INVALID');
      }
    }
    return this.transaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await authorize(client);
      await this.account(client, owner, id);
      const rows = await client.query<{ payload: WhatsAppDailySummary }>(
        `
        SELECT payload FROM leaf_whatsapp.daily_summaries WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
        AND ($4::date IS NULL OR local_date<$4::date) ORDER BY local_date DESC LIMIT 21`,
        [...values(owner, id), after],
      );
      const items: WhatsAppDailySummary[] = [];
      for (const { payload } of rows.rows.slice(0, 20)) {
        const current = await this.snapshot(client, owner, id, payload.date, payload.timeZone);
        const stale = current.hash !== payload.sourceHash;
        items.push({
          ...payload,
          state: stale ? 'stale' : 'current',
          text: stale ? null : payload.text,
        });
      }
      await authorize(client);
      return {
        items,
        nextCursor:
          rows.rows.length > 20
            ? Buffer.from(
                JSON.stringify({
                  scope: createHash('sha256')
                    .update(JSON.stringify(values(owner, id)))
                    .digest('hex'),
                  date: items[items.length - 1].date,
                }),
              ).toString('base64url')
            : null,
      };
    });
  }

  /** A schedule revision is a durable consent fence, not an expired HTTP request. */
  async generate(
    owner: WhatsAppOwner,
    id: string,
    date: string,
    model: () => SummaryModel,
    authorize: SummaryAuthorization,
    scheduledRevision?: number,
  ): Promise<WhatsAppSummaryGeneration> {
    if (!summaryDateSchema.safeParse(date).success)
      throw new FoundationError('WHATSAPP_SUMMARY_DATE_INVALID');
    const lockKey = JSON.stringify(['whatsapp-summary', ...values(owner, id), date]);
    const client = await this.pool.connect();
    let discard = false;
    let transaction = false;
    let locked = false;
    let result: WhatsAppSummaryGeneration | undefined;
    let failure: Error | undefined;
    const check = async () => {
      await authorize(client);
      if (scheduledRevision !== undefined) {
        const consent = await client.query<{
          enabled: boolean;
          revision: number;
          next_date: string;
        }>(
          `SELECT enabled,revision,next_date::text FROM leaf_whatsapp.summary_preferences
           WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
          values(owner, id),
        );
        if (
          !consent.rows[0]?.enabled ||
          consent.rows[0].revision !== scheduledRevision ||
          consent.rows[0].next_date !== date
        )
          throw new FoundationError('WHATSAPP_SUMMARY_CONSENT_CHANGED');
      }
    };
    try {
      await check();
      const acquired = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
        [lockKey],
      );
      if (!acquired.rows[0]?.locked) throw new FoundationError('WHATSAPP_SUMMARY_RUNNING');
      locked = true;
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      transaction = true;
      const zone = await this.account(client, owner, id);
      const pref =
        scheduledRevision === undefined
          ? undefined
          : await client.query<{ time_zone: string }>(
              `SELECT time_zone FROM leaf_whatsapp.summary_preferences WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
              values(owner, id),
            );
      const timeZone = pref ? pref.rows[0].time_zone : zone;
      if (date > localSummaryDate(new Date(), timeZone))
        throw new FoundationError('WHATSAPP_SUMMARY_DATE_INVALID');
      const snapshot = await this.snapshot(client, owner, id, date, timeZone);
      const previous = await client.query<{ payload: WhatsAppDailySummary }>(
        `
        SELECT payload FROM leaf_whatsapp.daily_summaries WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND local_date=$4::date`,
        [...values(owner, id), date],
      );
      await client.query('COMMIT');
      transaction = false;
      await check();
      let outcome: WhatsAppSummaryGeneration;
      if (!snapshot.messages.length) outcome = { outcome: 'empty', date, messageCount: 0 };
      else if (previous.rows[0]?.payload.sourceHash === snapshot.hash)
        outcome = { outcome: 'unchanged', summary: previous.rows[0].payload };
      else {
        const generated = await model().summarize(snapshot.messages, check);
        const metrics = z
          .object({
            calls: z.number().int().positive().max(64),
            chunks: z.number().int().positive(),
          })
          .refine((m) => m.chunks <= m.calls)
          .safeParse({ calls: generated.calls, chunks: generated.chunks });
        if (!metrics.success) throw new FoundationError('WHATSAPP_SUMMARY_MODEL_OUTPUT_INVALID');
        const allowed = new Set(
          snapshot.sourceRefs.map((ref) => JSON.stringify([ref.chatId, ref.messageId])),
        );
        if (
          !generated.text.trim() ||
          !generated.citedRefs.length ||
          generated.citedRefs.some(
            (ref) => !allowed.has(JSON.stringify([ref.chatId, ref.messageId])),
          )
        )
          throw new FoundationError('WHATSAPP_SUMMARY_SOURCE_REF_INVALID');
        outcome = {
          outcome: 'generated',
          summary: {
            date,
            timeZone,
            state: 'current',
            text: generated.text,
            sourceHash: snapshot.hash,
            sourceRefs: snapshot.sourceRefs,
            citedRefs: generated.citedRefs,
            generatedAt: new Date().toISOString(),
            provenance: {
              kind: 'ai_generated',
              verified: false,
              model: 'gpt-4o',
              promptVersion: 'whatsapp-day-v1',
              calls: generated.calls,
              chunks: generated.chunks,
              messageCount: snapshot.messages.length,
              coverage: 'all_captured_messages_for_local_day',
              mediaUnderstanding: false,
            },
          },
        };
      }
      await client.query('BEGIN');
      transaction = true;
      await this.account(client, owner, id, true);
      await check();
      const current = await this.snapshot(client, owner, id, date, timeZone);
      if (current.hash !== snapshot.hash)
        throw new FoundationError('WHATSAPP_SUMMARY_SOURCES_CHANGED');
      if (outcome.outcome === 'generated')
        await client.query(
          `
        INSERT INTO leaf_whatsapp.daily_summaries(tenant_id,river_user_id,account_id,local_date,payload)
        VALUES($1,$2,$3,$4::date,$5::jsonb) ON CONFLICT(tenant_id,river_user_id,account_id,local_date)
        DO UPDATE SET payload=EXCLUDED.payload`,
          [...values(owner, id), date, JSON.stringify(outcome.summary)],
        );
      if (scheduledRevision !== undefined)
        await client.query(
          `
        UPDATE leaf_whatsapp.summary_preferences SET next_date=$4::date,last_error=NULL,last_attempt=NULL,attempts=0
        WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
          [...values(owner, id), shiftSummaryDate(date, 1)],
        );
      await authorize(client);
      await client.query('COMMIT');
      transaction = false;
      result = outcome;
    } catch (error) {
      failure =
        error instanceof Error ? error : new FoundationError('WHATSAPP_SUMMARY_REQUEST_FAILED');
      if (transaction) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          discard = true;
          failure =
            rollbackError instanceof Error
              ? rollbackError
              : new FoundationError('WHATSAPP_SUMMARY_REQUEST_FAILED');
        }
      }
    }
    try {
      if (locked) {
        const result = await client.query<{ unlocked: boolean }>(
          'SELECT pg_advisory_unlock(hashtextextended($1,0)) AS unlocked',
          [lockKey],
        );
        if (result.rows[0]?.unlocked !== true)
          throw new FoundationError('WHATSAPP_SUMMARY_UNLOCK_FAILED');
      }
    } catch {
      discard = true;
      failure = new FoundationError('WHATSAPP_SUMMARY_UNLOCK_FAILED');
    } finally {
      client.release(discard);
    }
    if (failure) throw failure;
    if (!result) throw new FoundationError('WHATSAPP_SUMMARY_REQUEST_FAILED');
    return result;
  }

  async due(now: Date): Promise<SummaryDueAccount[]> {
    const rows = await this.pool.query<
      PreferencesRow & { tenant_id: string; river_user_id: string; account_id: string }
    >(
      `
      SELECT *,next_date::text FROM leaf_whatsapp.summary_preferences WHERE enabled AND attempts<3
        AND (last_attempt IS NULL OR last_attempt <= $1::timestamptz - interval '10 minutes')
        AND next_date <= (CASE WHEN ($1::timestamptz AT TIME ZONE time_zone)::time >= time '22:00'
          THEN ($1::timestamptz AT TIME ZONE time_zone)::date ELSE ($1::timestamptz AT TIME ZONE time_zone)::date-1 END)
      ORDER BY tenant_id,river_user_id,account_id`,
      [now],
    );
    return rows.rows.map((row) => ({
      tenantId: row.tenant_id,
      riverUserId: row.river_user_id,
      accountId: row.account_id,
      settings: preferences(row),
    }));
  }

  async recordFailure(account: SummaryDueAccount, code: string, now: Date): Promise<void> {
    if (!/^[A-Z0-9_]+$/.test(code)) throw new FoundationError('WHATSAPP_SUMMARY_ERROR_INVALID');
    await this.pool.query(
      `UPDATE leaf_whatsapp.summary_preferences SET last_error=$4,last_attempt=$5,attempts=attempts+1
      WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND enabled AND revision=$6 AND next_date=$7::date`,
      [
        ...values(account, account.accountId),
        code,
        now,
        account.settings.revision,
        account.settings.nextDate,
      ],
    );
  }
}
