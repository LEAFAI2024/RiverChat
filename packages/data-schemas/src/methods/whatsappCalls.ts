import { companyLineAccessSql } from './whatsappAccess';

/** Call records are kept separately from messages, unread counts and AI context. */
export interface WhatsAppCapturedCall {
  chatId: string;
  chatName?: string;
  callId: string;
  timestamp: number;
  eventType: string;
  direction?: string;
  media?: string;
  outcome?: string;
  durationSeconds?: number;
}

export type WhatsAppCallScope =
  | { kind: 'personal'; tenantId: string; userId: string; accountId: string }
  | {
      kind: 'company';
      tenantId: string;
      lineId: string;
      generation: number;
      providerAccountReference: string;
    };

export interface WhatsAppCallClient {
  query<Row extends object = object>(sql: string, values?: unknown[]): Promise<{ rows: Row[] }>;
}

export type WhatsAppTimelineScope =
  | { kind: 'personal'; tenantId: string; userId: string; accountId: string }
  | {
      kind: 'company';
      tenantId: string;
      lineId: string;
      generation: number;
      userId: string;
      adminRead: boolean;
    };

export interface WhatsAppTimelineAnchor {
  at: string;
  kind: 'message' | 'call';
  id: string;
}

export interface WhatsAppTimelineRow {
  kind: 'message' | 'call';
  id: string;
  at: string;
  payload: Record<string, unknown>;
}

export const WHATSAPP_PERSONAL_CALL_SCHEMA = `CREATE TABLE IF NOT EXISTS leaf_whatsapp.calls (
  tenant_id text NOT NULL, river_user_id text NOT NULL, account_id text NOT NULL,
  chat_id text COLLATE "C" NOT NULL, call_id text COLLATE "C" NOT NULL,
  source_timestamp timestamptz NOT NULL, payload jsonb NOT NULL,
  PRIMARY KEY (tenant_id, river_user_id, account_id, chat_id, call_id),
  FOREIGN KEY (tenant_id, river_user_id, account_id)
    REFERENCES leaf_whatsapp.accounts ON DELETE CASCADE
)`;

export const WHATSAPP_COMPANY_CALL_SCHEMA = `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.calls (
  tenant_id text NOT NULL, line_id uuid NOT NULL, identity_generation integer NOT NULL,
  chat_id text COLLATE "C" NOT NULL, call_id text COLLATE "C" NOT NULL,
  source_timestamp timestamptz NOT NULL, payload jsonb NOT NULL,
  PRIMARY KEY (tenant_id, line_id, identity_generation, chat_id, call_id),
  FOREIGN KEY (tenant_id, line_id, identity_generation)
    REFERENCES leaf_whatsapp_company.identity_generations (tenant_id, line_id, generation)
    ON DELETE RESTRICT
)`;

export const WHATSAPP_PERSONAL_CALL_INDEX = `CREATE INDEX IF NOT EXISTS whatsapp_calls_page
  ON leaf_whatsapp.calls (tenant_id,river_user_id,account_id,chat_id,source_timestamp DESC,call_id DESC)`;

export const WHATSAPP_COMPANY_CALL_INDEX = `CREATE INDEX IF NOT EXISTS whatsapp_company_calls_page
  ON leaf_whatsapp_company.calls (tenant_id,line_id,identity_generation,chat_id,source_timestamp DESC,call_id DESC)`;

export const WHATSAPP_PERSONAL_CALL_STATUS_SCHEMA = `CREATE TABLE IF NOT EXISTS leaf_whatsapp.call_sync_status (
  tenant_id text NOT NULL, river_user_id text NOT NULL, account_id text NOT NULL,
  available boolean NOT NULL,
  PRIMARY KEY (tenant_id,river_user_id,account_id),
  FOREIGN KEY (tenant_id,river_user_id,account_id)
    REFERENCES leaf_whatsapp.accounts ON DELETE CASCADE
)`;

export const WHATSAPP_COMPANY_CALL_STATUS_SCHEMA = `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.call_sync_status (
  tenant_id text NOT NULL, line_id uuid NOT NULL, identity_generation integer NOT NULL,
  available boolean NOT NULL,
  PRIMARY KEY (tenant_id,line_id,identity_generation),
  FOREIGN KEY (tenant_id,line_id,identity_generation)
    REFERENCES leaf_whatsapp_company.identity_generations (tenant_id,line_id,generation) ON DELETE RESTRICT
)`;

