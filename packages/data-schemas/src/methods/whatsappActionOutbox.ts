import { createHash, randomUUID } from 'node:crypto';
import { actionLogItemSchema } from 'librechat-data-provider';
import type { ActionLogItem } from 'librechat-data-provider';
import { WHATSAPP_REVIEW_PREFERENCE_SCHEMA } from './whatsappReviewPreference';

interface QueryResult<Row extends object> {
  rows: Row[];
  rowCount: number | null;
}

export interface WhatsAppActionOutboxClient {
  query<Row extends object = object>(sql: string, values?: unknown[]): Promise<QueryResult<Row>>;
  release(error?: Error | boolean): void;
}

export interface WhatsAppActionOutboxPool {
  connect(): Promise<WhatsAppActionOutboxClient>;
}

export interface WhatsAppActionOutboxDelivery {
  id: string;
  tenantId: string;
  userId: string;
  event: ActionLogItem;
  leaseToken: string;
}

export class WhatsAppActionOutboxError extends Error {
  constructor(
    readonly code:
      | 'WHATSAPP_ACTION_OUTBOX_INPUT_INVALID'
      | 'WHATSAPP_ACTION_OUTBOX_CONFLICT'
      | 'WHATSAPP_ACTION_OUTBOX_LEASE_LOST'
      | 'WHATSAPP_ACTION_OUTBOX_RECORD_INVALID'
      | 'WHATSAPP_ACTION_OUTBOX_ROLLBACK_FAILED',
  ) {
    super(code);
    this.name = 'WhatsAppActionOutboxError';
  }
}

export const WHATSAPP_ACTION_OUTBOX_SCHEMA = `CREATE TABLE IF NOT EXISTS leaf_whatsapp.action_outbox (
  id bigserial PRIMARY KEY,
  tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) > 0),
  user_id text NOT NULL CHECK (length(btrim(user_id)) > 0),
  event_id text NOT NULL,
  stream_key text NOT NULL,
  payload text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz,
  lease_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_error_code text,
  UNIQUE (tenant_id,user_id,event_id),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL))
)`;

const gate =
  "SELECT pg_advisory_xact_lock(hashtextextended('leaf_whatsapp.action_outbox.order',0))";
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const idPattern = /^[1-9]\d*$/;
const maxId = BigInt('9223372036854775807');
const safeCode = /^[A-Z][A-Z0-9_]{0,127}$/;
const fail = (code: ConstructorParameters<typeof WhatsAppActionOutboxError>[0]): never => {
  throw new WhatsAppActionOutboxError(code);
};

function scope(value: string): boolean {
  return (
    typeof value === 'string' && value.length > 0 && value.trim() === value && !value.includes('\0')
  );
}

function canonical(value: ActionLogItem): string {
  return JSON.stringify(value, (_key, entry) =>
    entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(
          Object.keys(entry)
            .sort()
            .map((key) => [key, entry[key]]),
        )
      : entry,
  );
}

function stream(event: ActionLogItem): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        event.sourceKind,
        event.sourceKind === 'message' ? event.conversationId : event.accountId,
        event.sourceKind === 'message' ? event.instructionMessageId : event.clientRequestId,
        event.projectId ?? null,
        event.groupId ?? null,
      ]),
    )
    .digest('hex');
}

function readPayload(payload: string): ActionLogItem {
  let value: object;
  try {
    value = JSON.parse(payload);
  } catch {
    return fail('WHATSAPP_ACTION_OUTBOX_RECORD_INVALID');
  }
  const parsed = actionLogItemSchema.safeParse(value);
  if (!parsed.success || canonical(parsed.data) !== payload)
    return fail('WHATSAPP_ACTION_OUTBOX_RECORD_INVALID');
  return parsed.data;
}

interface OutboxRow {
  id: string;
  tenant_id: string;
  user_id: string;
  payload: string;
  event_id: string;
  stream_key: string;
  due: boolean;
}

/** Delivery retries have no sender capability. Bootstrap before accepting producer transactions. */
export class WhatsAppActionOutbox {
  constructor(private readonly pool: WhatsAppActionOutboxPool) {}

