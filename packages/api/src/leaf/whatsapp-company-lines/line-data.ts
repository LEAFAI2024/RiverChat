import { createHash } from 'node:crypto';
import { companyLineAccessSql } from '@librechat/data-schemas';
import type {
  WhatsAppChat,
  WhatsAppChatPreferences,
  WhatsAppCompanyContact,
  WhatsAppMessage,
  WhatsAppMessageQuery,
  WhatsAppPage,
  WhatsAppPreferredChat,
} from 'librechat-data-provider';
import type { PoolClient } from 'pg';
import type { PostgresClient, PostgresPool } from './postgres';
import type { WhatsAppSourceBatch } from '../whatsapp/types';
import { validateWhatsAppSourceBatch } from '../whatsapp/store';
import { PostgresTransactionRollbackError } from './postgres';
import { WhatsAppCompanyLineError } from './types';

export interface WhatsAppCompanyLineDataScope {
  readonly tenantId: string;
  readonly lineId: string;
  readonly identityGeneration: number;
  readonly providerAccountReference: string;
}

export interface WhatsAppCompanyLineDataAccess {
  readonly platformUserId: string;
  /** Set only after the trusted company-line admin read permission is checked. */
  readonly companyAdminAuthorized?: true;
}

export type WhatsAppCompanyLineContact = Readonly<WhatsAppCompanyContact>;

const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const pageSize = 50;

interface ReadCursor {
  readonly v: 1;
  readonly scope: string;
  readonly at: string;
  readonly id: string;
  readonly pinned?: boolean;
  readonly chatId?: string;
}

function cursorScope(
  kind: 'chats' | 'messages' | 'message-search' | 'contacts',
  values: readonly string[],
): string {
  return createHash('sha256')
    .update(JSON.stringify([kind, ...values]))
    .digest('hex');
}

function decodeCursor(
  cursor: string | undefined,
  scope: string,
  includePreferences = false,
  includeChatIdTieBreaker = false,
): ReadCursor | null {
  if (cursor === undefined) return null;
  if (typeof cursor !== 'string' || cursor.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(cursor))
    throw new WhatsAppCompanyLineError('CURSOR_INVALID');
  try {
    const buffer = Buffer.from(cursor, 'base64url');
    if (buffer.toString('base64url') !== cursor)
      throw new WhatsAppCompanyLineError('CURSOR_INVALID');
    const value = JSON.parse(buffer.toString('utf8')) as Partial<ReadCursor>;
    if (
      value.v !== 1 ||
      value.scope !== scope ||
      typeof value.at !== 'string' ||
      !Number.isFinite(Date.parse(value.at)) ||
      typeof value.id !== 'string' ||
      value.id.length === 0 ||
      (includePreferences && typeof value.pinned !== 'boolean') ||
      (!includePreferences && value.pinned !== undefined) ||
      (includeChatIdTieBreaker &&
        (typeof value.chatId !== 'string' || value.chatId.length === 0)) ||
      (!includeChatIdTieBreaker && value.chatId !== undefined)
    )
      throw new WhatsAppCompanyLineError('CURSOR_INVALID');
    return value as ReadCursor;
  } catch (error) {
    if (error instanceof WhatsAppCompanyLineError) throw error;
    throw new WhatsAppCompanyLineError('CURSOR_INVALID');
  }
}

function encodeCursor(
  scope: string,
  at: string,
  id: string,
  pinned?: boolean,
  chatId?: string,
): string {
  return Buffer.from(
    JSON.stringify({
      v: 1,
      scope,
      at,
      id,
      ...(pinned === undefined ? {} : { pinned }),
      ...(chatId === undefined ? {} : { chatId }),
    }),
  ).toString('base64url');
}

const analysisPipelineId = 'company-analysis-v1';

function capturedWorkItemId(
  scope: WhatsAppCompanyLineDataScope,
  sourceId: string,
  sourceRevision: string,
  operation: 'upsert' | 'remove',
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'leaf-whatsapp-company-line-analysis-work',
        1,
        scope.tenantId,
        scope.lineId,
        scope.identityGeneration,
        analysisPipelineId,
        'message',
        sourceId,
        sourceRevision,
        operation,
      ]),
    )
    .digest('hex');
}

async function enqueueCapturedWork(
  client: PostgresClient,
  scope: WhatsAppCompanyLineDataScope,
  sourceId: string,
  sourceRevision: string,
  operation: 'upsert' | 'remove',
  sourceObservedAt: string,
): Promise<void> {
  await client.query(
    `INSERT INTO leaf_whatsapp_company.analysis_work_items
      (tenant_id,line_id,identity_generation,work_item_id,pipeline_id,source_kind,
       source_id,source_revision,operation,source_observed_at)
     VALUES ($1,$2,$3,$4,$5,'message',$6,$7,$8,$9::timestamptz)
     ON CONFLICT (tenant_id,line_id,identity_generation,work_item_id) DO NOTHING`,
    [
      scope.tenantId,
      scope.lineId,
      scope.identityGeneration,
      capturedWorkItemId(scope, sourceId, sourceRevision, operation),
      analysisPipelineId,
      sourceId,
      sourceRevision,
      operation,
      sourceObservedAt,
    ],
  );
}

function messageHasLink(message: WhatsAppMessage): boolean {
  const text = `${message.text ?? ''}\n${message.media?.caption ?? ''}`;
  return /https?:\/\/[^\s<>]+/i.test(text);
}

function validateMessageQuery(query: WhatsAppMessageQuery | undefined): WhatsAppMessageQuery {
  const value = query ?? {};
  if (
    Object.keys(value).some(
      (key) => !['search', 'type', 'senderId', 'after', 'before'].includes(key),
    ) ||
    (value.search !== undefined &&
      (typeof value.search !== 'string' ||
        value.search.length > 256 ||
        value.search.includes('\0'))) ||
    (value.senderId !== undefined &&
      (typeof value.senderId !== 'string' ||
        value.senderId.length > 512 ||
        value.senderId.trim() !== value.senderId)) ||
    (value.type !== undefined &&
      !['all', 'image', 'video', 'audio', 'document', 'link'].includes(value.type)) ||
    (value.after !== undefined &&
      (typeof value.after !== 'string' || !Number.isFinite(Date.parse(value.after)))) ||
    (value.before !== undefined &&
      (typeof value.before !== 'string' || !Number.isFinite(Date.parse(value.before)))) ||
    (value.after !== undefined &&
      value.before !== undefined &&
      Date.parse(value.after) >= Date.parse(value.before))
  )
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  return value;
}

