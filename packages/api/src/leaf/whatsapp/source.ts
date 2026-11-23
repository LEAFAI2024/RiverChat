import { z } from 'zod';
import { statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join, isAbsolute } from 'node:path';
import type { WhatsAppMessage } from 'librechat-data-provider';
import type { ProjectedCallEvent } from './callEvents';
import type { WhatsAppSourceBatch } from './types';
import { iterateCallEvents, WhatsAppCallSourceError } from './callEvents';
import { registerShutdownTask } from '../../app/shutdown';
import { FoundationError } from '../foundation/types';

interface SourceReader {
  database: DatabaseSync;
  identity: string;
  busy: boolean;
  dispose: boolean;
  lastUsed: number;
  completed?: {
    version: number;
    sourceCursor: number;
    includeReplyText: boolean;
    includeCalls: boolean;
    callSourceError?: WhatsAppCallSourceError['code'];
  };
}

interface SourceReadGate {
  scopeKey: string;
  afterRead: () => Promise<void>;
}

const readers = new Map<string, SourceReader>();
const readerIdleMs = 60000;
const maxReaders = 64;
let cleanupTimer: NodeJS.Timeout | undefined;

/** File identity detects replacement only; content freshness comes exclusively from SQLite. */
function sourceIdentity(filename: string): string {
  try {
    const identity = statSync(filename, { bigint: true });
    if (!identity.isFile() || identity.ino === 0n)
      throw new FoundationError('WHATSAPP_SOURCE_IDENTITY_UNAVAILABLE');
    return `${identity.dev}:${identity.ino}`;
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('WHATSAPP_SOURCE_UNAVAILABLE');
  }
}

function closeReader(key: string, reader: SourceReader): void {
  if (reader.busy) {
    reader.dispose = true;
    return;
  }
  reader.database.close();
  readers.delete(key);
}

export function closeWhatsAppSourceReaders(): void {
  clearInterval(cleanupTimer);
  cleanupTimer = undefined;
  for (const [key, reader] of readers) closeReader(key, reader);
}

function acquireReader(key: string, filename: string): SourceReader {
  const identity = sourceIdentity(filename);
  let reader = readers.get(key);
  if (reader?.busy) throw new FoundationError('WHATSAPP_SYNC_RUNNING');
  if (reader && (reader.identity !== identity || Date.now() - reader.lastUsed >= readerIdleMs)) {
    closeReader(key, reader);
    reader = undefined;
  }
  if (!reader) {
    if (readers.size >= maxReaders) {
      const idle = [...readers]
        .filter(([, entry]) => !entry.busy)
        .sort((left, right) => left[1].lastUsed - right[1].lastUsed)[0];
      if (!idle) throw new FoundationError('WHATSAPP_SOURCE_READER_LIMIT');
      closeReader(...idle);
    }
    let database: DatabaseSync;
    try {
      database = new DatabaseSync(filename, { readOnly: true, timeout: 250 });
    } catch {
      throw new FoundationError('WHATSAPP_SOURCE_UNAVAILABLE');
    }
    reader = { database, identity, busy: false, dispose: false, lastUsed: Date.now() };
    try {
      if (sourceIdentity(filename) !== identity)
        throw new FoundationError('WHATSAPP_SOURCE_REPLACED');
    } catch (error) {
      database.close();
      throw error;
    }
    readers.set(key, reader);
  }
  if (!cleanupTimer) {
    cleanupTimer = setInterval(() => {
      for (const [entryKey, entry] of readers) {
        if (!entry.busy && Date.now() - entry.lastUsed >= readerIdleMs)
          closeReader(entryKey, entry);
      }
      if (readers.size === 0) {
        clearInterval(cleanupTimer);
        cleanupTimer = undefined;
      }
    }, 15000);
    cleanupTimer.unref();
  }
  reader.busy = true;
  return reader;
}

registerShutdownTask('WhatsApp SQLite source readers', closeWhatsAppSourceReaders);