/** The caller holds the source lock, transaction and authorization fence. */
export async function saveWhatsAppCallAvailability(
  client: WhatsAppCallClient,
  scope: WhatsAppCallScope,
  available: boolean,
): Promise<void> {
  await saveWhatsAppCalls(client, scope, []);
  const personal = scope.kind === 'personal';
  const table = personal
    ? 'leaf_whatsapp.call_sync_status'
    : 'leaf_whatsapp_company.call_sync_status';
  const columns = personal
    ? 'tenant_id,river_user_id,account_id'
    : 'tenant_id,line_id,identity_generation';
  const values = personal
    ? [scope.tenantId, scope.userId, scope.accountId, available]
    : [scope.tenantId, scope.lineId, scope.generation, available];
  await client.query(
    `INSERT INTO ${table} (${columns},available) VALUES ($1,$2,$3,$4)
     ON CONFLICT (${columns}) DO UPDATE SET available=EXCLUDED.available`,
    values,
  );
}

/** Null means the source has not yet completed a call scan. */
export async function readWhatsAppCallAvailability(
  client: WhatsAppCallClient,
  scope: WhatsAppTimelineScope,
): Promise<boolean | null> {
  const personal = scope.kind === 'personal';
  const result = personal
    ? await client.query<{ available: boolean }>(
        `SELECT available FROM leaf_whatsapp.call_sync_status
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
        [scope.tenantId, scope.userId, scope.accountId],
      )
    : await client.query<{ available: boolean }>(
        `SELECT s.available FROM leaf_whatsapp_company.call_sync_status s
         JOIN leaf_whatsapp_company.identity_generations g
           ON g.tenant_id=s.tenant_id AND g.line_id=s.line_id AND g.generation=s.identity_generation
         WHERE s.tenant_id=$1 AND s.line_id=$2 AND s.identity_generation=$3
           AND g.lifecycle IN ('active','disconnected') AND ${companyLineAccessSql('s', '$4', '$5')}`,
        [scope.tenantId, scope.lineId, scope.generation, scope.userId, scope.adminRead],
      );
  return result.rows[0]?.available ?? null;
}

const nonempty = (value: string) =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && !value.includes('\0');

/** Caller holds the source lock and authorizes the scope inside its transaction. */
export async function saveWhatsAppCalls(
  client: WhatsAppCallClient,
  scope: WhatsAppCallScope,
  calls: WhatsAppCapturedCall[],
): Promise<void> {
  if (
    !nonempty(scope.tenantId) ||
    (scope.kind === 'personal'
      ? !nonempty(scope.userId) || !nonempty(scope.accountId)
      : !nonempty(scope.lineId) ||
        !nonempty(scope.providerAccountReference) ||
        !Number.isSafeInteger(scope.generation) ||
        scope.generation < 1) ||
    calls.length > 250 ||
    calls.some(
      (call) =>
        !nonempty(call.chatId) ||
        !nonempty(call.callId) ||
        !nonempty(call.eventType) ||
        call.chatId.length > 256 ||
        call.callId.length > 256 ||
        call.eventType.length > 256 ||
        !Number.isSafeInteger(call.timestamp) ||
        call.timestamp < 0 ||
        call.timestamp > 253402300799 ||
        (call.durationSeconds !== undefined &&
          (!Number.isSafeInteger(call.durationSeconds) || call.durationSeconds < 0)),
    )
  )
    throw new Error('WHATSAPP_CALL_RECORD_INVALID');
  const keys = new Set(calls.map((call) => JSON.stringify([call.chatId, call.callId])));
  if (keys.size !== calls.length) throw new Error('WHATSAPP_CALL_RECORD_INVALID');
  const parent =
    scope.kind === 'personal'
      ? await client.query(
          `SELECT 1 FROM leaf_whatsapp.accounts
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 FOR KEY SHARE`,
          [scope.tenantId, scope.userId, scope.accountId],
        )
      : await client.query(
          `SELECT 1 FROM leaf_whatsapp_company.identity_generations
         WHERE tenant_id=$1 AND line_id=$2 AND generation=$3
           AND lifecycle='active' AND provider_account_reference=$4 FOR SHARE`,
          [scope.tenantId, scope.lineId, scope.generation, scope.providerAccountReference],
        );
  if (parent.rows.length !== 1) throw new Error('WHATSAPP_CALL_SCOPE_INVALID');
  if (calls.length === 0) return;
  const values =
    scope.kind === 'personal'
      ? [scope.tenantId, scope.userId, scope.accountId, JSON.stringify(calls)]
      : [scope.tenantId, scope.lineId, scope.generation, JSON.stringify(calls)];
  if (scope.kind === 'personal') {
    await client.query(
      `INSERT INTO leaf_whatsapp.chats (tenant_id,river_user_id,account_id,chat_id)
       SELECT DISTINCT $1,$2,$3,c->>'chatId' FROM jsonb_array_elements($4::jsonb) c
       ON CONFLICT (tenant_id,river_user_id,account_id,chat_id) DO NOTHING`,
      values,
    );
  } else {
    await client.query(
      `INSERT INTO leaf_whatsapp_company.chats AS stored (tenant_id,line_id,identity_generation,chat_id,title,is_group)
       SELECT $1,$2,$3,c->>'chatId',MAX(NULLIF(btrim(c->>'chatName'),'')),
         (c->>'chatId') ~ '^[0-9]+(-[0-9]+)?@g[.]us$'
       FROM jsonb_array_elements($4::jsonb) c GROUP BY c->>'chatId'
       ON CONFLICT (tenant_id,line_id,identity_generation,chat_id) DO UPDATE SET title=EXCLUDED.title
       WHERE stored.title IS NULL AND EXCLUDED.title IS NOT NULL`,
      values,
    );
  }
  const table = scope.kind === 'personal' ? 'leaf_whatsapp.calls' : 'leaf_whatsapp_company.calls';
  const columns =
    scope.kind === 'personal'
      ? 'tenant_id,river_user_id,account_id'
      : 'tenant_id,line_id,identity_generation';
  await client.query(
    `INSERT INTO ${table} AS stored (${columns},chat_id,call_id,source_timestamp,payload)
     SELECT $1,$2,$3,c->>'chatId',c->>'callId',to_timestamp((c->>'timestamp')::double precision),c
     FROM jsonb_array_elements($4::jsonb) AS c
     ON CONFLICT (${columns},chat_id,call_id)
     DO UPDATE SET source_timestamp=EXCLUDED.source_timestamp,payload=EXCLUDED.payload
     WHERE stored.source_timestamp IS DISTINCT FROM EXCLUDED.source_timestamp
       OR stored.payload IS DISTINCT FROM EXCLUDED.payload`,
    values,
  );
}

/** Callers validate the session and chat; company access is also checked in each query branch. */
export async function readWhatsAppTimelineRows(
  client: WhatsAppCallClient,
  scope: WhatsAppTimelineScope,
  chatId: string,
  anchor?: WhatsAppTimelineAnchor,
): Promise<WhatsAppTimelineRow[]> {
  if (
    !nonempty(scope.tenantId) ||
    !nonempty(scope.userId) ||
    !nonempty(chatId) ||
    (scope.kind === 'personal'
      ? !nonempty(scope.accountId)
      : !nonempty(scope.lineId) ||
        !Number.isSafeInteger(scope.generation) ||
        scope.generation < 1) ||
    (anchor &&
      (!nonempty(anchor.id) ||
        !Number.isFinite(Date.parse(anchor.at)) ||
        (anchor.kind !== 'message' && anchor.kind !== 'call')))
  ) {
    throw new Error('WHATSAPP_TIMELINE_QUERY_INVALID');
  }
  const personal = scope.kind === 'personal';
  const scopeValues = personal
    ? [scope.tenantId, scope.userId, scope.accountId, chatId]
    : [scope.tenantId, scope.lineId, scope.generation, chatId];
  const access = (alias: string) =>
    personal
      ? ''
      : `AND EXISTS (SELECT 1 FROM leaf_whatsapp_company.identity_generations g
      WHERE g.tenant_id=${alias}.tenant_id AND g.line_id=${alias}.line_id
        AND g.generation=${alias}.identity_generation AND g.lifecycle IN ('active','disconnected'))
     AND ${companyLineAccessSql(alias, '$8', '$9')}`;
  const match = (alias: string) =>
    personal
      ? `${alias}.tenant_id=$1 AND ${alias}.river_user_id=$2 AND ${alias}.account_id=$3 AND ${alias}.chat_id=$4`
      : `${alias}.tenant_id=$1 AND ${alias}.line_id=$2 AND ${alias}.identity_generation=$3 AND ${alias}.chat_id=$4`;
  const prefix = personal ? 'leaf_whatsapp' : 'leaf_whatsapp_company';
  const result = await client.query<WhatsAppTimelineRow>(
    `SELECT kind,id,payload,to_char(source_timestamp AT TIME ZONE 'UTC',
       'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at FROM (
       SELECT 'message'::text COLLATE "C" AS kind,m.message_id AS id,m.source_timestamp,m.payload
       FROM ${prefix}.messages m WHERE ${match('m')} AND NOT m.removed ${access('m')}
       UNION ALL
       SELECT 'call'::text COLLATE "C" AS kind,c.call_id AS id,c.source_timestamp,c.payload
       FROM ${prefix}.calls c WHERE ${match('c')} ${access('c')}
     ) entries
     WHERE ($5::timestamptz IS NULL OR (source_timestamp,kind,id) <
       ($5::timestamptz,$6::text COLLATE "C",$7::text COLLATE "C"))
     ORDER BY source_timestamp DESC,kind DESC,id DESC LIMIT 51`,
    [
      ...scopeValues,
      anchor?.at ?? null,
      anchor?.kind ?? null,
      anchor?.id ?? null,
      ...(scope.kind === 'company' ? [scope.userId, scope.adminRead] : []),
    ],
  );
  return result.rows;
}