  /** Recovery includes delivered plans: delivery to Action Log does not settle execution. */
  async listUnfinishedPlans(input: {
    tenantId: string;
    afterId?: string;
    limit: number;
  }): Promise<Array<{ id: string; userId: string; event: ActionLogItem }>> {
    if (
      !scope(input.tenantId) ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 1000 ||
      (input.afterId !== undefined &&
        (typeof input.afterId !== 'string' ||
          !idPattern.test(input.afterId) ||
          input.afterId.length > 19 ||
          BigInt(input.afterId) > maxId))
    )
      fail('WHATSAPP_ACTION_OUTBOX_INPUT_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<Omit<OutboxRow, 'due'>>(
        `SELECT current.id::text,current.tenant_id,current.user_id,current.event_id,current.stream_key,current.payload
         FROM leaf_whatsapp.action_outbox current
         WHERE current.tenant_id=$1 AND current.id > $2::bigint
           AND current.payload::jsonb->>'eventType'='action_planned'
           AND NOT EXISTS (
             SELECT 1 FROM leaf_whatsapp.action_outbox terminal
             WHERE terminal.tenant_id=current.tenant_id AND terminal.user_id=current.user_id
               AND terminal.payload::jsonb->>'actionId'=current.payload::jsonb->>'actionId'
               AND terminal.payload::jsonb->>'attempt'=current.payload::jsonb->>'attempt'
               AND (terminal.payload::jsonb->>'eventType' IN
                 ('action_completed','action_failed','action_cancelled','action_unconfirmed')
                 OR (terminal.payload::jsonb->>'eventType'='action_blocked'
                   AND terminal.payload::jsonb->>'status'='blocked'))
           ) ORDER BY current.id LIMIT $3`,
        [input.tenantId, input.afterId ?? '0', input.limit],
      );
      return result.rows.map((row) => {
        const event = readPayload(row.payload);
        if (
          row.tenant_id !== input.tenantId ||
          !scope(row.user_id) ||
          typeof row.id !== 'string' ||
          !idPattern.test(row.id) ||
          row.id.length > 19 ||
          BigInt(row.id) > maxId ||
          BigInt(row.id) <= BigInt(input.afterId ?? '0') ||
          event.eventType !== 'action_planned' ||
          event.eventId !== row.event_id ||
          stream(event) !== row.stream_key
        )
          fail('WHATSAPP_ACTION_OUTBOX_RECORD_INVALID');
        return { id: row.id, userId: row.user_id, event };
      });
    } finally {
      client.release();
    }
  }

  /** Serializes terminal selection against producer fences; a cancellation cannot erase dispatch. */
  async settleAction(input: {
    tenantId: string;
    userId: string;
    terminal: ActionLogItem;
    report: ActionLogItem;
    /** Preserve an already committed dispatch fence for pre-plan failures racing a sender. */
    preserveStarted?: boolean;
    whenStarted?: { terminal: ActionLogItem; report: ActionLogItem };
  }): Promise<ActionLogItem> {
    const terminal = actionLogItemSchema.parse(input.terminal);
    const report = actionLogItemSchema.parse(input.report);
    const streamKey = stream(terminal);
    const candidates = [
      terminal,
      report,
      ...(input.whenStarted ? [input.whenStarted.terminal, input.whenStarted.report] : []),
    ];
    if (
      !scope(input.tenantId) ||
      !scope(input.userId) ||
      candidates.some(
        (event) =>
          event.actionId !== terminal.actionId ||
          event.attempt !== terminal.attempt ||
          event.sourceReference !== terminal.sourceReference ||
          stream(actionLogItemSchema.parse(event)) !== streamKey,
      ) ||
      !['completed', 'failed', 'blocked', 'cancelled', 'unconfirmed'].includes(terminal.status) ||
      report.eventType !== 'report_recorded' ||
      report.reportedOutcome !== terminal.status ||
      (input.whenStarted &&
        (input.whenStarted.report.eventType !== 'report_recorded' ||
          input.whenStarted.report.reportedOutcome !== input.whenStarted.terminal.status))
    )
      fail('WHATSAPP_ACTION_OUTBOX_INPUT_INVALID');
    return this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify([input.tenantId, input.userId, streamKey]),
      ]);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify([
          'action-terminal',
          input.tenantId,
          input.userId,
          terminal.actionId,
          terminal.attempt,
        ]),
      ]);
      const current = await client.query<{ payload: string }>(
        `SELECT payload FROM leaf_whatsapp.action_outbox WHERE tenant_id=$1 AND user_id=$2
         AND payload::jsonb->>'actionId'=$3 AND payload::jsonb->>'attempt'=$4 ORDER BY id`,
        [input.tenantId, input.userId, terminal.actionId, String(terminal.attempt)],
      );
      const events = current.rows.map((row) => readPayload(row.payload));
      if (
        events.some(
          (event) =>
            stream(event) !== streamKey || event.sourceReference !== terminal.sourceReference,
        )
      )
        fail('WHATSAPP_ACTION_OUTBOX_CONFLICT');
      const definitive = events.find(
        (event) =>
          ['action_completed', 'action_failed', 'action_cancelled'].includes(event.eventType) ||
          (event.eventType === 'action_blocked' && event.status === 'blocked'),
      );
      if (definitive) return definitive;
      const started = events.find((event) => event.eventType === 'action_started');
      if (input.preserveStarted && started) return started;
      const selected = input.whenStarted && started ? input.whenStarted : { terminal, report };
      const previous = events.find((event) => event.eventId === selected.terminal.eventId);
      if (previous) {
        if (
          canonical({ ...selected.terminal, createdAt: previous.createdAt }) !== canonical(previous)
        )
          fail('WHATSAPP_ACTION_OUTBOX_CONFLICT');
        return previous;
      }
      await this.enqueue(client, {
        tenantId: input.tenantId,
        userId: input.userId,
        event: selected.terminal,
      });
      await this.enqueue(client, {
        tenantId: input.tenantId,
        userId: input.userId,
        event: selected.report,
      });
      return selected.terminal;
    });
  }

  /** Terminal worker lookup is bound to the owner and one server generation, including delivered events. */
  async listRun(input: {
    tenantId: string;
    userId: string;
    conversationId: string;
    assistantMessageId: string;
    runEpoch: number;
  }): Promise<ActionLogItem[]> {
    if (
      ![input.tenantId, input.userId, input.conversationId, input.assistantMessageId].every(
        scope,
      ) ||
      !Number.isSafeInteger(input.runEpoch) ||
      input.runEpoch < 1
    )
      fail('WHATSAPP_ACTION_OUTBOX_INPUT_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ payload: string }>(
        `SELECT payload FROM leaf_whatsapp.action_outbox
         WHERE tenant_id=$1 AND user_id=$2
           AND payload::jsonb->>'conversationId'=$3
           AND payload::jsonb->'relatedObject'->>'type'='agent_run'
           AND payload::jsonb->'relatedObject'->>'id'=$4 ORDER BY id`,
        [
          input.tenantId,
          input.userId,
          input.conversationId,
          `${input.assistantMessageId}:${input.runEpoch}`,
        ],
      );
      return result.rows.map((row) => readPayload(row.payload));
    } finally {
      client.release();
    }
  }

  private async transaction<T>(
    run: (client: WhatsAppActionOutboxClient) => Promise<T>,
  ): Promise<T> {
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
      } catch {
        discard = true;
        fail('WHATSAPP_ACTION_OUTBOX_ROLLBACK_FAILED');
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async bootstrap(): Promise<void> {
    await this.transaction(async (client) => {
      await client.query(gate);
      await client.query('CREATE SCHEMA IF NOT EXISTS leaf_whatsapp');
      await client.query(WHATSAPP_ACTION_OUTBOX_SCHEMA);
      await client.query(WHATSAPP_REVIEW_PREFERENCE_SCHEMA);
      await client.query(`CREATE INDEX IF NOT EXISTS action_outbox_pending
        ON leaf_whatsapp.action_outbox (id) WHERE delivered_at IS NULL`);
      await client.query(`CREATE INDEX IF NOT EXISTS action_outbox_source_pending
        ON leaf_whatsapp.action_outbox (tenant_id,user_id,stream_key,id) WHERE delivered_at IS NULL`);
      await client.query(`CREATE INDEX IF NOT EXISTS action_outbox_action
        ON leaf_whatsapp.action_outbox (tenant_id,user_id,
          (payload::jsonb->>'actionId'),(payload::jsonb->>'attempt'))`);
      await client.query(`CREATE INDEX IF NOT EXISTS action_outbox_run
        ON leaf_whatsapp.action_outbox (tenant_id,user_id,
          (payload::jsonb->>'conversationId'),(payload::jsonb->'relatedObject'->>'id'))`);
    });
  }

  async get(input: {
    tenantId: string;
    userId: string;
    eventId: string;
  }): Promise<ActionLogItem | null> {
    if (!scope(input.tenantId) || !scope(input.userId) || !scope(input.eventId))
      fail('WHATSAPP_ACTION_OUTBOX_INPUT_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ payload: string; stream_key: string }>(
        `SELECT payload,stream_key FROM leaf_whatsapp.action_outbox WHERE tenant_id=$1 AND user_id=$2 AND event_id=$3`,
        [input.tenantId, input.userId, input.eventId],
      );
      if (result.rowCount === 0) return null;
      if (result.rowCount !== 1) fail('WHATSAPP_ACTION_OUTBOX_RECORD_INVALID');
      const event = readPayload(result.rows[0].payload);
      if (
        event.eventId !== input.eventId ||
        stream(event) !== result.rows[0].stream_key ||
        (event.eventType === 'instruction' && event.actorId !== input.userId)
      )
        fail('WHATSAPP_ACTION_OUTBOX_RECORD_INVALID');
      return event;
    } finally {
      client.release();
    }
  }

  /** Persist pre-execution instruction/planning events atomically without a send transaction. */
  async enqueueEvents(input: {
    tenantId: string;
    userId: string;
    events: ActionLogItem[];
  }): Promise<void> {
    if (!Array.isArray(input.events) || input.events.length === 0)
      fail('WHATSAPP_ACTION_OUTBOX_INPUT_INVALID');
    await this.transaction(async (client) => {
      for (const event of input.events)
        await this.enqueue(client, { tenantId: input.tenantId, userId: input.userId, event });
    });
  }

  /** Caller owns BEGIN/COMMIT: enqueue and the durable send fence/outcome must share that transaction. */
  async enqueue(
    client: Pick<WhatsAppActionOutboxClient, 'query'>,
    input: { tenantId: string; userId: string; event: ActionLogItem },
  ): Promise<void> {
    if (!scope(input.tenantId) || !scope(input.userId))
      fail('WHATSAPP_ACTION_OUTBOX_INPUT_INVALID');
    const parsed = actionLogItemSchema.safeParse(input.event);
    if (!parsed.success) return fail('WHATSAPP_ACTION_OUTBOX_INPUT_INVALID');
    const event = parsed.data;
    if (event.eventType === 'instruction' && event.actorId !== input.userId)
      fail('WHATSAPP_ACTION_OUTBOX_INPUT_INVALID');
    const payload = canonical(event);
    // Serialize allocation through producer commit, so uncommitted earlier IDs cannot be overtaken.
    const streamKey = stream(event);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      JSON.stringify([input.tenantId, input.userId, streamKey]),
    ]);
    if (
      [
        'action_started',
        'action_completed',
        'action_failed',
        'action_blocked',
        'action_cancelled',
      ].includes(event.eventType)
    ) {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        JSON.stringify([
          'action-terminal',
          input.tenantId,
          input.userId,
          event.actionId,
          event.attempt,
        ]),
      ]);
      const terminal = await client.query<{ event_id: string }>(
        `SELECT event_id FROM leaf_whatsapp.action_outbox
         WHERE tenant_id=$1 AND user_id=$2 AND payload::jsonb->>'actionId'=$3
           AND payload::jsonb->>'attempt'=$4
           AND payload::jsonb->>'eventType' IN
             ('action_completed','action_failed','action_blocked','action_cancelled')
           AND (payload::jsonb->>'eventType'<>'action_blocked' OR payload::jsonb->>'status'='blocked')`,
        [input.tenantId, input.userId, event.actionId, String(event.attempt)],
      );
      if (terminal.rows.some((row) => row.event_id !== event.eventId))
        fail('WHATSAPP_ACTION_OUTBOX_CONFLICT');
    }
    const inserted = await client.query<{ payload: string }>(
      `INSERT INTO leaf_whatsapp.action_outbox (tenant_id,user_id,event_id,payload,stream_key)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id,user_id,event_id) DO NOTHING RETURNING payload`,
      [input.tenantId, input.userId, event.eventId, payload, streamKey],
    );
    if (inserted.rowCount === 1) return;
    const existing = await client.query<{ payload: string }>(
      `SELECT payload FROM leaf_whatsapp.action_outbox WHERE tenant_id=$1 AND user_id=$2 AND event_id=$3`,
      [input.tenantId, input.userId, event.eventId],
    );
    if (existing.rowCount !== 1 || existing.rows[0].payload !== payload)
      fail('WHATSAPP_ACTION_OUTBOX_CONFLICT');
  }

  /** Server worker authority only. Each batch contains at most one pending event per source stream. */
  async claim(input: {
    batchSize: number;
    leaseMs: number;
  }): Promise<WhatsAppActionOutboxDelivery[]> {
    if (
      !Number.isSafeInteger(input.batchSize) ||
      input.batchSize < 1 ||
      input.batchSize > 1000 ||
      !Number.isSafeInteger(input.leaseMs) ||
      input.leaseMs < 1000
    )
      fail('WHATSAPP_ACTION_OUTBOX_INPUT_INVALID');
    return this.transaction(async (client) => {
      const leaseToken = randomUUID();
      const pending = await client.query<OutboxRow>(
        `SELECT id::text,tenant_id,user_id,payload,event_id,stream_key,
        available_at <= clock_timestamp() AS due FROM leaf_whatsapp.action_outbox current
        WHERE delivered_at IS NULL AND available_at <= clock_timestamp()
        AND (lease_until IS NULL OR lease_until <= clock_timestamp())
        AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp.action_outbox earlier
          WHERE earlier.tenant_id=current.tenant_id AND earlier.user_id=current.user_id
          AND earlier.stream_key=current.stream_key AND earlier.id < current.id
          AND earlier.delivered_at IS NULL)
        ORDER BY id FOR UPDATE SKIP LOCKED LIMIT $1`,
        [input.batchSize],
      );
      const rows: OutboxRow[] = [];
      for (const row of pending.rows) {
        if (!row.due) break;
        rows.push(row);
      }
      if (!rows.length) return [];
      const deliveries = rows.map((row) => {
        const event = readPayload(row.payload);
        if (
          event.eventId !== row.event_id ||
          stream(event) !== row.stream_key ||
          (event.eventType === 'instruction' && event.actorId !== row.user_id)
        )
          fail('WHATSAPP_ACTION_OUTBOX_RECORD_INVALID');
        return {
          id: row.id,
          tenantId: row.tenant_id,
          userId: row.user_id,
          event,
          leaseToken,
        };
      });
      await client.query(
        `UPDATE leaf_whatsapp.action_outbox SET lease_token=$2::uuid,
        lease_until=clock_timestamp()+($3::bigint * interval '1 millisecond'),
        attempts=attempts+1
        WHERE id=ANY($1::bigint[])`,
        [rows.map((row) => row.id), leaseToken, input.leaseMs],
      );
      return deliveries;
    });
  }

  async ack(id: string, leaseToken: string): Promise<void> {
    if (!idPattern.test(id) || !uuid.test(leaseToken)) fail('WHATSAPP_ACTION_OUTBOX_INPUT_INVALID');
    await this.transaction(async (client) => {
      const changed = await client.query(
        `UPDATE leaf_whatsapp.action_outbox SET delivered_at=clock_timestamp(),
        lease_token=NULL,lease_until=NULL,last_error_code=NULL
        WHERE id=$1::bigint AND lease_token=$2::uuid AND lease_until > clock_timestamp()
        AND delivered_at IS NULL`,
        [id, leaseToken],
      );
      if (changed.rowCount !== 1) fail('WHATSAPP_ACTION_OUTBOX_LEASE_LOST');
    });
  }

  async retry(
    id: string,
    leaseToken: string,
    safeErrorCode: string,
    retryDelayMs: number,
  ): Promise<void> {
    if (
      !idPattern.test(id) ||
      !uuid.test(leaseToken) ||
      !safeCode.test(safeErrorCode) ||
      !Number.isSafeInteger(retryDelayMs) ||
      retryDelayMs < 0
    )
      fail('WHATSAPP_ACTION_OUTBOX_INPUT_INVALID');
    await this.transaction(async (client) => {
      const changed = await client.query(
        `UPDATE leaf_whatsapp.action_outbox SET lease_token=NULL,lease_until=NULL,
        available_at=clock_timestamp()+($4::bigint * interval '1 millisecond'),last_error_code=$3
        WHERE id=$1::bigint AND lease_token=$2::uuid AND lease_until > clock_timestamp()
        AND delivered_at IS NULL`,
        [id, leaseToken, safeErrorCode, retryDelayMs],
      );
      if (changed.rowCount !== 1) fail('WHATSAPP_ACTION_OUTBOX_LEASE_LOST');
    });
  }
}