function validateScope(scope: WhatsAppCompanyLineDataScope): void {
  if (
    !scope ||
    typeof scope !== 'object' ||
    typeof scope.tenantId !== 'string' ||
    scope.tenantId.length === 0 ||
    scope.tenantId.trim() !== scope.tenantId ||
    !uuidPattern.test(scope.lineId) ||
    !Number.isSafeInteger(scope.identityGeneration) ||
    scope.identityGeneration < 1 ||
    typeof scope.providerAccountReference !== 'string' ||
    scope.providerAccountReference.length === 0 ||
    scope.providerAccountReference.trim() !== scope.providerAccountReference
  ) {
    throw new WhatsAppCompanyLineError('IDENTITY_EVIDENCE_SCOPE_MISMATCH');
  }
}

async function requireActiveIdentity(
  client: PostgresClient,
  scope: WhatsAppCompanyLineDataScope,
): Promise<void> {
  const identity = await client.query<{ lifecycle: string }>(
    `SELECT identity.lifecycle FROM leaf_whatsapp_company.identity_generations identity
     JOIN leaf_whatsapp_company.lines line USING (tenant_id,line_id)
     WHERE identity.tenant_id=$1 AND identity.line_id=$2 AND identity.generation=$3
       AND identity.lifecycle='active' AND identity.provider_account_reference=$4
       AND identity.e164_phone_number IS NOT NULL AND identity.verified_at IS NOT NULL
       AND identity.verified_by_user_id IS NOT NULL AND identity.verification_reference IS NOT NULL
       AND line.number_type='company'
     FOR UPDATE OF line,identity`,
    [scope.tenantId, scope.lineId, scope.identityGeneration, scope.providerAccountReference],
  );
  if (identity.rows.length !== 1) throw new WhatsAppCompanyLineError('LINE_IDENTITY_NOT_VERIFIED');
}

