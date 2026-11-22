import { z } from 'zod';
import { isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import {
  WHATSAPP_PERSONAL_CALL_SCHEMA,
  WHATSAPP_PERSONAL_CALL_INDEX,
  WHATSAPP_PERSONAL_CALL_STATUS_SCHEMA,
} from '@librechat/data-schemas';
import type {
  WhatsAppAccount,
  WhatsAppChat,
  WhatsAppMessage,
  WhatsAppPage,
  WhatsAppSettings,
} from 'librechat-data-provider';
import type {
  WhatsAppChatPreferences,
  WhatsAppPreferenceInput,
  WhatsAppPreferredChat,
} from 'librechat-data-provider';
import type { WhatsAppChatFilter, WhatsAppChatSort } from 'librechat-data-provider';
import type { WhatsAppMessageQuery } from 'librechat-data-provider';
import type { Pool, PoolClient, QueryResult } from 'pg';
import type { WhatsAppSourceBatch, WhatsAppBinding, WhatsAppOwner } from './types';
import type { PreferenceRow } from './preferences';
import {
  readWhatsAppContactNames,
  readWhatsAppContactSource,
  withWhatsAppContactsSource,
  withWhatsAppContactsSnapshot,
  whatsappContactId,
} from './contacts';
import {
  preferenceTable,
  preferenceJoins,
  preferenceColumns,
  preferenceFromRow,
  preferenceInputSchema,
  writePreference,
} from './preferences';
import {
  whatsappChatJidRegex,
  whatsappGroupJidPattern,
  whatsappDirectJidPattern,
  whatsappSenderJidRegex,
} from './identifiers';
import { canonicalWhatsAppSource, canonicalWhatsAppSourcePath } from './bindings';
import { FoundationError } from '../foundation/types';

const idSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => value.trim().length > 0 && !value.includes('\0'));
const timeZoneSchema = z
  .string()
  .min(1)
  .max(128)
  .refine((timeZone) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone });
      return true;
    } catch {
      return false;
    }
  });
const ownerSchema = z.object({ tenantId: idSchema, riverUserId: idSchema });
const bindingSchema = ownerSchema
  .extend({
    accountId: idSchema,
    label: idSchema,
    storePath: z
      .string()
      .min(1)
      .max(4096)
      .refine((value) => value.trim().length > 0 && !value.includes('\0')),
    timeZone: timeZoneSchema,
    // The trusted assignment resolver adds these flags after operator binding validation.
    privateLine: z.literal(true).optional(),
    companyLine: z.literal(true).optional(),
  })
  .strict()
  .refine(({ privateLine, companyLine }) => !(privateLine && companyLine));
const settingsSchema = z
  .object({
    mode: z.enum(['off', 'draft']),
    dailySummaryEnabled: z.literal(false),
    voiceTranscriptionEnabled: z.boolean(),
    summaryTime: z.literal('22:00'),
    timeZone: timeZoneSchema,
  })
  .strict();
const timestampSchema = z
  .string()
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)));
const sourceText = z.string().refine((value) => !value.includes('\0'));
const chatJidSchema = idSchema.refine((value) => whatsappChatJidRegex.test(value));
const senderJidSchema = idSchema.refine((value) => {
  const match = whatsappSenderJidRegex.exec(value);
  if (match === null || match[0] !== value) return false;

  const [, agentText, deviceText, server] = match;
  if (deviceText === undefined) return true;
  // whatsmeow NewADJID also emits device JIDs for LID and hosted user domains.
  if (server === 'c.us' || (agentText !== undefined && server !== 's.whatsapp.net')) return false;
  if (agentText === undefined && deviceText === '0') return false;

  const device = Number(deviceText);
  if (!Number.isInteger(device) || device > 65535) return false;
  if (agentText === undefined) return true;

  const agent = Number(agentText);
  return agent > 0 && agent <= 255;
});
export function normalizeWhatsAppChatSearch(input: string | undefined): string {
  if (input === undefined) return '';
  const result = z
    .string()
    .max(256)
    .refine((value) => !value.includes('\0'))
    .safeParse(input);
  if (!result.success) throw new FoundationError('WHATSAPP_SEARCH_INVALID');
  return result.data.trim();
}
const messageDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/)
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)));
const messageQuerySchema = z
  .object({
    search: z
      .string()
      .max(256)
      .refine((value) => !value.includes('\0'))
      .optional(),
    type: z.enum(['all', 'image', 'video', 'audio', 'document', 'link']).optional(),
    senderId: idSchema.transform((value) => value.trim()).optional(),
    after: messageDateSchema.optional(),
    before: messageDateSchema.optional(),
  })
  .strict();