const nullableText = z.string().nullable();
const sourceRow = z.object({
  rowid: z.number().int().positive().safe(),
  chat_jid: z.string().min(1),
  msg_id: z.string().min(1),
  chat_name: nullableText,
  sender_jid: nullableText,
  sender_name: nullableText.optional(),
  quoted_msg_id: nullableText.optional(),
  quoted_sender_jid: nullableText.optional(),
  is_forwarded: z
    .union([z.literal(0), z.literal(1)])
    .nullable()
    .optional(),
  ts: z.number().int().nonnegative().safe(),
  from_me: z.union([z.literal(0), z.literal(1)]),
  text: nullableText,
  display_text: nullableText,
  media_type: nullableText,
  media_caption: nullableText,
  filename: nullableText,
  mime_type: nullableText,
});
const removalRow = z.object({ chat_jid: z.string().min(1), msg_id: z.string().min(1) });
const requiredColumns = [
  'rowid',
  'chat_jid',
  'msg_id',
  'chat_name',
  'sender_jid',
  'ts',
  'from_me',
  'text',
  'display_text',
  'media_type',
  'media_caption',
  'filename',
  'mime_type',
  'deleted_at',
];

function toMessage(row: z.infer<typeof sourceRow>, includeReplyText: boolean): WhatsAppMessage {
  const timestamp = new Date(row.ts * 1000);
  if (!Number.isFinite(timestamp.getTime()))
    throw new FoundationError('WHATSAPP_SOURCE_TIMESTAMP_INVALID');
  const message: WhatsAppMessage = {
    id: row.msg_id,
    chatId: row.chat_jid,
    timestamp: timestamp.toISOString(),
    fromMe: row.from_me === 1,
  };
  if (row.chat_name) message.chatTitle = row.chat_name;
  if (row.sender_jid) message.senderId = row.sender_jid;
  if (
    row.sender_name !== undefined &&
    row.sender_name !== null &&
    row.sender_name.trim().length > 0
  )
    message.senderName = row.sender_name;
  if (
    row.quoted_msg_id !== undefined &&
    row.quoted_msg_id !== null &&
    row.quoted_msg_id.trim().length > 0
  ) {
    message.replyTo = { messageId: row.quoted_msg_id };
    if (
      row.quoted_sender_jid !== undefined &&
      row.quoted_sender_jid !== null &&
      row.quoted_sender_jid.trim().length > 0
    )
      message.replyTo.senderId = row.quoted_sender_jid;
  }
  if (row.is_forwarded !== undefined && row.is_forwarded !== null)
    message.forwarded = row.is_forwarded === 1;
  const visibleText = row.display_text !== null ? row.display_text : row.text;
  if (visibleText !== null && visibleText !== '') message.text = visibleText;
  if (includeReplyText && message.replyTo) message.replyText = row.text;
  if (row.media_type) {
    message.media = { type: row.media_type };
    if (row.media_caption) message.media.caption = row.media_caption;
    if (row.filename) message.media.filename = row.filename;
    if (row.mime_type) message.media.mimeType = row.mime_type;
  }
  if (!message.text && !message.media) throw new FoundationError('WHATSAPP_SOURCE_CONTENT_MISSING');
  return message;
}