async function requireSourceCaptureLock(
  client: PostgresClient,
  scope: WhatsAppCompanyLineDataScope,
): Promise<void> {
  const sourceLockKey = JSON.stringify([scope.tenantId, scope.lineId, scope.identityGeneration]);
  const sourceLock = await client.query<{ locked: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_locks
       WHERE locktype='advisory' AND pid=pg_backend_pid() AND granted AND objsubid=1
         AND classid::bigint=((hashtextextended($1,0) >> 32) & 4294967295)
         AND objid::bigint=(hashtextextended($1,0) & 4294967295)
     ) AS locked`,
    [sourceLockKey],
  );
  if (sourceLock.rows[0]?.locked !== true)
    throw new WhatsAppCompanyLineError('SOURCE_CAPTURE_LOCK_REQUIRED');
}

function validateAccess(access: WhatsAppCompanyLineDataAccess): void {
  if (
    !access ||
    typeof access.platformUserId !== 'string' ||
    access.platformUserId.length === 0 ||
    access.platformUserId.trim() !== access.platformUserId ||
    (access.companyAdminAuthorized !== undefined && access.companyAdminAuthorized !== true)
  )
    throw new WhatsAppCompanyLineError('INVALID_PLATFORM_USER_ID');
}

/** Reads recheck private-holder ownership or active company Group membership in SQL. */
function currentAssignmentExists(
  lineAlias: string,
  userPlaceholder: string,
  adminReadPlaceholder: string,
): string {
  return companyLineAccessSql(lineAlias, userPlaceholder, adminReadPlaceholder);
}

/**
 * Stores the provider snapshot under the verified company phone generation, never under
 * the employee who happened to pair the desktop session. Assignment controls access;
 * it does not control retention or capture.
 */
export class WhatsAppCompanyLineDataStore {
  constructor(private readonly pool: PostgresPool) {}

  private async transaction<T>(
    run: (client: PostgresClient) => Promise<T>,
    suppliedClient?: PoolClient,
  ): Promise<T> {
    const client = suppliedClient ?? (await this.pool.connect());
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
        throw new PostgresTransactionRollbackError(
          'WhatsApp company-line data transaction and rollback both failed',
          error,
          rollbackError,
        );
      }
      throw error;
    } finally {
      if (!suppliedClient) client.release(discard);
    }
  }

  async beginSourceScan(
    scope: WhatsAppCompanyLineDataScope,
    sourceScanId: string,
    authorize?: (client: PoolClient) => Promise<void>,
    suppliedClient?: PoolClient,
  ): Promise<void> {
    validateScope(scope);
    if (!uuidPattern.test(sourceScanId))
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    const values = [scope.tenantId, scope.lineId, scope.identityGeneration];
    await this.transaction(async (client) => {
      if (authorize) await authorize(client as PoolClient);
      await requireActiveIdentity(client, scope);
      await requireSourceCaptureLock(client, scope);
      await client.query(
        `INSERT INTO leaf_whatsapp_company.source_scan_state
          (tenant_id,line_id,identity_generation,scan_id,last_source_cursor,completed)
         VALUES ($1,$2,$3,$4,-1,false)
         ON CONFLICT (tenant_id,line_id,identity_generation)
         DO UPDATE SET scan_id=EXCLUDED.scan_id,last_source_cursor=-1,completed=false,
           updated_at=clock_timestamp()`,
        [...values, sourceScanId],
      );
      if (authorize) await authorize(client as PoolClient);
    }, suppliedClient);
  }

  async finishSourceScan(
    scope: WhatsAppCompanyLineDataScope,
    sourceScanId: string,
    authorize?: (client: PoolClient) => Promise<void>,
    suppliedClient?: PoolClient,
  ): Promise<void> {
    validateScope(scope);
    if (!uuidPattern.test(sourceScanId))
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    const values = [scope.tenantId, scope.lineId, scope.identityGeneration];
    await this.transaction(async (client) => {
      if (authorize) await authorize(client as PoolClient);
      await requireActiveIdentity(client, scope);
      await requireSourceCaptureLock(client, scope);
      const finished = await client.query<{ scan_id: string }>(
        `UPDATE leaf_whatsapp_company.source_scan_state SET
           completed=true,updated_at=clock_timestamp()
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3
           AND scan_id=$4 AND NOT completed
         RETURNING scan_id`,
        [...values, sourceScanId],
      );
      if (finished.rows.length !== 1) throw new WhatsAppCompanyLineError('SOURCE_CURSOR_STALE');
      if (authorize) await authorize(client as PoolClient);
    }, suppliedClient);
  }

  async capture(
    scope: WhatsAppCompanyLineDataScope,
    batch: WhatsAppSourceBatch,
    sourceScanId: string,
    authorize?: (client: PoolClient) => Promise<void>,
    suppliedClient?: PoolClient,
  ): Promise<void> {
    validateScope(scope);
    if (!uuidPattern.test(sourceScanId))
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    const source = validateWhatsAppSourceBatch(batch);
    const values = [scope.tenantId, scope.lineId, scope.identityGeneration];
    await this.transaction(async (client) => {
      if (authorize) await authorize(client as PoolClient);
      await requireActiveIdentity(client, scope);

      await client.query(
        `INSERT INTO leaf_whatsapp_company.source_state
          (tenant_id,line_id,identity_generation,source_cursor)
          VALUES ($1,$2,$3,-1) ON CONFLICT DO NOTHING`,
        values,
      );
      const cursor = await client.query<{ source_cursor: string | number }>(
        `SELECT source_cursor FROM leaf_whatsapp_company.source_state
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3 FOR UPDATE`,
        values,
      );
      const storedCursor = Number(cursor.rows[0]?.source_cursor);
      if (!Number.isSafeInteger(storedCursor) || storedCursor < -1)
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      const scan = await client.query<{
        scan_id: string;
        last_source_cursor: string | number;
        completed: boolean;
      }>(
        `SELECT scan_id,last_source_cursor,completed
         FROM leaf_whatsapp_company.source_scan_state
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3 FOR UPDATE`,
        values,
      );
      const lastSourceCursor = Number(scan.rows[0]?.last_source_cursor);
      if (
        scan.rows.length !== 1 ||
        scan.rows[0]?.scan_id !== sourceScanId ||
        scan.rows[0]?.completed !== false
      )
        throw new WhatsAppCompanyLineError('SOURCE_CURSOR_STALE');
      if (!Number.isSafeInteger(lastSourceCursor) || lastSourceCursor < -1)
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      const removalReconciliation =
        source.messages.length === 0 && source.removals.length > 0 && source.sourceCursor === 0;
      if (removalReconciliation) {
        await requireSourceCaptureLock(client, scope);
        if (lastSourceCursor !== -1) throw new WhatsAppCompanyLineError('SOURCE_CURSOR_STALE');
      }
      // Message batches carry the SQLite rowid high-water mark. Removal reconciliation
      // currently has no rowid of its own and uses cursor 0 before row scanning starts; above
      // we require the matching source account advisory lock so concurrent snapshots cannot
      // replay removals out of order.
      const hasOrderedChanges =
        source.messages.length > 0 || (source.removals.length > 0 && source.sourceCursor > 0);
      if (!removalReconciliation && source.sourceCursor < lastSourceCursor)
        throw new WhatsAppCompanyLineError('SOURCE_CURSOR_STALE');

      await client.query(
        `INSERT INTO leaf_whatsapp_company.chats AS stored
          (tenant_id,line_id,identity_generation,chat_id,title,is_group)
         SELECT $1,$2,$3,entry.chat_id,MAX(entry.title),bool_or(entry.is_group)
         FROM (
           SELECT m->>'chatId' AS chat_id, NULLIF(m->>'chatTitle','') AS title,
             (m->>'chatId') ~ '^[0-9]+(-[0-9]+)?@g[.]us$' AS is_group
           FROM jsonb_array_elements($4::jsonb) m
           UNION ALL
           SELECT r->>'chatId' AS chat_id, NULL::text AS title,
             (r->>'chatId') ~ '^[0-9]+(-[0-9]+)?@g[.]us$' AS is_group
           FROM jsonb_array_elements($5::jsonb) r
         ) entry
         GROUP BY entry.chat_id
         ON CONFLICT (tenant_id,line_id,identity_generation,chat_id)
         DO UPDATE SET title=COALESCE(EXCLUDED.title,stored.title),
           is_group=EXCLUDED.is_group,updated_at=clock_timestamp()`,
        [
          values[0],
          values[1],
          values[2],
          JSON.stringify(source.messages),
          JSON.stringify(source.removals),
        ],
      );

      const removedMessages = await client.query<{
        chat_id: string;
        message_id: string;
        source_cursor: string | number;
      }>(
        `INSERT INTO leaf_whatsapp_company.messages AS stored
          (tenant_id,line_id,identity_generation,chat_id,message_id,source_cursor,removed)
         SELECT $1,$2,$3,r."chatId",r."messageId",$4,true
         FROM jsonb_to_recordset($5::jsonb) AS r("chatId" text,"messageId" text)
         GROUP BY r."chatId",r."messageId"
         ON CONFLICT (tenant_id,line_id,identity_generation,chat_id,message_id)
         DO UPDATE SET removed=true,payload=NULL,source_timestamp=NULL,
           source_cursor=EXCLUDED.source_cursor,updated_at=clock_timestamp()
         WHERE NOT stored.removed OR stored.payload IS NOT NULL OR stored.source_timestamp IS NOT NULL
         RETURNING stored.chat_id,stored.message_id,stored.source_cursor`,
        [...values, source.sourceCursor, JSON.stringify(source.removals)],
      );
      const removedAliases = source.aliasRemovals?.length
        ? await client.query<{
            chat_id: string;
            message_id: string;
            source_cursor: string | number;
          }>(
            `UPDATE leaf_whatsapp_company.messages AS stored
             SET removed=true,payload=NULL,source_timestamp=NULL,
               source_cursor=$4,updated_at=clock_timestamp()
             FROM jsonb_to_recordset($5::jsonb) AS r("chatId" text,"messageId" text)
             WHERE stored.tenant_id=$1 AND stored.line_id=$2 AND stored.identity_generation=$3
               AND stored.chat_id=r."chatId" AND stored.message_id=r."messageId"
               AND (NOT stored.removed OR stored.payload IS NOT NULL OR stored.source_timestamp IS NOT NULL)
             RETURNING stored.chat_id,stored.message_id,stored.source_cursor`,
            [...values, source.sourceCursor, JSON.stringify(source.aliasRemovals)],
          )
        : undefined;
      const changedMessages = await client.query<{
        chat_id: string;
        message_id: string;
        payload: WhatsAppMessage;
      }>(
        `INSERT INTO leaf_whatsapp_company.messages AS stored
          (tenant_id,line_id,identity_generation,chat_id,message_id,source_timestamp,
            source_cursor,payload,removed)
         SELECT $1,$2,$3,m->>'chatId',m->>'id',(m->>'timestamp')::timestamptz,
           $4,m,false FROM jsonb_array_elements($5::jsonb) m
         ON CONFLICT (tenant_id,line_id,identity_generation,chat_id,message_id)
         DO UPDATE SET source_timestamp=EXCLUDED.source_timestamp,
           source_cursor=EXCLUDED.source_cursor,payload=EXCLUDED.payload,
           updated_at=clock_timestamp()
         WHERE NOT stored.removed AND (
           stored.source_timestamp IS DISTINCT FROM EXCLUDED.source_timestamp
           OR stored.payload IS DISTINCT FROM EXCLUDED.payload)
         RETURNING stored.chat_id,stored.message_id,stored.payload`,
        [...values, source.sourceCursor, JSON.stringify(source.messages)],
      );

      const removalObservedAt = new Date().toISOString();
      for (const removed of [...removedMessages.rows, ...(removedAliases?.rows ?? [])]) {
        const sourceId = JSON.stringify([removed.chat_id, removed.message_id]);
        await enqueueCapturedWork(
          client,
          scope,
          sourceId,
          `removed:${removed.source_cursor}`,
          'remove',
          removalObservedAt,
        );
      }
      for (const changed of changedMessages.rows) {
        const sourceId = JSON.stringify([changed.chat_id, changed.message_id]);
        const sourceRevision = createHash('sha256')
          .update(JSON.stringify(changed.payload), 'utf8')
          .digest('hex');
        await enqueueCapturedWork(
          client,
          scope,
          sourceId,
          sourceRevision,
          'upsert',
          changed.payload.timestamp,
        );
      }

      await client.query(
        `INSERT INTO leaf_whatsapp_company.contacts AS stored
          (tenant_id,line_id,identity_generation,chat_id,contact_id,observed_name,
            observed_name_at,observed_name_message_id,first_seen_at,last_seen_at,
            last_source_message_id)
         SELECT $1,$2,$3,m.chat_id,m.contact_id,
           (array_agg(m.observed_name ORDER BY m.source_timestamp DESC,m.message_id DESC)
             FILTER (WHERE m.observed_name IS NOT NULL))[1],
           (array_agg(m.source_timestamp ORDER BY m.source_timestamp DESC,m.message_id DESC)
             FILTER (WHERE m.observed_name IS NOT NULL))[1],
           (array_agg(m.message_id ORDER BY m.source_timestamp DESC,m.message_id DESC)
             FILTER (WHERE m.observed_name IS NOT NULL))[1],
           MIN(m.source_timestamp),MAX(m.source_timestamp),(array_agg(m.message_id
             ORDER BY m.source_timestamp DESC,m.message_id DESC))[1]
         FROM (
           SELECT p->>'chatId' AS chat_id,
             CASE WHEN (p->>'chatId') ~ '^[0-9]+(-[0-9]+)?@g[.]us$'
               THEN NULLIF(p->>'senderId','') ELSE p->>'chatId' END AS contact_id,
             CASE WHEN (p->>'chatId') ~ '^[0-9]+(-[0-9]+)?@g[.]us$'
               THEN NULLIF(p->>'senderName','') ELSE NULLIF(p->>'chatTitle','') END AS observed_name,
             (p->>'timestamp')::timestamptz AS source_timestamp,
             p->>'id' AS message_id
           FROM jsonb_array_elements($4::jsonb) p
           JOIN leaf_whatsapp_company.messages active
             ON active.tenant_id=$1 AND active.line_id=$2 AND active.identity_generation=$3
               AND active.chat_id=p->>'chatId' AND active.message_id=p->>'id'
               AND NOT active.removed AND active.payload IS NOT NULL
         ) m
         WHERE m.contact_id IS NOT NULL
         GROUP BY m.chat_id,m.contact_id
         ON CONFLICT (tenant_id,line_id,identity_generation,chat_id,contact_id)
         DO UPDATE SET observed_name=CASE
             WHEN EXCLUDED.observed_name IS NOT NULL AND
               (stored.observed_name IS NULL OR
                 (stored.observed_name_at IS NOT NULL AND
                   stored.observed_name_message_id IS NOT NULL AND
                   (EXCLUDED.observed_name_at,EXCLUDED.observed_name_message_id) >=
                     (stored.observed_name_at,stored.observed_name_message_id)))
             THEN EXCLUDED.observed_name ELSE stored.observed_name END,
           observed_name_at=CASE WHEN EXCLUDED.observed_name IS NOT NULL AND
             (stored.observed_name IS NULL OR
               (stored.observed_name_at IS NOT NULL AND
                 stored.observed_name_message_id IS NOT NULL AND
                 (EXCLUDED.observed_name_at,EXCLUDED.observed_name_message_id) >=
                   (stored.observed_name_at,stored.observed_name_message_id)))
             THEN EXCLUDED.observed_name_at ELSE stored.observed_name_at END,
           observed_name_message_id=CASE WHEN EXCLUDED.observed_name IS NOT NULL AND
             (stored.observed_name IS NULL OR
               (stored.observed_name_at IS NOT NULL AND
                 stored.observed_name_message_id IS NOT NULL AND
                 (EXCLUDED.observed_name_at,EXCLUDED.observed_name_message_id) >=
                   (stored.observed_name_at,stored.observed_name_message_id)))
             THEN EXCLUDED.observed_name_message_id ELSE stored.observed_name_message_id END,
           first_seen_at=LEAST(stored.first_seen_at,EXCLUDED.first_seen_at),
           last_seen_at=GREATEST(stored.last_seen_at,EXCLUDED.last_seen_at),
           last_source_message_id=CASE WHEN
             (EXCLUDED.last_seen_at,EXCLUDED.last_source_message_id) >=
               (stored.last_seen_at,stored.last_source_message_id)
             THEN EXCLUDED.last_source_message_id ELSE stored.last_source_message_id END`,
        [...values, JSON.stringify(source.messages)],
      );

      if (source.removals.length > 0 || removedAliases?.rows.length) {
        await client.query(
          `DELETE FROM leaf_whatsapp_company.contacts AS contact
           USING (
             SELECT DISTINCT removal."chatId" AS chat_id
             FROM jsonb_to_recordset($4::jsonb) AS removal("chatId" text,"messageId" text)
           ) affected
           WHERE contact.tenant_id=$1 AND contact.line_id=$2
             AND contact.identity_generation=$3 AND contact.chat_id=affected.chat_id
             AND NOT EXISTS (
               SELECT 1 FROM leaf_whatsapp_company.messages active
               WHERE active.tenant_id=contact.tenant_id AND active.line_id=contact.line_id
                 AND active.identity_generation=contact.identity_generation
                 AND active.chat_id=contact.chat_id AND NOT active.removed
                 AND active.payload IS NOT NULL
                 AND CASE WHEN (active.payload->>'chatId') ~ '^[0-9]+(-[0-9]+)?@g[.]us$'
                   THEN NULLIF(active.payload->>'senderId','')
                   ELSE active.payload->>'chatId' END = contact.contact_id
             )`,
          [
            ...values,
            JSON.stringify([
              ...source.removals,
              ...(removedAliases?.rows ?? []).map((row) => ({
                chatId: row.chat_id,
                messageId: row.message_id,
              })),
            ]),
          ],
        );
      }

      await client.query(
        `UPDATE leaf_whatsapp_company.source_state SET
           source_cursor=GREATEST(source_cursor,$4),updated_at=clock_timestamp()
         WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3 AND source_cursor <= $4`,
        [...values, source.sourceCursor],
      );
      if (hasOrderedChanges) {
        const progress = await client.query<{ scan_id: string }>(
          `UPDATE leaf_whatsapp_company.source_scan_state SET
             last_source_cursor=GREATEST(last_source_cursor,$4),updated_at=clock_timestamp()
           WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3
             AND scan_id=$5 AND NOT completed
           RETURNING scan_id`,
          [...values, source.sourceCursor, sourceScanId],
        );
        if (progress.rows.length !== 1) throw new WhatsAppCompanyLineError('SOURCE_CURSOR_STALE');
      }
      if (authorize) await authorize(client as PoolClient);
    }, suppliedClient);
  }

  async readChat(
    scope: WhatsAppCompanyLineDataScope,
    access: WhatsAppCompanyLineDataAccess,
    chatId: string,
  ): Promise<WhatsAppChat> {
    validateScope(scope);
    validateAccess(access);
    if (typeof chatId !== 'string' || chatId.length === 0 || chatId.trim() !== chatId)
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    const client = await this.pool.connect();
    try {
      const assignment = currentAssignmentExists('chat', '$5', '$6');
      const result = await client.query<{
        chat_id: string;
        title: string | null;
        last_message_at: string;
      }>(
        `SELECT chat.chat_id,chat.title,
           to_char(MAX(message.source_timestamp) AT TIME ZONE 'UTC',
             'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_message_at
         FROM leaf_whatsapp_company.chats chat
         JOIN leaf_whatsapp_company.identity_generations identity
           ON identity.tenant_id=chat.tenant_id AND identity.line_id=chat.line_id
             AND identity.generation=chat.identity_generation
         JOIN LATERAL (
           SELECT source_timestamp FROM leaf_whatsapp_company.messages message
             WHERE message.tenant_id=chat.tenant_id AND message.line_id=chat.line_id
               AND message.identity_generation=chat.identity_generation
               AND message.chat_id=chat.chat_id AND NOT message.removed
           UNION ALL
           SELECT source_timestamp FROM leaf_whatsapp_company.calls call
             WHERE call.tenant_id=chat.tenant_id AND call.line_id=chat.line_id
               AND call.identity_generation=chat.identity_generation AND call.chat_id=chat.chat_id
         ) message ON true
         WHERE chat.tenant_id=$1 AND chat.line_id=$2 AND chat.identity_generation=$3
           AND chat.chat_id=$4 AND identity.lifecycle IN ('active','disconnected')
           AND ${assignment}
         GROUP BY chat.chat_id,chat.title`,
        [
          scope.tenantId,
          scope.lineId,
          scope.identityGeneration,
          chatId,
          access.platformUserId,
          access.companyAdminAuthorized ?? false,
        ],
      );
      const row = result.rows[0];
      if (result.rows.length !== 1 || !row?.last_message_at)
        throw new WhatsAppCompanyLineError('CHAT_NOT_FOUND');
      return {
        id: row.chat_id,
        ...(row.title === null ? {} : { title: row.title }),
        lastMessageAt: row.last_message_at,
        mode: null,
      };
    } finally {
      client.release();
    }
  }

  async readMessage(
    scope: WhatsAppCompanyLineDataScope,
    access: WhatsAppCompanyLineDataAccess,
    chatId: string,
    messageId: string,
  ): Promise<WhatsAppMessage> {
    validateScope(scope);
    validateAccess(access);
    if (!chatId?.trim() || chatId !== chatId.trim() || !messageId?.trim() || messageId.length > 512)
      throw new WhatsAppCompanyLineError('MESSAGE_NOT_FOUND');
    const client = await this.pool.connect();
    try {
      const assignment = currentAssignmentExists('m', '$6', '$7');
      const result = await client.query<{ payload: WhatsAppMessage }>(
        `SELECT m.payload FROM leaf_whatsapp_company.messages m
         JOIN leaf_whatsapp_company.identity_generations g
           ON g.tenant_id=m.tenant_id AND g.line_id=m.line_id
             AND g.generation=m.identity_generation
         WHERE m.tenant_id=$1 AND m.line_id=$2 AND m.identity_generation=$3
           AND m.chat_id=$4 AND m.message_id=$5 AND NOT m.removed
           AND g.lifecycle IN ('active','disconnected') AND ${assignment}`,
        [
          scope.tenantId,
          scope.lineId,
          scope.identityGeneration,
          chatId,
          messageId,
          access.platformUserId,
          access.companyAdminAuthorized ?? false,
        ],
      );
      if (result.rows.length !== 1) throw new WhatsAppCompanyLineError('MESSAGE_NOT_FOUND');
      return result.rows[0].payload;
    } finally {
      client.release();
    }
  }

  async readMessages(
    scope: WhatsAppCompanyLineDataScope,
    access: WhatsAppCompanyLineDataAccess,
    chatId: string | undefined,
    cursor?: string,
    query?: WhatsAppMessageQuery,
  ): Promise<WhatsAppPage<WhatsAppMessage>> {
    validateScope(scope);
    validateAccess(access);
    const filters = validateMessageQuery(query);
    const crossChat = chatId === undefined;
    if (
      crossChat
        ? filters.type !== undefined ||
          filters.senderId !== undefined ||
          (!filters.search?.trim() && !(filters.after && filters.before))
        : typeof chatId !== 'string' || chatId.length === 0 || chatId.trim() !== chatId
    )
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    const values = [scope.tenantId, scope.lineId, String(scope.identityGeneration), chatId ?? ''];
    const filterScope =
      Object.keys(filters).length === 0 ? values : [...values, JSON.stringify(filters)];
    const scopeHash = cursorScope(crossChat ? 'message-search' : 'messages', filterScope);
    let anchor = decodeCursor(cursor, scopeHash, false, crossChat);
    const read = async (result: PostgresClient): Promise<WhatsAppPage<WhatsAppMessage>> => {
      if (crossChat) {
        // A keyword can scan the entire captured line. Bound the SQL work before it starts.
        await result.query("SET LOCAL statement_timeout = '8s'");
      } else {
        const chatAssignment = currentAssignmentExists('chat', '$5', '$6');
        const chat = await result.query<{ chat_id: string }>(
          `SELECT chat.chat_id FROM leaf_whatsapp_company.chats chat
         JOIN leaf_whatsapp_company.identity_generations identity
           ON identity.tenant_id=chat.tenant_id AND identity.line_id=chat.line_id
             AND identity.generation=chat.identity_generation
         WHERE chat.tenant_id=$1 AND chat.line_id=$2 AND chat.identity_generation=$3
           AND chat.chat_id=$4 AND identity.lifecycle IN ('active','disconnected')
           AND ${chatAssignment}`,
          [
            scope.tenantId,
            scope.lineId,
            scope.identityGeneration,
            chatId,
            access.platformUserId,
            access.companyAdminAuthorized ?? false,
          ],
        );
        if (chat.rows.length !== 1) throw new WhatsAppCompanyLineError('CHAT_NOT_FOUND');
      }

      const messageAssignment = currentAssignmentExists('m', '$12', '$13');
      const cursorComparison = crossChat
        ? '(m.source_timestamp,m.message_id,m.chat_id) < ($5::timestamptz,$6::text COLLATE "C",$14::text COLLATE "C")'
        : '(m.source_timestamp,m.message_id) < ($5::timestamptz,$6::text COLLATE "C")';
      const matches: Array<{ payload: WhatsAppMessage; at: string }> = [];
      while (matches.length <= pageSize) {
        const rows = await result.query<{ payload: WhatsAppMessage; at: string }>(
          `SELECT m.payload,
            to_char(m.source_timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
         FROM leaf_whatsapp_company.messages m
         JOIN leaf_whatsapp_company.identity_generations g
           ON g.tenant_id=m.tenant_id AND g.line_id=m.line_id
             AND g.generation=m.identity_generation
         WHERE m.tenant_id=$1 AND m.line_id=$2 AND m.identity_generation=$3
           AND ($4::text IS NULL OR m.chat_id=$4)
           AND NOT m.removed AND g.lifecycle IN ('active','disconnected')
           AND ($5::timestamptz IS NULL OR ${cursorComparison})
           AND ($7::text IS NULL OR strpos(lower(m.payload->>'text'),lower($7)) > 0
             OR strpos(lower(m.payload->'media'->>'caption'),lower($7)) > 0
             OR strpos(lower(m.payload->'media'->>'filename'),lower($7)) > 0)
           AND ($8::text IS NULL OR m.payload->'media'->>'type'=$8
             OR ($8='link' AND (m.payload->>'text' ~* 'https?://'
               OR m.payload->'media'->>'caption' ~* 'https?://')))
           AND ($9::text IS NULL OR m.payload->>'senderId'=$9)
           AND ($10::timestamptz IS NULL OR m.source_timestamp > $10::timestamptz)
           AND ($11::timestamptz IS NULL OR m.source_timestamp < $11::timestamptz)
           AND ${messageAssignment}
         ORDER BY m.source_timestamp DESC,m.message_id DESC${crossChat ? ',m.chat_id DESC' : ''}
         LIMIT 51`,
          [
            scope.tenantId,
            scope.lineId,
            scope.identityGeneration,
            chatId ?? null,
            anchor?.at ?? null,
            anchor?.id ?? null,
            filters.search ?? null,
            filters.type === undefined || filters.type === 'all' ? null : filters.type,
            filters.senderId ?? null,
            filters.after ?? null,
            filters.before ?? null,
            access.platformUserId,
            access.companyAdminAuthorized ?? false,
            ...(crossChat ? [anchor?.chatId ?? null] : []),
          ],
        );
        for (const row of rows.rows) {
          if (filters.type !== 'link' || messageHasLink(row.payload)) matches.push(row);
          if (matches.length > pageSize) break;
        }
        if (matches.length > pageSize || rows.rows.length <= pageSize) break;
        const lastCandidate = rows.rows[rows.rows.length - 1];
        anchor = {
          v: 1,
          scope: scopeHash,
          at: lastCandidate.at,
          id: lastCandidate.payload.id,
        };
      }
      const items = matches.slice(0, pageSize);
      const last = items[items.length - 1];
      return {
        items: items.map(({ payload }) => payload),
        nextCursor:
          matches.length > pageSize && last
            ? encodeCursor(
                scopeHash,
                last.at,
                last.payload.id,
                undefined,
                crossChat ? last.payload.chatId : undefined,
              )
            : null,
      };
    };
    if (crossChat) return this.transaction(read);
    const client = await this.pool.connect();
    try {
      return await read(client);
    } finally {
      client.release();
    }
  }

  async listContacts(
    scope: WhatsAppCompanyLineDataScope,
    access: WhatsAppCompanyLineDataAccess,
    options: { chatId?: string; search?: string; cursor?: string } = {},
  ): Promise<WhatsAppPage<WhatsAppCompanyLineContact>> {
    validateScope(scope);
    validateAccess(access);
    const chatId = options.chatId;
    const searchValue = options.search;
    if (searchValue !== undefined && typeof searchValue !== 'string')
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    const search = searchValue?.trim() ?? '';
    if (
      (chatId !== undefined &&
        (typeof chatId !== 'string' || chatId.length === 0 || chatId.trim() !== chatId)) ||
      search.length > 256 ||
      search.includes('\0')
    )
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');

    const scopeHash = cursorScope('contacts', [
      scope.tenantId,
      scope.lineId,
      String(scope.identityGeneration),
      chatId ?? '',
      search,
    ]);
    const anchor = decodeCursor(options.cursor, scopeHash, false, true);
    const result = await this.pool.connect();
    try {
      const assignment = currentAssignmentExists('chat', '$9', '$10');
      const rows = await result.query<{
        chat_id: string;
        chat_title: string | null;
        contact_id: string;
        observed_name: string | null;
        first_seen_at: string;
        last_seen_at: string;
        last_source_message_id: string;
      }>(
        `SELECT contact.chat_id,contact.contact_id,contact.observed_name,
           CASE WHEN chat.is_group THEN chat.title END AS chat_title,
           to_char(contact.first_seen_at AT TIME ZONE 'UTC',
             'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS first_seen_at,
           to_char(contact.last_seen_at AT TIME ZONE 'UTC',
             'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS last_seen_at,
           contact.last_source_message_id
         FROM leaf_whatsapp_company.contacts contact
         JOIN leaf_whatsapp_company.chats chat
           ON chat.tenant_id=contact.tenant_id AND chat.line_id=contact.line_id
             AND chat.identity_generation=contact.identity_generation
             AND chat.chat_id=contact.chat_id
         JOIN leaf_whatsapp_company.identity_generations identity
           ON identity.tenant_id=contact.tenant_id AND identity.line_id=contact.line_id
             AND identity.generation=contact.identity_generation
         WHERE contact.tenant_id=$1 AND contact.line_id=$2
           AND contact.identity_generation=$3
           AND ($4::text IS NULL OR contact.chat_id=$4)
           AND ($5='' OR contact.contact_id ILIKE '%' || $5 || '%'
             OR contact.observed_name ILIKE '%' || $5 || '%')
           AND identity.lifecycle IN ('active','disconnected')
           AND ($6::timestamptz IS NULL OR
             (contact.last_seen_at,contact.contact_id,contact.chat_id) <
               ($6::timestamptz,$7::text COLLATE "C",$8::text COLLATE "C"))
           AND ${assignment}
         ORDER BY contact.last_seen_at DESC,contact.contact_id DESC,contact.chat_id DESC LIMIT 51`,
        [
          scope.tenantId,
          scope.lineId,
          scope.identityGeneration,
          chatId ?? null,
          search,
          anchor?.at ?? null,
          anchor?.id ?? null,
          anchor?.chatId ?? null,
          access.platformUserId,
          access.companyAdminAuthorized ?? false,
        ],
      );
      const items = rows.rows.slice(0, pageSize).map((row): WhatsAppCompanyLineContact => {
        if (
          typeof row.chat_id !== 'string' ||
          row.chat_id.length === 0 ||
          typeof row.contact_id !== 'string' ||
          row.contact_id.length === 0 ||
          (row.chat_title !== null && typeof row.chat_title !== 'string') ||
          (row.observed_name !== null && typeof row.observed_name !== 'string') ||
          typeof row.first_seen_at !== 'string' ||
          !Number.isFinite(Date.parse(row.first_seen_at)) ||
          typeof row.last_seen_at !== 'string' ||
          !Number.isFinite(Date.parse(row.last_seen_at)) ||
          typeof row.last_source_message_id !== 'string' ||
          row.last_source_message_id.length === 0
        )
          throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
        const chatTitle = row.chat_title?.trim();
        return {
          chatId: row.chat_id,
          ...(chatTitle && chatTitle !== row.chat_id ? { chatTitle } : {}),
          contactId: row.contact_id,
          ...(row.observed_name === null ? {} : { observedName: row.observed_name }),
          firstSeenAt: row.first_seen_at,
          lastSeenAt: row.last_seen_at,
          lastSourceMessageId: row.last_source_message_id,
        };
      });
      const last = items[items.length - 1];
      const hasMore = rows.rows.length > pageSize;
      return {
        items,
        nextCursor:
          hasMore && last
            ? encodeCursor(scopeHash, last.lastSeenAt, last.contactId, undefined, last.chatId)
            : null,
      };
    } finally {
      result.release();
    }
  }

  async listChats(
    scope: WhatsAppCompanyLineDataScope,
    access: WhatsAppCompanyLineDataAccess,
    options: {
      search?: string;
      kind?: 'all' | 'direct' | 'group';
      oldestFirst?: boolean;
      cursor?: string;
      unreadOnly?: boolean;
      includePreferences?: boolean;
    } = {},
  ): Promise<WhatsAppPage<WhatsAppChat | WhatsAppPreferredChat>> {
    validateScope(scope);
    validateAccess(access);
    const search = options.search?.trim() ?? '';
    if (search.length > 256 || search.includes('\0'))
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    const kind = options.kind ?? 'all';
    if (kind !== 'all' && kind !== 'direct' && kind !== 'group')
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    const order = options.oldestFirst ? 'ASC' : 'DESC';
    const values = [scope.tenantId, scope.lineId, String(scope.identityGeneration), search, kind];
    const filterScope = options.oldestFirst ? [...values, 'sort', 'oldest'] : values;
    const unreadOnly = options.unreadOnly ?? false;
    const includePreferences = options.includePreferences ?? false;
    if (typeof unreadOnly !== 'boolean' || typeof includePreferences !== 'boolean')
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    const scopeHash = cursorScope('chats', [
      ...filterScope,
      ...(search ? ['message_content_v1'] : []),
      ...(includePreferences ? ['preferences'] : []),
      ...(unreadOnly ? ['unread'] : []),
    ]);
    const anchor = decodeCursor(options.cursor, scopeHash, includePreferences);
    const client = await this.pool.connect();
    try {
      const chatAssignment = currentAssignmentExists(
        'c',
        includePreferences ? '$9' : '$8',
        includePreferences ? '$10' : '$9',
      );
      const result = await client.query<{
        chat_id: string;
        title: string | null;
        last_message_at: string;
        at: string;
        pinned: boolean;
        daily_summary_enabled: boolean;
        read_timestamp: string | null;
        read_message_id: string | null;
        unread_count: string | null;
      }>(
        `SELECT c.chat_id,c.title,
           to_char(MAX(m.source_timestamp) AT TIME ZONE 'UTC',
             'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_message_at,
           to_char(MAX(m.source_timestamp) AT TIME ZONE 'UTC',
             'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
           ${
             includePreferences
               ? `,CASE WHEN preference.chat_id IS NULL THEN false ELSE preference.pinned END AS pinned,
             EXISTS(SELECT 1 FROM leaf_whatsapp_company.line_policies policy WHERE policy.tenant_id=c.tenant_id AND policy.line_id=c.line_id AND policy.daily_summary_enabled) AS daily_summary_enabled,
             to_char(preference.read_timestamp AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS read_timestamp,
             preference.read_message_id,
             CASE WHEN source_state.source_cursor IS NULL OR source_state.source_cursor < 0
               THEN NULL ELSE unread.count::text END AS unread_count`
               : ''
           }
         FROM leaf_whatsapp_company.chats c
         JOIN LATERAL (
           SELECT source_timestamp FROM leaf_whatsapp_company.messages message
             WHERE message.tenant_id=c.tenant_id AND message.line_id=c.line_id
               AND message.identity_generation=c.identity_generation AND message.chat_id=c.chat_id
               AND NOT message.removed
           UNION ALL
           SELECT source_timestamp FROM leaf_whatsapp_company.calls call
             WHERE call.tenant_id=c.tenant_id AND call.line_id=c.line_id
               AND call.identity_generation=c.identity_generation AND call.chat_id=c.chat_id
         ) m ON true
         JOIN leaf_whatsapp_company.identity_generations g
           ON g.tenant_id=c.tenant_id AND g.line_id=c.line_id
             AND g.generation=c.identity_generation
          ${
            includePreferences || unreadOnly
              ? `LEFT JOIN leaf_whatsapp_company.user_chat_preferences preference
           ON preference.tenant_id=c.tenant_id AND preference.line_id=c.line_id
             AND preference.identity_generation=c.identity_generation AND preference.chat_id=c.chat_id
             AND preference.river_user_id=${includePreferences ? '$9' : '$8'}
         LEFT JOIN leaf_whatsapp_company.source_state source_state
           ON source_state.tenant_id=c.tenant_id AND source_state.line_id=c.line_id
             AND source_state.identity_generation=c.identity_generation
         LEFT JOIN LATERAL (
           SELECT count(*) AS count FROM leaf_whatsapp_company.messages incoming
           WHERE incoming.tenant_id=c.tenant_id AND incoming.line_id=c.line_id
             AND incoming.identity_generation=c.identity_generation AND incoming.chat_id=c.chat_id
             AND NOT incoming.removed AND incoming.payload->'fromMe'='false'::jsonb
             AND (preference.read_timestamp IS NULL OR
               (incoming.source_timestamp,incoming.message_id) >
               (preference.read_timestamp,preference.read_message_id))
         ) unread ON true`
              : ''
          }
         WHERE c.tenant_id=$1 AND c.line_id=$2 AND c.identity_generation=$3
           AND g.lifecycle IN ('active','disconnected')
           AND ($4='' OR strpos(lower(c.chat_id),lower($4)) > 0
             OR strpos(lower(c.title),lower($4)) > 0
             OR EXISTS (
               SELECT 1 FROM leaf_whatsapp_company.messages searched
               WHERE searched.tenant_id=c.tenant_id AND searched.line_id=c.line_id
                 AND searched.identity_generation=c.identity_generation
                 AND searched.chat_id=c.chat_id AND NOT searched.removed
                 AND (strpos(lower(searched.payload->>'text'),lower($4)) > 0
                   OR strpos(lower(searched.payload->'media'->>'caption'),lower($4)) > 0)))
           AND ($5='all' OR ($5='group' AND c.is_group) OR ($5='direct' AND NOT c.is_group))
         GROUP BY c.tenant_id,c.line_id,c.identity_generation,c.chat_id,c.title
           ${
             includePreferences || unreadOnly
               ? `,preference.chat_id,preference.pinned,
             preference.read_timestamp,preference.read_message_id,
             source_state.source_cursor,unread.count`
               : ''
           }
         HAVING ${
           includePreferences
             ? `($6::timestamptz IS NULL OR
               (CASE WHEN preference.chat_id IS NULL THEN false ELSE preference.pinned END) < $8::boolean OR
               ((CASE WHEN preference.chat_id IS NULL THEN false ELSE preference.pinned END) = $8::boolean AND
                 (MAX(m.source_timestamp),c.chat_id) ${options.oldestFirst ? '>' : '<'} ($6::timestamptz,$7::text COLLATE "C")))`
             : `($6::timestamptz IS NULL OR (MAX(m.source_timestamp),c.chat_id) ${options.oldestFirst ? '>' : '<'} ($6::timestamptz,$7::text COLLATE "C"))`
         }
           AND ${chatAssignment}
           ${unreadOnly ? 'AND source_state.source_cursor >= 0 AND unread.count > 0' : ''}
         ORDER BY ${includePreferences ? 'pinned DESC,' : ''}MAX(m.source_timestamp) ${order},c.chat_id ${order}
         LIMIT 51`,
        [
          scope.tenantId,
          scope.lineId,
          scope.identityGeneration,
          search,
          kind,
          anchor?.at ?? null,
          anchor?.id ?? null,
          ...(includePreferences ? [anchor?.pinned ?? false] : []),
          access.platformUserId,
          access.companyAdminAuthorized ?? false,
        ],
      );
      const rows = result.rows.slice(0, pageSize);
      const last = rows[rows.length - 1];
      return {
        items: rows.map((row): WhatsAppChat | WhatsAppPreferredChat => {
          const chat: WhatsAppChat = {
            id: row.chat_id,
            ...(row.title === null ? {} : { title: row.title }),
            lastMessageAt: row.last_message_at,
            mode: null,
          };
          if (!includePreferences) return chat;
          const unreadCount = row.unread_count === null ? null : Number(row.unread_count);
          if (
            typeof row.pinned !== 'boolean' ||
            typeof row.daily_summary_enabled !== 'boolean' ||
            (unreadCount !== null && (!Number.isSafeInteger(unreadCount) || unreadCount < 0)) ||
            (row.read_timestamp === null) !== (row.read_message_id === null)
          )
            throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
          const preferences: WhatsAppChatPreferences = {
            chatId: row.chat_id,
            pinned: row.pinned,
            dailySummaryEnabled: row.daily_summary_enabled,
            readPosition:
              row.read_timestamp === null || row.read_message_id === null
                ? null
                : { timestamp: row.read_timestamp, messageId: row.read_message_id },
            unreadCount,
            unreadScope: 'captured_history',
          };
          return { ...chat, preferences };
        }),
        nextCursor:
          result.rows.length > pageSize && last
            ? encodeCursor(
                scopeHash,
                last.at,
                last.chat_id,
                includePreferences ? last.pinned : undefined,
              )
            : null,
      };
    } finally {
      client.release();
    }
  }
}