function messageDate(value: string): string {
  const fraction = (value.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0');
  const utc = new Date(value).toISOString().replace(/\.\d{3}Z$/, `.${fraction}Z`);
  if (!messageDateSchema.safeParse(utc).success)
    throw new FoundationError('WHATSAPP_MESSAGE_QUERY_INVALID');
  return utc;
}

export function normalizeWhatsAppMessageQuery(
  query: WhatsAppMessageQuery = {},
): WhatsAppMessageQuery {
  const parsed = messageQuerySchema.safeParse(query);
  if (!parsed.success) throw new FoundationError('WHATSAPP_MESSAGE_QUERY_INVALID');
  const search = parsed.data.search?.trim();
  const after = parsed.data.after === undefined ? undefined : messageDate(parsed.data.after);
  const before = parsed.data.before === undefined ? undefined : messageDate(parsed.data.before);
  if (after !== undefined && before !== undefined && after >= before)
    throw new FoundationError('WHATSAPP_MESSAGE_QUERY_INVALID');
  return {
    ...(search ? { search } : {}),
    ...(parsed.data.type === undefined || parsed.data.type === 'all'
      ? {}
      : { type: parsed.data.type }),
    ...(parsed.data.senderId === undefined ? {} : { senderId: parsed.data.senderId }),
    ...(after === undefined ? {} : { after }),
    ...(before === undefined ? {} : { before }),
  };
}

function hasHttpLink(message: WhatsAppMessage): boolean {
  for (const text of [message.text, message.media?.caption]) {
    if (text === undefined) continue;
    for (const match of text.matchAll(/(?:^|[\s(<["'])https?:\/\/[^\s<>"'`]+/giu)) {
      const literal = match[0]
        .trim()
        .replace(/^[<(["']/, '')
        .replace(/[.,!?;:)]+$/, '');
      try {
        const url = new URL(literal);
        if (
          ['http:', 'https:'].includes(url.protocol) &&
          url.hostname &&
          !url.username &&
          !url.password &&
          !/[(),;!\\]/.test(url.hostname)
        )
          return true;
      } catch {
        continue;
      }
    }
  }
  return false;
}
const messageSchema = z
  .object({
    id: idSchema,
    chatId: chatJidSchema,
    chatTitle: idSchema.optional(),
    senderId: senderJidSchema.optional(),
    senderName: sourceText.refine((value) => value.trim().length > 0).optional(),
    replyTo: z
      .object({ messageId: idSchema, senderId: senderJidSchema.optional() })
      .strict()
      .optional(),
    forwarded: z.boolean().optional(),
    timestamp: timestampSchema,
    fromMe: z.boolean(),
    text: sourceText.optional(),
    replyText: sourceText.nullable().optional(),
    media: z
      .object({
        type: idSchema,
        mimeType: idSchema.optional(),
        filename: sourceText.optional(),
        caption: sourceText.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const groupSenderJidRegex = new RegExp(whatsappGroupJidPattern);
const isGroupSenderJid = (value: string) =>
  value === value.trim() && groupSenderJidRegex.test(value);
/** wacli own-group history may use the conversation JID rather than a participant. */
const sourceMessageSchema = messageSchema
  .extend({
    senderId: idSchema
      .refine((value) => senderJidSchema.safeParse(value).success || isGroupSenderJid(value))
      .optional(),
  })
  .superRefine((message, context) => {
    if (
      message.senderId !== undefined &&
      isGroupSenderJid(message.senderId) &&
      (!message.fromMe || message.senderId !== message.chatId)
    ) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['senderId'] });
    }
  })
  .transform((message) => {
    if (message.senderId === undefined || !isGroupSenderJid(message.senderId)) return message;
    // fromMe remains the source evidence; a group JID must not become a person identity.
    const { senderId: _senderId, ...outgoingGroupMessage } = message;
    return outgoingGroupMessage;
  });

export function validateWhatsAppMessage(input: WhatsAppMessage): WhatsAppMessage {
  const result = messageSchema.safeParse(input);
  if (!result.success) throw new FoundationError('WHATSAPP_INVALID_SOURCE_BATCH');
  return result.data;
}
const batchSchema = z
  .object({
    messages: z.array(sourceMessageSchema),
    removals: z.array(z.object({ chatId: chatJidSchema, messageId: idSchema }).strict()),
    aliasRemovals: z
      .array(z.object({ chatId: chatJidSchema, messageId: idSchema }).strict())
      .optional(),
    sourceCursor: z.number().int().nonnegative().safe(),
  })
  .strict()
  .refine(({ messages }) => {
    const keys = new Set(messages.map(({ chatId, id }) => JSON.stringify([chatId, id])));
    return keys.size === messages.length;
  })
  .refine(({ removals, aliasRemovals }) => {
    const phone = /^\d+@s\.whatsapp\.net$/;
    const lid = /^\d+@lid$/;
    const phoneIds = new Set<string>();
    const lidIds = new Set<string>();
    for (const { chatId, messageId } of removals) {
      if (phone.test(chatId)) phoneIds.add(messageId);
      if (lid.test(chatId)) lidIds.add(messageId);
    }
    return (aliasRemovals ?? []).every(({ chatId, messageId }) =>
      phone.test(chatId) ? lidIds.has(messageId) : lid.test(chatId) && phoneIds.has(messageId),
    );
  });

export type WhatsAppSourceBatchValidationField =
  | 'batch'
  | 'messages'
  | 'messages[]'
  | 'messages[].id'
  | 'messages[].chatId'
  | 'messages[].chatTitle'
  | 'messages[].senderId'
  | 'messages[].senderName'
  | 'messages[].replyTo.messageId'
  | 'messages[].replyTo.senderId'
  | 'messages[].forwarded'
  | 'messages[].timestamp'
  | 'messages[].fromMe'
  | 'messages[].text'
  | 'messages[].media'
  | 'messages[].media.type'
  | 'messages[].media.mimeType'
  | 'messages[].media.filename'
  | 'messages[].media.caption'
  | 'removals'
  | 'removals[]'
  | 'removals[].chatId'
  | 'removals[].messageId'
  | 'aliasRemovals'
  | 'aliasRemovals[]'
  | 'aliasRemovals[].chatId'
  | 'aliasRemovals[].messageId'
  | 'sourceCursor';

export type WhatsAppSourceBatchValidationIssueCode =
  | 'invalid_type'
  | 'invalid_format'
  | 'too_small'
  | 'too_big'
  | 'unrecognized_keys'
  | 'invalid_union'
  | 'custom'
  | 'validation';

export interface WhatsAppSourceBatchValidationIssue {
  field: WhatsAppSourceBatchValidationField;
  issue: WhatsAppSourceBatchValidationIssueCode;
  recordIndex?: number;
}

export interface WhatsAppSourceBatchValidationDiagnostic {
  issueCount: number;
  issues: readonly WhatsAppSourceBatchValidationIssue[];
  truncated: boolean;
}

export class WhatsAppSourceBatchValidationError extends FoundationError {
  readonly diagnostic: WhatsAppSourceBatchValidationDiagnostic;

  constructor(diagnostic: WhatsAppSourceBatchValidationDiagnostic) {
    super('WHATSAPP_INVALID_SOURCE_BATCH');
    this.name = 'WhatsAppSourceBatchValidationError';
    this.diagnostic = diagnostic;
  }
}

const messageValidationFields = [
  'messages[].id',
  'messages[].chatId',
  'messages[].chatTitle',
  'messages[].senderId',
  'messages[].senderName',
  'messages[].replyTo.messageId',
  'messages[].replyTo.senderId',
  'messages[].forwarded',
  'messages[].timestamp',
  'messages[].fromMe',
  'messages[].text',
  'messages[].media',
  'messages[].media.type',
  'messages[].media.mimeType',
  'messages[].media.filename',
  'messages[].media.caption',
] as const satisfies readonly WhatsAppSourceBatchValidationField[];

const removalValidationFields = [
  'removals[].chatId',
  'removals[].messageId',
] as const satisfies readonly WhatsAppSourceBatchValidationField[];

function safeBatchIssue(issue: z.ZodIssue): WhatsAppSourceBatchValidationIssue {
  const [section, maybeIndex] = issue.path;
  const recordIndex =
    typeof maybeIndex === 'number' && Number.isSafeInteger(maybeIndex) && maybeIndex >= 0
      ? maybeIndex
      : undefined;
  const fieldPath = issue.path
    .slice(recordIndex === undefined ? 1 : 2)
    .filter((part): part is string => typeof part === 'string')
    .join('.');

  let field: WhatsAppSourceBatchValidationField = 'batch';
  if (section === 'messages') {
    if (recordIndex === undefined) field = 'messages';
    else {
      const candidate = `messages[].${fieldPath}`;
      field = messageValidationFields.find((allowed) => allowed === candidate) ?? 'messages[]';
    }
  } else if (section === 'removals') {
    if (recordIndex === undefined) field = 'removals';
    else {
      const candidate = `removals[].${fieldPath}`;
      field = removalValidationFields.find((allowed) => allowed === candidate) ?? 'removals[]';
    }
  } else if (section === 'aliasRemovals') {
    if (recordIndex === undefined) field = 'aliasRemovals';
    else if (fieldPath === 'chatId') field = 'aliasRemovals[].chatId';
    else if (fieldPath === 'messageId') field = 'aliasRemovals[].messageId';
    else field = 'aliasRemovals[]';
  } else if (section === 'sourceCursor' && issue.path.length === 1) {
    field = 'sourceCursor';
  }

  let issueCode: WhatsAppSourceBatchValidationIssueCode;
  switch (issue.code) {
    case 'invalid_type':
      issueCode = 'invalid_type';
      break;
    case 'invalid_string':
      issueCode = 'invalid_format';
      break;
    case 'too_small':
      issueCode = 'too_small';
      break;
    case 'too_big':
      issueCode = 'too_big';
      break;
    case 'unrecognized_keys':
      issueCode = 'unrecognized_keys';
      break;
    case 'invalid_union':
      issueCode = 'invalid_union';
      break;
    case 'custom':
      issueCode = issue.code;
      break;
    default:
      issueCode = 'validation';
  }

  return {
    field,
    issue: issueCode,
    ...(recordIndex === undefined ? {} : { recordIndex }),
  };
}

/** Shared validation for either legacy user-scoped capture or company-line capture. */
export function validateWhatsAppSourceBatch(input: WhatsAppSourceBatch): WhatsAppSourceBatch {
  const result = batchSchema.safeParse(input);
  if (!result.success) {
    const maxIssues = 8;
    const issues = result.error.issues.slice(0, maxIssues).map(safeBatchIssue);
    throw new WhatsAppSourceBatchValidationError({
      issueCount: result.error.issues.length,
      issues,
      truncated: result.error.issues.length > issues.length,
    });
  }
  return result.data;
}
const cursorSchema = z
  .object({
    v: z.literal(1),
    scope: z.string().regex(/^[a-f0-9]{64}$/),
    at: timestampSchema,
    id: idSchema,
  })
  .strict();
const preferredCursorSchema = cursorSchema.extend({ pinned: z.boolean() }).strict();
type Cursor = z.infer<typeof cursorSchema> & { pinned?: boolean };
interface AccountRow {
  account_id: string;
  label: string;
  settings: WhatsAppSettings;
  revision: number;
}
interface MessageRow {
  payload: WhatsAppMessage;
  at: string;
}
interface ChatRow extends PreferenceRow {
  chat_id: string;
  title: string | null;
  last_message_at: string;
  mode: WhatsAppChat['mode'];
  at: string;
}
const pageSize = 50;
const accountColumns = 'account_id, label, settings, revision';
const cursorTimestamp = `to_char(m.source_timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const recentCapturedEvents = `
  SELECT event.source_timestamp,event.payload FROM (
    SELECT message.source_timestamp,message.payload,'message'::text AS kind,message.message_id AS id
    FROM leaf_whatsapp.messages message WHERE message.tenant_id=c.tenant_id
      AND message.river_user_id=c.river_user_id AND message.account_id=c.account_id
      AND message.chat_id=c.chat_id AND NOT message.removed
    UNION ALL
    SELECT call.source_timestamp,jsonb_build_object('chatTitle',COALESCE(call.payload->>'chatName',
      (SELECT prior.payload->>'chatName' FROM leaf_whatsapp.calls prior
       WHERE prior.tenant_id=c.tenant_id AND prior.river_user_id=c.river_user_id
         AND prior.account_id=c.account_id AND prior.chat_id=c.chat_id
         AND NULLIF(btrim(prior.payload->>'chatName'),'') IS NOT NULL
       ORDER BY prior.source_timestamp DESC,prior.call_id DESC LIMIT 1),
      (SELECT previous.payload->>'chatTitle' FROM leaf_whatsapp.messages previous
       WHERE previous.tenant_id=c.tenant_id AND previous.river_user_id=c.river_user_id
         AND previous.account_id=c.account_id AND previous.chat_id=c.chat_id AND NOT previous.removed
       ORDER BY previous.source_timestamp DESC,previous.message_id DESC LIMIT 1)),
      'timestamp',to_char(call.source_timestamp AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
      'call'::text,call.call_id FROM leaf_whatsapp.calls call WHERE call.tenant_id=c.tenant_id
      AND call.river_user_id=c.river_user_id AND call.account_id=c.account_id AND call.chat_id=c.chat_id
  ) event ORDER BY event.source_timestamp DESC,event.kind DESC,event.id DESC LIMIT 1`;

function validate<T>(schema: z.ZodType<T>, input: T, code: string): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new FoundationError(code);
  return result.data;
}

function scopeValues(owner: WhatsAppOwner, accountId: string): string[] {
  const validated = validate(ownerSchema, owner, 'WHATSAPP_INVALID_OWNER');
  validate(idSchema, accountId, 'WHATSAPP_INVALID_ACCOUNT_ID');
  return [validated.tenantId, validated.riverUserId, accountId];
}

function cursorScope(values: string[], kind: 'chats' | 'messages'): string {
  return createHash('sha256')
    .update(JSON.stringify([kind, ...values]))
    .digest('hex');
}

function decodeCursor(
  cursor: string | undefined,
  scope: string,
  preferences = false,
): Cursor | null {
  if (cursor === undefined) return null;
  if (typeof cursor !== 'string' || cursor.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    throw new FoundationError('WHATSAPP_CURSOR_INVALID');
  }
  try {
    const buffer = Buffer.from(cursor, 'base64url');
    if (buffer.toString('base64url') !== cursor)
      throw new FoundationError('WHATSAPP_CURSOR_INVALID');
    const result = (preferences ? preferredCursorSchema : cursorSchema).safeParse(
      JSON.parse(buffer.toString('utf8')),
    );
    if (!result.success || result.data.scope !== scope)
      throw new FoundationError('WHATSAPP_CURSOR_INVALID');
    return result.data;
  } catch {
    throw new FoundationError('WHATSAPP_CURSOR_INVALID');
  }
}

function encodeCursor(scope: string, at: string, id: string, pinned?: boolean): string {
  return Buffer.from(
    JSON.stringify({ v: 1, scope, at, id, ...(pinned === undefined ? {} : { pinned }) }),
  ).toString('base64url');
}

function accountFromRow(row: AccountRow): WhatsAppAccount {
  return {
    id: row.account_id,
    label: row.label,
    kind: 'personal',
    settings: row.settings,
    revision: row.revision,
  };
}

export class WhatsAppStore {
  constructor(private readonly pool: Pool) {}

  async assertCapturedChats(
    owner: WhatsAppOwner,
    id: string,
    chatIds: readonly string[],
  ): Promise<void> {
    const found = await this.capturedChatIds(owner, id, chatIds);
    if (found.size !== chatIds.length) throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
  }

  async capturedChatIds(
    owner: WhatsAppOwner,
    id: string,
    chatIds: readonly string[],
  ): Promise<Set<string>> {
    const values = [
      ...scopeValues(owner, id),
      chatIds.map((chatId) => validate(idSchema, chatId, 'WHATSAPP_INVALID_CHAT_ID')),
    ];
    const result = await this.pool.query<{ chat_id: string }>(
      `SELECT c.chat_id FROM leaf_whatsapp.chats c
       WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3
         AND c.chat_id=ANY($4::text[])`,
      values,
    );
    return new Set(result.rows.map((row) => row.chat_id));
  }

  private async transaction<T>(
    run: (client: PoolClient) => Promise<T>,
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
        throw rollbackError;
      }
      throw error;
    } finally {
      if (!suppliedClient) client.release(discard);
    }
  }

  private async lockCanonicalSource(client: PoolClient, canonicalSource: string): Promise<void> {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [canonicalSource]);
  }

  private async claimCanonicalSource(
    client: PoolClient,
    owner: WhatsAppOwner,
    id: string,
    canonicalSource: string,
  ): Promise<void> {
    const values = scopeValues(owner, id);
    const account = await client.query<{ canonical_source_ref: string | null }>(
      `SELECT canonical_source_ref FROM leaf_whatsapp.accounts
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 FOR UPDATE`,
      values,
    );
    if (!account.rows[0]) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    if (
      account.rows[0].canonical_source_ref !== null &&
      account.rows[0].canonical_source_ref !== canonicalSource
    )
      throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
    const existing = await client.query<{ account_id: string }>(
      'SELECT account_id FROM leaf_whatsapp.accounts WHERE canonical_source_ref=$1',
      [canonicalSource],
    );
    if (existing.rows[0] && existing.rows[0].account_id !== id)
      throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
    await client.query(
      `UPDATE leaf_whatsapp.accounts SET canonical_source_ref=$4
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
         AND canonical_source_ref IS DISTINCT FROM $4`,
      [...values, canonicalSource],
    );
  }

  async bootstrap(): Promise<void> {
    await this.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('leaf_whatsapp.bootstrap'))");
      await client.query(`
        CREATE SCHEMA IF NOT EXISTS leaf_whatsapp;
        CREATE TABLE IF NOT EXISTS leaf_whatsapp.accounts (
          tenant_id text NOT NULL,
          river_user_id text NOT NULL,
          account_id text NOT NULL UNIQUE,
          label text NOT NULL,
          source_account_ref text NOT NULL UNIQUE,
          settings jsonb NOT NULL CHECK (
            settings->>'mode' IN ('off', 'draft') AND
          settings->'dailySummaryEnabled' = 'false'::jsonb AND
            settings->>'summaryTime' = '22:00' AND
            length(settings->>'timeZone') > 0
          ),
          revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
          source_cursor bigint NOT NULL DEFAULT -1 CHECK (source_cursor >= -1),
          PRIMARY KEY (tenant_id, river_user_id, account_id)
        );
        CREATE TABLE IF NOT EXISTS leaf_whatsapp.chats (
          tenant_id text NOT NULL,
          river_user_id text NOT NULL,
          account_id text NOT NULL,
          chat_id text COLLATE "C" NOT NULL,
          mode text CHECK (mode IN ('off', 'draft', 'auto')),
          PRIMARY KEY (tenant_id, river_user_id, account_id, chat_id),
          FOREIGN KEY (tenant_id, river_user_id, account_id)
            REFERENCES leaf_whatsapp.accounts ON DELETE CASCADE
        );
        ${WHATSAPP_PERSONAL_CALL_SCHEMA};
        ${WHATSAPP_PERSONAL_CALL_INDEX};
        ${WHATSAPP_PERSONAL_CALL_STATUS_SCHEMA};
        CREATE TABLE IF NOT EXISTS leaf_whatsapp.messages (
          tenant_id text NOT NULL,
          river_user_id text NOT NULL,
          account_id text NOT NULL,
          chat_id text COLLATE "C" NOT NULL,
          message_id text COLLATE "C" NOT NULL,
          source_timestamp timestamptz,
          payload jsonb,
          removed boolean NOT NULL,
          CHECK ((removed AND payload IS NULL AND source_timestamp IS NULL) OR
            (NOT removed AND payload IS NOT NULL AND source_timestamp IS NOT NULL)),
          PRIMARY KEY (tenant_id, river_user_id, account_id, chat_id, message_id),
          FOREIGN KEY (tenant_id, river_user_id, account_id)
            REFERENCES leaf_whatsapp.accounts ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS messages_page ON leaf_whatsapp.messages
          (tenant_id, river_user_id, account_id, chat_id, source_timestamp DESC, message_id DESC)
          WHERE NOT removed;
        ALTER TABLE leaf_whatsapp.accounts ADD COLUMN IF NOT EXISTS canonical_source_ref text;
        ALTER TABLE leaf_whatsapp.accounts ADD COLUMN IF NOT EXISTS capture_not_before timestamptz;
        UPDATE leaf_whatsapp.accounts
          SET settings = jsonb_set(settings, '{dailySummaryEnabled}', 'false'::jsonb, true)
          WHERE settings->'dailySummaryEnabled' IS DISTINCT FROM 'false'::jsonb;
        UPDATE leaf_whatsapp.accounts
          SET settings = jsonb_set(settings, '{voiceTranscriptionEnabled}', 'false'::jsonb, true)
          WHERE NOT settings ? 'voiceTranscriptionEnabled';
        CREATE UNIQUE INDEX IF NOT EXISTS accounts_canonical_source ON leaf_whatsapp.accounts
          (canonical_source_ref) WHERE canonical_source_ref IS NOT NULL;
        ${preferenceTable}
        ALTER TABLE leaf_whatsapp.preferences
          ADD COLUMN IF NOT EXISTS daily_summary_enabled boolean NOT NULL DEFAULT false;
      `);
    });
  }

  async ensureAccount(
    binding: WhatsAppBinding,
    initialMode: 'off' | 'draft' = 'draft',
  ): Promise<void> {
    const input = validate(bindingSchema, binding, 'WHATSAPP_INVALID_BINDING');
    const values = scopeValues(input, input.accountId);
    const settings: WhatsAppSettings = {
      mode: validate(z.enum(['off', 'draft']), initialMode, 'WHATSAPP_SETTINGS_INVALID'),
      dailySummaryEnabled: false,
      voiceTranscriptionEnabled: false,
      summaryTime: '22:00',
      timeZone: input.timeZone,
    };
    await this.transaction(async (client) => {
      await client.query(
        `INSERT INTO leaf_whatsapp.accounts
        (tenant_id, river_user_id, account_id, label, source_account_ref, settings)
        VALUES ($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT DO NOTHING`,
        [...values, input.label, input.storePath, JSON.stringify(settings)],
      );
      const result = await client.query<{ label: string; source_account_ref: string }>(
        `SELECT label, source_account_ref FROM leaf_whatsapp.accounts
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 FOR UPDATE`,
        values,
      );
      const row = result.rows[0];
      if (
        !row ||
        row.source_account_ref !== input.storePath ||
        (!input.privateLine && row.label !== input.label)
      ) {
        throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
      }
    });
  }

  /** Canonical ownership survives config changes/replicas without exposing local paths. */
  async ensureClaimedSource(
    binding: WhatsAppBinding,
    authorize?: (client: PoolClient) => Promise<void>,
  ): Promise<void> {
    const input = validate(bindingSchema, binding, 'WHATSAPP_INVALID_BINDING');
    const canonicalSource = canonicalWhatsAppSource(input);
    const values = scopeValues(input, input.accountId);
    const settings: WhatsAppSettings = {
      mode: 'off',
      dailySummaryEnabled: false,
      voiceTranscriptionEnabled: false,
      summaryTime: '22:00',
      timeZone: input.timeZone,
    };
    await this.transaction(async (client) => {
      if (authorize) await authorize(client);
      await this.lockCanonicalSource(client, canonicalSource);
      await client.query(
        `INSERT INTO leaf_whatsapp.accounts
         (tenant_id,river_user_id,account_id,label,source_account_ref,settings)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb) ON CONFLICT DO NOTHING`,
        [...values, input.label, input.storePath, JSON.stringify(settings)],
      );
      const account = await client.query<{ source_account_ref: string }>(
        `SELECT source_account_ref FROM leaf_whatsapp.accounts
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 FOR UPDATE`,
        values,
      );
      if (!account.rows[0] || account.rows[0].source_account_ref !== input.storePath)
        throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
      await this.claimCanonicalSource(client, input, input.accountId, canonicalSource);
      if (authorize) await authorize(client);
    });
  }

  async claimSource(
    owner: WhatsAppOwner,
    id: string,
    canonical: string,
    authorize?: (client: PoolClient) => Promise<void>,
  ): Promise<void> {
    const sourcePath = validate(
      z.string().min(1).max(4096).refine(isAbsolute),
      canonical,
      'WHATSAPP_SOURCE_PATH_INVALID',
    );
    const canonicalSource = canonicalWhatsAppSourcePath(sourcePath);
    await this.transaction(async (client) => {
      if (authorize) await authorize(client);
      await this.lockCanonicalSource(client, canonicalSource);
      await this.claimCanonicalSource(client, owner, id, canonicalSource);
      if (authorize) await authorize(client);
    });
  }

  async accounts(owner: WhatsAppOwner): Promise<WhatsAppAccount[]> {
    const input = validate(ownerSchema, owner, 'WHATSAPP_INVALID_OWNER');
    const result = await this.pool.query<AccountRow>(
      `SELECT ${accountColumns} FROM leaf_whatsapp.accounts
       WHERE tenant_id=$1 AND river_user_id=$2 ORDER BY account_id COLLATE "C"`,
      [input.tenantId, input.riverUserId],
    );
    return result.rows.map(accountFromRow);
  }

  async account(owner: WhatsAppOwner, id: string): Promise<WhatsAppAccount> {
    const result = await this.pool.query<AccountRow>(
      `SELECT ${accountColumns} FROM leaf_whatsapp.accounts
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
      scopeValues(owner, id),
    );
    if (!result.rows[0]) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    return accountFromRow(result.rows[0]);
  }

  async settings(
    owner: WhatsAppOwner,
    id: string,
    input: WhatsAppSettings,
    expectedRevision: number,
    authorize?: (client: PoolClient) => Promise<void>,
  ): Promise<WhatsAppAccount> {
    const values = scopeValues(owner, id);
    const settings = validate(settingsSchema, input, 'WHATSAPP_SETTINGS_INVALID');
    validate(z.number().int().positive().safe(), expectedRevision, 'WHATSAPP_INVALID_REVISION');
    return this.transaction(async (client) => {
      if (authorize) await authorize(client);
      const locked = await client.query<AccountRow>(
        `SELECT ${accountColumns} FROM leaf_whatsapp.accounts
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 FOR UPDATE`,
        values,
      );
      if (!locked.rows[0]) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      if (locked.rows[0].revision !== expectedRevision)
        throw new FoundationError('WHATSAPP_REVISION_CONFLICT');
      const result = await client.query<AccountRow>(
        `UPDATE leaf_whatsapp.accounts SET settings=$4::jsonb, revision=revision+1
         WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND revision=$5
         RETURNING ${accountColumns}`,
        [...values, JSON.stringify(settings), expectedRevision],
      );
      if (!result.rows[0]) throw new FoundationError('WHATSAPP_REVISION_CONFLICT');
      if (authorize) await authorize(client);
      return accountFromRow(result.rows[0]);
    });
  }

  async chat(owner: WhatsAppOwner, id: string, chatId: string): Promise<void> {
    const values = [
      ...scopeValues(owner, id),
      validate(idSchema, chatId, 'WHATSAPP_INVALID_CHAT_ID'),
    ];
    await this.account(owner, id);
    const result = await this.pool.query<{ chat_id: string }>(
      `SELECT c.chat_id FROM leaf_whatsapp.chats c
       WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3 AND c.chat_id=$4
         AND EXISTS (SELECT 1 FROM leaf_whatsapp.messages m
           WHERE m.tenant_id=c.tenant_id AND m.river_user_id=c.river_user_id
             AND m.account_id=c.account_id AND m.chat_id=c.chat_id AND NOT m.removed)`,
      values,
    );
    if (!result.rows[0]) throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
  }

  async verifySource(owner: WhatsAppOwner, id: string, canonical: string): Promise<void> {
    const canonicalSource = canonicalWhatsAppSourcePath(canonical);
    const result = await this.pool.query<{
      canonical_source_ref: string | null;
      claimed_elsewhere: boolean;
    }>(
      `SELECT a.canonical_source_ref, EXISTS (SELECT 1 FROM leaf_whatsapp.accounts other
         WHERE other.canonical_source_ref=$4 AND other.account_id<>a.account_id) AS claimed_elsewhere
       FROM leaf_whatsapp.accounts a WHERE a.tenant_id=$1 AND a.river_user_id=$2 AND a.account_id=$3`,
      [...scopeValues(owner, id), canonicalSource],
    );
    const row = result.rows[0];
    if (!row) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    if (row.claimed_elsewhere) throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
    if (row.canonical_source_ref === null) throw new FoundationError('WHATSAPP_SOURCE_UNCLAIMED');
    if (row.canonical_source_ref !== canonicalSource)
      throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
  }

  async message(
    owner: WhatsAppOwner,
    id: string,
    chatId: string,
    messageId: string,
    binding?: WhatsAppBinding,
  ): Promise<WhatsAppMessage> {
    const values = [
      ...scopeValues(owner, id),
      validate(idSchema, chatId, 'WHATSAPP_INVALID_CHAT_ID'),
      validate(idSchema, messageId, 'WHATSAPP_MESSAGE_NOT_FOUND'),
    ];
    await this.account(owner, id);
    const result = await this.pool.query<{ payload: WhatsAppMessage }>(
      `SELECT payload FROM leaf_whatsapp.messages
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND chat_id=$4
         AND message_id=$5 AND NOT removed`,
      values,
    );
    if (!result.rows[0]) throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
    const messages = await this.currentMessageNames(
      owner,
      id,
      [validateWhatsAppMessage(result.rows[0].payload)],
      binding,
    );
    return messages[0];
  }

  private async currentContactNames(
    owner: WhatsAppOwner,
    id: string,
    ids: string[],
    binding?: WhatsAppBinding,
  ): Promise<ReturnType<typeof readWhatsAppContactNames>> {
    if (!binding) return new Map();
    if (!ids.some((value) => whatsappContactId.safeParse(value).success)) return new Map();
    const path = await this.verifiedContactSource(owner, id, binding);
    return withWhatsAppContactsSource(path, (database) => readWhatsAppContactNames(database, ids));
  }

  private async verifiedContactSource(
    owner: WhatsAppOwner,
    id: string,
    binding: WhatsAppBinding,
  ): Promise<string> {
    if (
      binding.tenantId !== owner.tenantId ||
      binding.riverUserId !== owner.riverUserId ||
      binding.accountId !== id
    )
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    const path = canonicalWhatsAppSource(binding);
    await this.verifySource(owner, id, path);
    return path;
  }

  async currentMessageNames(
    owner: WhatsAppOwner,
    id: string,
    messages: WhatsAppMessage[],
    binding?: WhatsAppBinding,
  ): Promise<WhatsAppMessage[]> {
    const ids = new Set<string>();
    for (const message of messages) {
      ids.add(message.chatId);
      if (message.senderId) ids.add(message.senderId);
    }
    let names: Awaited<ReturnType<WhatsAppStore['currentContactNames']>>;
    try {
      names = await this.currentContactNames(owner, id, [...ids], binding);
    } catch (error) {
      if (error instanceof FoundationError && error.code === 'WHATSAPP_SOURCE_UNAVAILABLE') {
        return messages;
      }
      throw error;
    }
    return messages.map((message) => {
      const result = { ...message };
      const sender = message.senderId === undefined ? undefined : names.get(message.senderId);
      const title = names.get(message.chatId);
      if (sender) {
        delete result.senderName;
        const display = sender.displayName ?? sender.phone;
        if (display !== undefined) result.senderName = display;
      }
      if (title) {
        delete result.chatTitle;
        const display = title.displayName ?? title.phone;
        if (display !== undefined) result.chatTitle = display;
      }
      return result;
    });
  }

  /** Contact selection does not create a chat or manufacture a history timestamp. */
  async contactChat(binding: WhatsAppBinding, contactId: string): Promise<WhatsAppChat> {
    if (!whatsappContactId.safeParse(contactId).success)
      throw new FoundationError('WHATSAPP_CONTACT_ID_INVALID');
    await this.account(binding, binding.accountId);
    const path = canonicalWhatsAppSource(binding);
    await this.verifySource(binding, binding.accountId, path);
    const contact = readWhatsAppContactSource(path, binding.accountId, contactId);
    const chat = await this.readCapturedChat(binding, contactId);
    const title = contact.displayName ?? contact.phone;
    return {
      id: chat.id,
      lastMessageAt: chat.lastMessageAt,
      mode: chat.mode,
      ...(title === undefined ? {} : { title }),
    };
  }

  async readCapturedChat(binding: WhatsAppBinding, chatId: string): Promise<WhatsAppChat> {
    const id = validate(idSchema, chatId, 'WHATSAPP_INVALID_CHAT_ID');
    const result = await this.pool.query<ChatRow>(
      `
      SELECT c.chat_id,c.mode,m.payload->>'chatTitle' AS title,
        m.payload->>'timestamp' AS last_message_at,${cursorTimestamp} AS at
      FROM leaf_whatsapp.chats c JOIN LATERAL (
        ${recentCapturedEvents}
      ) m ON true
      WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3 AND c.chat_id=$4`,
      [...scopeValues(binding, binding.accountId), id],
    );
    const row = result.rows[0];
    if (!row) throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
    return {
      id: row.chat_id,
      mode: row.mode,
      lastMessageAt: row.last_message_at,
      ...(row.title == null ? {} : { title: row.title }),
    };
  }

  async preferences(
    owner: WhatsAppOwner,
    id: string,
    chatId: string,
    input?: WhatsAppPreferenceInput,
    authorize?: (client: PoolClient) => Promise<void>,
  ): Promise<WhatsAppChatPreferences> {
    const values = [
      ...scopeValues(owner, id),
      validate(idSchema, chatId, 'WHATSAPP_INVALID_CHAT_ID'),
    ];
    const parsed =
      input === undefined
        ? undefined
        : validate(preferenceInputSchema, input, 'WHATSAPP_PREFERENCES_INVALID');
    return this.transaction(async (client) => {
      if (authorize) await authorize(client);
      const account = await client.query(
        `SELECT 1 FROM leaf_whatsapp.accounts
        WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 FOR UPDATE`,
        values.slice(0, 3),
      );
      if (!account.rows[0]) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      const chat = await client.query(
        `SELECT 1 FROM leaf_whatsapp.chats c
        WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3 AND c.chat_id=$4
          AND (EXISTS (SELECT 1 FROM leaf_whatsapp.messages m WHERE m.tenant_id=c.tenant_id
            AND m.river_user_id=c.river_user_id AND m.account_id=c.account_id
            AND m.chat_id=c.chat_id AND NOT m.removed) OR EXISTS (
              SELECT 1 FROM leaf_whatsapp.calls call WHERE call.tenant_id=c.tenant_id
                AND call.river_user_id=c.river_user_id AND call.account_id=c.account_id AND call.chat_id=c.chat_id))`,
        values,
      );
      if (!chat.rows[0]) throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
      if (parsed !== undefined) await writePreference(client, values, parsed);
      const result = await client.query<PreferenceRow>(
        `SELECT ${preferenceColumns}
        FROM leaf_whatsapp.chats c ${preferenceJoins}
        WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3 AND c.chat_id=$4`,
        values,
      );
      if (!result.rows[0]) throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
      if (authorize) await authorize(client);
      return preferenceFromRow(chatId, result.rows[0]);
    });
  }

  async chats(
    owner: WhatsAppOwner,
    id: string,
    cursor?: string,
    search?: string,
    kind: WhatsAppChatFilter = 'all',
    sort: WhatsAppChatSort = 'newest',
    binding?: WhatsAppBinding,
  ): Promise<WhatsAppPage<WhatsAppChat>> {
    return this.chatPage(owner, id, cursor, search, kind, sort, binding);
  }

  async preferredChats(
    owner: WhatsAppOwner,
    id: string,
    cursor?: string,
    search?: string,
    kind: WhatsAppChatFilter = 'all',
    sort: WhatsAppChatSort = 'newest',
    binding?: WhatsAppBinding,
    unreadOnly = false,
  ): Promise<WhatsAppPage<WhatsAppPreferredChat>> {
    const page = await this.chatPage(
      owner,
      id,
      cursor,
      search,
      kind,
      sort,
      binding,
      unreadOnly,
      true,
    );
    return {
      ...page,
      items: page.items.map((chat) => {
        if (!('preferences' in chat)) throw new FoundationError('WHATSAPP_PREFERENCES_INVALID');
        return chat;
      }),
    };
  }

  private async chatPage(
    owner: WhatsAppOwner,
    id: string,
    cursor?: string,
    search?: string,
    kind: WhatsAppChatFilter = 'all',
    sort: WhatsAppChatSort = 'newest',
    binding?: WhatsAppBinding,
    unreadOnly = false,
    includePreferences = false,
  ): Promise<WhatsAppPage<WhatsAppChat | WhatsAppPreferredChat>> {
    const values = scopeValues(owner, id);
    const term = normalizeWhatsAppChatSearch(search);
    if (!z.enum(['all', 'direct', 'group']).safeParse(kind).success)
      throw new FoundationError('WHATSAPP_CHAT_FILTER_INVALID');
    if (!z.enum(['newest', 'oldest']).safeParse(sort).success)
      throw new FoundationError('WHATSAPP_CHAT_SORT_INVALID');
    if (typeof unreadOnly !== 'boolean') throw new FoundationError('WHATSAPP_CHAT_FILTER_INVALID');
    const phone = /^[+\d\s().-]+$/.test(term) ? term.replace(/\D/g, '') : '';
    const currentNameSearch = binding !== undefined && term.length > 0 && kind !== 'group';
    const searchScope = term
      ? [
          ...values,
          'search',
          term,
          'message_content_v1',
          ...(currentNameSearch ? ['current_contact_names_v1'] : []),
        ]
      : values;
    const filterScope = kind === 'all' ? searchScope : [...searchScope, 'filter', kind];
    const scope = cursorScope(
      [
        ...(sort === 'newest' ? filterScope : [...filterScope, 'sort', sort]),
        ...(includePreferences ? ['preferences'] : []),
        ...(unreadOnly ? ['unread'] : []),
      ],
      'chats',
    );
    const after = decodeCursor(cursor, scope, includePreferences);
    if (includePreferences && after !== null && after.pinned === undefined)
      throw new FoundationError('WHATSAPP_CURSOR_INVALID');
    await this.account(owner, id);
    const filter = kind === 'all' ? '' : `AND c.chat_id ~ $${includePreferences ? 10 : 8}`;
    const filterValues =
      kind === 'all' ? [] : [kind === 'group' ? whatsappGroupJidPattern : whatsappDirectJidPattern];
    const direction = sort === 'oldest' ? 'ASC' : 'DESC';
    const comparison = sort === 'oldest' ? '>' : '<';
    const readPage = (client: Pool | PoolClient, currentNames: boolean) =>
      client.query<ChatRow>(
        `
      SELECT c.chat_id, c.mode, m.payload->>'chatTitle' AS title,
        m.payload->>'timestamp' AS last_message_at, ${cursorTimestamp} AS at${includePreferences ? `, ${preferenceColumns}` : ''}
      FROM leaf_whatsapp.chats c
      ${includePreferences ? preferenceJoins : ''}
      JOIN LATERAL (
        ${recentCapturedEvents}
      ) m ON true
      WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3
        ${filter}
        AND ($6::text = '' OR ${
          currentNames
            ? `EXISTS (SELECT 1 FROM pg_temp.leaf_whatsapp_contact_search n
            WHERE n.chat_id=c.chat_id AND n.name_matches)
          OR (NOT EXISTS (SELECT 1 FROM pg_temp.leaf_whatsapp_contact_search n WHERE n.chat_id=c.chat_id)
            AND strpos(lower(m.payload->>'chatTitle'),lower($6)) > 0)`
            : `strpos(lower(m.payload->>'chatTitle'),lower($6)) > 0`
        }
          OR (c.chat_id ~ '^[0-9]+@lid$' AND lower(c.chat_id)=lower($6))
          OR (c.chat_id !~ '^[0-9]+@lid$' AND strpos(lower(c.chat_id),lower($6)) > 0)
          OR ($7::text <> '' AND c.chat_id ~ '^[0-9]+@s[.]whatsapp[.]net$'
            AND strpos(split_part(c.chat_id,'@',1),$7) > 0)
          OR EXISTS (
            SELECT 1 FROM leaf_whatsapp.messages searched
            WHERE searched.tenant_id=c.tenant_id AND searched.river_user_id=c.river_user_id
              AND searched.account_id=c.account_id AND searched.chat_id=c.chat_id
              AND NOT searched.removed
              AND (strpos(lower(searched.payload->>'text'),lower($6)) > 0
                OR strpos(lower(searched.payload->'media'->>'caption'),lower($6)) > 0)))
        ${
          includePreferences
            ? `AND (NOT $9::boolean OR (a.source_cursor >= 0 AND unread.count > 0))
        AND ($4::timestamptz IS NULL OR
          (CASE WHEN p.chat_id IS NULL THEN false ELSE p.pinned END) < $8::boolean OR
          ((CASE WHEN p.chat_id IS NULL THEN false ELSE p.pinned END) = $8::boolean AND
            (m.source_timestamp,c.chat_id) ${comparison} ($4::timestamptz,$5::text COLLATE "C")))`
            : `AND ($4::timestamptz IS NULL OR (m.source_timestamp,c.chat_id) ${comparison} ($4::timestamptz,$5::text COLLATE "C"))`
        }
      ORDER BY ${includePreferences ? 'pinned DESC, ' : ''}m.source_timestamp ${direction}, c.chat_id ${direction} LIMIT 51`,
        [
          ...values,
          after?.at ?? null,
          after?.id ?? null,
          term,
          phone,
          ...(includePreferences ? [after?.pinned ?? null, unreadOnly] : []),
          ...filterValues,
        ],
      );
    const readStoredPage = async () => {
      const result = await readPage(this.pool, false);
      const names = await this.currentContactNames(
        owner,
        id,
        result.rows.slice(0, pageSize).map((row) => row.chat_id),
        binding,
      );
      return { result, names };
    };
    const candidatesPage = (
      client: Pool | PoolClient,
      anchor: string | null,
    ): Promise<QueryResult<{ chat_id: string }>> =>
      client.query<{ chat_id: string }>(
        `
      SELECT c.chat_id FROM leaf_whatsapp.chats c
      WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3
        AND c.chat_id ~ $4 AND ($5::text IS NULL OR c.chat_id > $5::text COLLATE "C")
        AND (EXISTS (SELECT 1 FROM leaf_whatsapp.messages m WHERE m.tenant_id=c.tenant_id
          AND m.river_user_id=c.river_user_id AND m.account_id=c.account_id
          AND m.chat_id=c.chat_id AND NOT m.removed) OR EXISTS (
            SELECT 1 FROM leaf_whatsapp.calls call WHERE call.tenant_id=c.tenant_id
              AND call.river_user_id=c.river_user_id AND call.account_id=c.account_id AND call.chat_id=c.chat_id))
      ORDER BY c.chat_id LIMIT 100`,
        [...values, whatsappDirectJidPattern, anchor],
      );
    const readCurrentPage = async (sourceBinding: WhatsAppBinding) => {
      if ((await candidatesPage(this.pool, null)).rows.length === 0) return readStoredPage();
      const path = await this.verifiedContactSource(owner, id, sourceBinding);
      return this.transaction((client) =>
        withWhatsAppContactsSnapshot(path, async (database) => {
          await client.query(`CREATE TEMP TABLE leaf_whatsapp_contact_search (
          chat_id text COLLATE "C" PRIMARY KEY,name_matches boolean NOT NULL) ON COMMIT DROP`);
          let anchor: string | null = null;
          const needle = term.toLowerCase();
          for (;;) {
            const candidates = await candidatesPage(client, anchor);
            const contacts = readWhatsAppContactNames(
              database,
              candidates.rows.map((row) => row.chat_id),
            );
            if (contacts.size > 0) {
              const matches = [...contacts].map(([chat_id, name]) => ({
                chat_id,
                name_matches:
                  (name.displayName ?? name.phone)?.toLowerCase().includes(needle) === true ||
                  (phone.length > 0 &&
                    name.phone !== undefined &&
                    name.phone.replace(/\D/g, '').includes(phone)),
              }));
              await client.query(
                `INSERT INTO pg_temp.leaf_whatsapp_contact_search
              SELECT chat_id,name_matches FROM jsonb_to_recordset($1::jsonb)
                AS contact(chat_id text,name_matches boolean)`,
                [JSON.stringify(matches)],
              );
            }
            if (candidates.rows.length < 100) break;
            anchor = candidates.rows[candidates.rows.length - 1].chat_id;
          }
          const result = await readPage(client, true);
          const names = readWhatsAppContactNames(
            database,
            result.rows.slice(0, pageSize).map((row) => row.chat_id),
          );
          return { result, names };
        }),
      );
    };
    const page =
      currentNameSearch && binding !== undefined
        ? await readCurrentPage(binding)
        : await readStoredPage();
    const { result, names } = page;
    const rows = result.rows.slice(0, pageSize);
    const last = rows[rows.length - 1];
    return {
      items: rows.map((row) => {
        const current = names.get(row.chat_id);
        const title = current === undefined ? row.title : (current.displayName ?? current.phone);
        const chat: WhatsAppChat = {
          id: row.chat_id,
          lastMessageAt: row.last_message_at,
          mode: row.mode,
          ...(title === null || title === undefined ? {} : { title }),
        };
        return includePreferences
          ? { ...chat, preferences: preferenceFromRow(row.chat_id, row) }
          : chat;
      }),
      nextCursor:
        result.rows.length > pageSize
          ? encodeCursor(scope, last.at, last.chat_id, includePreferences ? last.pinned : undefined)
          : null,
    };
  }

  async messages(
    owner: WhatsAppOwner,
    id: string,
    chatId: string,
    cursor?: string,
    query?: WhatsAppMessageQuery,
    binding?: WhatsAppBinding,
  ): Promise<WhatsAppPage<WhatsAppMessage>> {
    const values = [
      ...scopeValues(owner, id),
      validate(idSchema, chatId, 'WHATSAPP_INVALID_CHAT_ID'),
    ];
    const filters = normalizeWhatsAppMessageQuery(query);
    const scope = cursorScope(
      Object.keys(filters).length === 0 ? values : [...values, 'query', JSON.stringify(filters)],
      'messages',
    );
    let anchor = decodeCursor(cursor, scope);
    await this.account(owner, id);
    const matches: MessageRow[] = [];
    while (matches.length <= pageSize) {
      const result = await this.pool.query<MessageRow>(
        `
      SELECT m.payload, ${cursorTimestamp} AS at FROM leaf_whatsapp.messages m
      WHERE m.tenant_id=$1 AND m.river_user_id=$2 AND m.account_id=$3 AND m.chat_id=$4 AND NOT m.removed
        AND ($5::timestamptz IS NULL OR (m.source_timestamp,m.message_id) < ($5::timestamptz,$6::text COLLATE "C"))
        AND ($7::text IS NULL OR strpos(lower(m.payload->>'text'),lower($7)) > 0
          OR strpos(lower(m.payload->'media'->>'caption'),lower($7)) > 0
          OR strpos(lower(m.payload->'media'->>'filename'),lower($7)) > 0)
        AND ($8::text IS NULL OR m.payload->'media'->>'type'=$8
          OR ($8='link' AND (m.payload->>'text' ~* 'https?://'
            OR m.payload->'media'->>'caption' ~* 'https?://')))
        AND ($9::text IS NULL OR m.payload->>'senderId'=$9)
        AND ($10::timestamptz IS NULL OR m.source_timestamp > $10::timestamptz)
        AND ($11::timestamptz IS NULL OR m.source_timestamp < $11::timestamptz)
      ORDER BY m.source_timestamp DESC, m.message_id DESC LIMIT 51`,
        [
          ...values,
          anchor?.at ?? null,
          anchor?.id ?? null,
          filters.search ?? null,
          filters.type ?? null,
          filters.senderId ?? null,
          filters.after ?? null,
          filters.before ?? null,
        ],
      );
      for (const row of result.rows) {
        if (filters.type !== 'link' || hasHttpLink(row.payload)) matches.push(row);
        if (matches.length > pageSize) break;
      }
      if (matches.length > pageSize || result.rows.length <= pageSize) break;
      const lastCandidate = result.rows[result.rows.length - 1];
      anchor = { v: 1, scope, at: lastCandidate.at, id: lastCandidate.payload.id };
    }
    const rows = matches.slice(0, pageSize);
    const last = rows[rows.length - 1];
    return {
      items: await this.currentMessageNames(
        owner,
        id,
        rows.map((row) => row.payload),
        binding,
      ),
      nextCursor: matches.length > pageSize ? encodeCursor(scope, last.at, last.payload.id) : null,
    };
  }

  async captureCutoff(
    owner: WhatsAppOwner,
    id: string,
    client: PoolClient,
  ): Promise<number | null> {
    const result = await client.query<{ cutoff_ms: string | null }>(
      `SELECT ceil(extract(epoch FROM capture_not_before)*1000)::text AS cutoff_ms
       FROM leaf_whatsapp.accounts
       WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 FOR UPDATE`,
      scopeValues(owner, id),
    );
    const row = result.rows[0];
    if (!row) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    if (row.cutoff_ms === null) return null;
    const cutoff = Number(row.cutoff_ms);
    if (!Number.isSafeInteger(cutoff) || cutoff <= 0)
      throw new FoundationError('WHATSAPP_INVALID_SOURCE_BATCH');
    return cutoff;
  }

  async capture(
    owner: WhatsAppOwner,
    id: string,
    batch: WhatsAppSourceBatch,
    authorize?: (client: PoolClient) => Promise<void>,
    suppliedClient?: PoolClient,
  ): Promise<void> {
    const values = scopeValues(owner, id);
    const source = validateWhatsAppSourceBatch(batch);
    await this.transaction(async (client) => {
      if (authorize) await authorize(client);
      // Keep historical message capture complete; account ownership still scopes every write.
      await this.captureCutoff(owner, id, client);
      await client.query(
        `INSERT INTO leaf_whatsapp.messages AS stored
        (tenant_id,river_user_id,account_id,chat_id,message_id,removed)
        SELECT $1,$2,$3,r."chatId",r."messageId",true
        FROM jsonb_to_recordset($4::jsonb) AS r("chatId" text,"messageId" text)
        GROUP BY r."chatId",r."messageId"
        ON CONFLICT (tenant_id,river_user_id,account_id,chat_id,message_id)
        DO UPDATE SET removed=true,payload=NULL,source_timestamp=NULL
        WHERE stored.tenant_id=$1 AND stored.river_user_id=$2 AND stored.account_id=$3
          AND (NOT stored.removed OR stored.payload IS NOT NULL OR stored.source_timestamp IS NOT NULL)`,
        [...values, JSON.stringify(source.removals)],
      );
      if (source.aliasRemovals?.length) {
        await client.query(
          `UPDATE leaf_whatsapp.messages AS stored
           SET removed=true,payload=NULL,source_timestamp=NULL
           FROM jsonb_to_recordset($4::jsonb) AS r("chatId" text,"messageId" text)
           WHERE stored.tenant_id=$1 AND stored.river_user_id=$2 AND stored.account_id=$3
             AND stored.chat_id=r."chatId" AND stored.message_id=r."messageId"
             AND (NOT stored.removed OR stored.payload IS NOT NULL OR stored.source_timestamp IS NOT NULL)`,
          [...values, JSON.stringify(source.aliasRemovals)],
        );
      }
      await client.query(
        `INSERT INTO leaf_whatsapp.chats
        (tenant_id,river_user_id,account_id,chat_id)
        SELECT DISTINCT $1,$2,$3,m->>'chatId' FROM jsonb_array_elements($4::jsonb) m
        ON CONFLICT (tenant_id,river_user_id,account_id,chat_id) DO NOTHING`,
        [...values, JSON.stringify(source.messages)],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp.messages AS stored
        (tenant_id,river_user_id,account_id,chat_id,message_id,source_timestamp,payload,removed)
        SELECT $1,$2,$3,m->>'chatId',m->>'id',(m->>'timestamp')::timestamptz,m,false
        FROM jsonb_array_elements($4::jsonb) m
        ON CONFLICT (tenant_id,river_user_id,account_id,chat_id,message_id)
        DO UPDATE SET source_timestamp=EXCLUDED.source_timestamp,payload=EXCLUDED.payload
        WHERE stored.tenant_id=$1 AND stored.river_user_id=$2 AND stored.account_id=$3 AND NOT stored.removed
          AND (stored.source_timestamp IS DISTINCT FROM EXCLUDED.source_timestamp
            OR stored.payload IS DISTINCT FROM EXCLUDED.payload)`,
        [...values, JSON.stringify(source.messages)],
      );
      await client.query(
        `UPDATE leaf_whatsapp.accounts SET source_cursor=GREATEST(source_cursor,$4)
        WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND source_cursor < $4`,
        [...values, source.sourceCursor],
      );
      if (authorize) await authorize(client);
    }, suppliedClient);
  }
}