/** Read-only companion snapshot: re-read edits and deletions, not just inserted row IDs. */
export async function readWhatsAppSource(
  storePath: string,
  consume: (batch: WhatsAppSourceBatch) => Promise<void>,
  gate?: SourceReadGate,
  options?: {
    includeReplyText?: boolean;
    consumeCalls?: (calls: ProjectedCallEvent[] | null) => Promise<void>;
    finishCalls?: () => Promise<void>;
    onCallsError?: (error: WhatsAppCallSourceError) => Promise<void>;
  },
): Promise<{
  captured: number;
  reconciled: number;
  sourceCursor: number;
  callSourceError?: WhatsAppCallSourceError['code'];
}> {
  if (!isAbsolute(storePath)) throw new FoundationError('WHATSAPP_SOURCE_PATH_INVALID');
  if (gate && !gate.scopeKey) throw new FoundationError('WHATSAPP_SOURCE_SCOPE_INVALID');
  const filename = join(storePath, 'wacli.db');
  const includeReplyText = options?.includeReplyText === true;
  const includeCalls = options?.consumeCalls !== undefined;
  const key = gate ? JSON.stringify([gate.scopeKey, filename]) : undefined;
  let reader: SourceReader | undefined;
  let database: DatabaseSync;
  let openedIdentity: string;
  try {
    openedIdentity = sourceIdentity(filename);
    reader = key ? acquireReader(key, filename) : undefined;
    database = reader?.database ?? new DatabaseSync(filename, { readOnly: true, timeout: 250 });
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('WHATSAPP_SOURCE_UNAVAILABLE');
  }
  try {
    if (
      sourceIdentity(filename) !== openedIdentity ||
      (reader && reader.identity !== openedIdentity)
    )
      throw new FoundationError('WHATSAPP_SOURCE_REPLACED');
    database.exec('PRAGMA busy_timeout=250');
    /** A later version can include commits outside this snapshot while consume awaits. */
    const version = z
      .object({ data_version: z.number().int().nonnegative().safe() })
      .parse(database.prepare('PRAGMA data_version').get()).data_version;
    if (
      reader?.completed?.version === version &&
      reader.completed.includeReplyText === includeReplyText &&
      reader.completed.includeCalls === includeCalls
    ) {
      if (sourceIdentity(filename) !== openedIdentity)
        throw new FoundationError('WHATSAPP_SOURCE_REPLACED');
      await gate?.afterRead();
      return {
        captured: 0,
        reconciled: 0,
        sourceCursor: reader.completed.sourceCursor,
        ...(reader.completed.callSourceError
          ? { callSourceError: reader.completed.callSourceError }
          : {}),
      };
    }
    const columns = z
      .array(z.object({ name: z.string() }))
      .parse(database.prepare('PRAGMA table_info(messages)').all());
    const names = new Set(columns.map((column) => column.name));
    if (requiredColumns.some((name) => !names.has(name)))
      throw new FoundationError('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
    const ledger = z
      .array(z.object({ name: z.string() }))
      .parse(database.prepare('PRAGMA table_info(message_payload_purges)').all());
    const ledgerNames = new Set(ledger.map((column) => column.name));
    if (!ledgerNames.has('chat_jid') || !ledgerNames.has('msg_id'))
      throw new FoundationError('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');

    const identityColumns = z
      .array(z.object({ name: z.string() }))
      .parse(database.prepare('PRAGMA table_info(message_identity_migrations)').all());
    const identityNames = new Set(identityColumns.map((column) => column.name));
    if (
      identityNames.size > 0 &&
      ['original_chat_jid', 'canonical_chat_jid', 'msg_id', 'ambiguous'].some(
        (name) => !identityNames.has(name),
      )
    )
      throw new FoundationError('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');

    database.exec('BEGIN');
    const sourceHighWater = z
      .object({ max_rowid: z.number().int().nonnegative().safe() })
      .parse(
        database.prepare('SELECT COALESCE(MAX(rowid),0) AS max_rowid FROM messages').get(),
      ).max_rowid;
    const removals = database.prepare(
      `SELECT chat_jid,msg_id FROM messages WHERE deleted_at IS NOT NULL
       UNION SELECT chat_jid,msg_id FROM message_payload_purges`,
    );
    const aliases = identityNames.size
      ? database.prepare(
          `SELECT i.original_chat_jid AS chat_jid,i.msg_id FROM message_identity_migrations i
           JOIN json_each(?) r ON i.canonical_chat_jid=json_extract(r.value,'$.chatId')
             AND i.msg_id=json_extract(r.value,'$.messageId')
           WHERE i.ambiguous=0
             AND NOT EXISTS (SELECT 1 FROM message_identity_migrations other
               WHERE other.original_chat_jid=i.original_chat_jid AND other.msg_id=i.msg_id
                 AND other.canonical_chat_jid<>i.canonical_chat_jid)
             AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.chat_jid=i.original_chat_jid
               AND m.msg_id=i.msg_id)
             AND NOT EXISTS (SELECT 1 FROM message_payload_purges p
               WHERE p.chat_jid=i.original_chat_jid AND p.msg_id=i.msg_id)`,
        )
      : undefined;
    let removalBatch: WhatsAppSourceBatch['removals'] = [];
    const consumeRemovals = async (batch: WhatsAppSourceBatch['removals']) => {
      const aliasBatch: NonNullable<WhatsAppSourceBatch['aliasRemovals']> = [];
      if (aliases) {
        for (const rawAlias of aliases.iterate(JSON.stringify(batch))) {
          const alias = removalRow.safeParse(rawAlias);
          if (!alias.success) throw new FoundationError('WHATSAPP_SOURCE_ROW_INVALID');
          aliasBatch.push({ chatId: alias.data.chat_jid, messageId: alias.data.msg_id });
        }
      }
      await consume({
        messages: [],
        removals: batch,
        ...(aliasBatch.length ? { aliasRemovals: aliasBatch } : {}),
        sourceCursor: 0,
      });
    };
    let reconciled = 0;
    for (const raw of removals.iterate()) {
      const row = removalRow.safeParse(raw);
      if (!row.success) throw new FoundationError('WHATSAPP_SOURCE_ROW_INVALID');
      removalBatch.push({ chatId: row.data.chat_jid, messageId: row.data.msg_id });
      if (removalBatch.length === 250) {
        await consumeRemovals(removalBatch);
        reconciled += removalBatch.length;
        removalBatch = [];
      }
    }
    if (removalBatch.length > 0) {
      await consumeRemovals(removalBatch);
      reconciled += removalBatch.length;
    }
    const optionalColumns = [
      'sender_name',
      'quoted_msg_id',
      'quoted_sender_jid',
      'is_forwarded',
    ].filter((name) => names.has(name));
    const statement = database.prepare(
      `SELECT rowid,chat_jid,msg_id,chat_name,sender_jid,ts,from_me,text,display_text,
              media_type,media_caption,filename,mime_type${optionalColumns.length > 0 ? ',' + optionalColumns.join(',') : ''}
       FROM messages WHERE rowid>? AND deleted_at IS NULL ORDER BY rowid LIMIT 250`,
    );
    let scanCursor = 0;
    let captured = 0;
    for (;;) {
      const rows = statement.all(scanCursor);
      if (rows.length === 0) break;
      const messages: WhatsAppMessage[] = [];
      for (const raw of rows) {
        const row = sourceRow.safeParse(raw);
        if (!row.success) throw new FoundationError('WHATSAPP_SOURCE_ROW_INVALID');
        messages.push(toMessage(row.data, includeReplyText));
        scanCursor = row.data.rowid;
      }
      await consume({ messages, removals: [], sourceCursor: scanCursor });
      captured += messages.length;
    }
    if (scanCursor < sourceHighWater)
      await consume({ messages: [], removals: [], sourceCursor: sourceHighWater });
    let callSourceError: WhatsAppCallSourceError['code'] | undefined;
    if (options?.consumeCalls)
      try {
        const calls = iterateCallEvents(database);
        if (calls === null) {
          if (options.onCallsError)
            throw new WhatsAppCallSourceError('WHATSAPP_CALL_SOURCE_UNAVAILABLE');
          await options.consumeCalls(null);
        } else {
          let batch: ProjectedCallEvent[] = [];
          let hasCalls = false;
          for (const call of calls) {
            hasCalls = true;
            batch.push(call);
            if (batch.length === 250) {
              await options.consumeCalls(batch);
              batch = [];
            }
          }
          if (batch.length || !hasCalls) await options.consumeCalls(batch);
        }
      } catch (error) {
        if (!(error instanceof WhatsAppCallSourceError) || !options.onCallsError) throw error;
        await options.onCallsError(error);
        callSourceError = error.code;
      }
    database.exec('COMMIT');
    if (sourceIdentity(filename) !== openedIdentity)
      throw new FoundationError('WHATSAPP_SOURCE_REPLACED');
    await options?.finishCalls?.();
    await gate?.afterRead();
    if (reader)
      reader.completed = {
        version,
        sourceCursor: sourceHighWater,
        includeReplyText,
        includeCalls,
        ...(callSourceError ? { callSourceError } : {}),
      };
    return {
      captured,
      reconciled,
      sourceCursor: sourceHighWater,
      ...(callSourceError ? { callSourceError } : {}),
    };
  } catch (error) {
    if (reader) reader.dispose = true;
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('WHATSAPP_SOURCE_READ_FAILED');
  } finally {
    if (reader && key) {
      reader.busy = false;
      reader.lastUsed = Date.now();
      if (reader.dispose) closeReader(key, reader);
    } else database.close();
  }
}
