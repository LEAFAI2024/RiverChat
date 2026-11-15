import { z } from 'zod';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { isUint8Array } from 'node:util/types';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { lstat, mkdir, open, readFile, realpath, unlink } from 'node:fs/promises';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppSendProviderConfig } from './sendProvider';
import type { LeafFailureDiagnostic } from '../login/http';
import type { WhatsAppBinding } from './types';
import { FoundationError } from '../foundation/types';
import { canonicalWhatsAppSource } from './bindings';

const extensions = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['audio/ogg', '.ogg'],
  ['audio/mpeg', '.mp3'],
  ['audio/mp4', '.m4a'],
  ['audio/wav', '.wav'],
  ['video/mp4', '.mp4'],
  ['video/webm', '.webm'],
  ['application/pdf', '.pdf'],
  ['application/msword', '.doc'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
  ['application/vnd.ms-excel', '.xls'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  ['application/vnd.ms-powerpoint', '.ppt'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
  ['application/x-putty-private-key', '.ppk'],
  ['text/plain', '.txt'],
  ['text/csv', '.csv'],
  ['text/markdown', '.md'],
]);
const exactKey = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => Array.from(value).every((character) => character.charCodeAt(0) >= 32));
export const whatsappMediaKeySchema = z.object({ chatId: exactKey, messageId: exactKey });
type MediaKey = z.infer<typeof whatsappMediaKeySchema>;
type Authorize = (client: PoolClient) => Promise<void>;
const sourceRow = z.object({
  media_type: z.string().min(1),
  mime_type: z.string().min(1),
  filename: z.string().nullable(),
  local_path: z.string().nullable(),
});
const sourceEvidence = z.object({
  file_sha256: z
    .custom<Uint8Array>(isUint8Array)
    .refine((value) => value.byteLength === 32)
    .transform((value) => Buffer.from(value)),
  file_length: z.number().int().positive().safe(),
});
type MediaRow = z.infer<typeof sourceRow> & z.infer<typeof sourceEvidence>;

const safeProviderSignals = [
  'SIGABRT',
  'SIGALRM',
  'SIGBUS',
  'SIGFPE',
  'SIGHUP',
  'SIGILL',
  'SIGINT',
  'SIGKILL',
  'SIGPIPE',
  'SIGQUIT',
  'SIGSEGV',
  'SIGSTOP',
  'SIGTERM',
  'SIGTRAP',
  'SIGBREAK',
] as const;
type SafeProviderSignal = (typeof safeProviderSignals)[number] | 'OTHER';

const safeProviderSystemCodes = [
  'EACCES',
  'E2BIG',
  'EBUSY',
  'EIO',
  'EISDIR',
  'EMFILE',
  'ENFILE',
  'ENOENT',
  'ENOEXEC',
  'ENOMEM',
  'ENOTDIR',
  'EPERM',
  'EPIPE',
  'ETIMEDOUT',
] as const;
type SafeProviderSystemCode = (typeof safeProviderSystemCodes)[number];

export interface WhatsAppMediaProviderDiagnostic extends LeafFailureDiagnostic {
  subsystem: 'whatsapp';
  phase: 'media_provider_execution' | 'media_provider_output';
  provider_failure_kind:
    | 'aborted'
    | 'timeout'
    | 'spawn_error'
    | 'process_exit'
    | 'process_signal'
    | 'unknown'
    | 'invalid_json'
    | 'contract_mismatch';
  provider_exit_code?: number;
  provider_signal?: SafeProviderSignal;
  provider_system_code?: SafeProviderSystemCode;
}

export class WhatsAppMediaProviderError extends FoundationError {
  constructor(public readonly diagnostic: WhatsAppMediaProviderDiagnostic) {
    super('WHATSAPP_MEDIA_PROVIDER_FAILED');
  }
}

/** Return only allowlisted child-process metadata; never retain provider text or arguments. */
export function classifyWhatsAppMediaProviderFailure(
  error: unknown,
): WhatsAppMediaProviderDiagnostic {
  const code =
    typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
  const killed =
    typeof error === 'object' && error !== null && 'killed' in error
      ? error.killed === true
      : false;
  const rawSignal =
    typeof error === 'object' && error !== null && 'signal' in error ? error.signal : undefined;
  const signal =
    typeof rawSignal === 'string'
      ? (safeProviderSignals.find((candidate) => candidate === rawSignal) ?? 'OTHER')
      : undefined;
  const base = {
    subsystem: 'whatsapp' as const,
    phase: 'media_provider_execution' as const,
  };

  if (code === 'ABORT_ERR') return { ...base, provider_failure_kind: 'aborted' };
  if (code === 'ETIMEDOUT' || (killed && rawSignal === 'SIGKILL'))
    return {
      ...base,
      provider_failure_kind: 'timeout',
      ...(code === 'ETIMEDOUT' ? { provider_system_code: 'ETIMEDOUT' as const } : {}),
      ...(signal ? { provider_signal: signal } : {}),
    };
  if (signal) return { ...base, provider_failure_kind: 'process_signal', provider_signal: signal };
  if (typeof code === 'number' && Number.isInteger(code) && code >= 0 && code <= 255)
    return { ...base, provider_failure_kind: 'process_exit', provider_exit_code: code };
  if (typeof code === 'string' && safeProviderSystemCodes.some((candidate) => candidate === code))
    return {
      ...base,
      provider_failure_kind: 'spawn_error',
      provider_system_code: code as SafeProviderSystemCode,
    };
  return { ...base, provider_failure_kind: 'unknown' };
}

function providerOutputFailure(
  provider_failure_kind: 'invalid_json' | 'contract_mismatch',
): WhatsAppMediaProviderError {
  return new WhatsAppMediaProviderError({
    subsystem: 'whatsapp',
    phase: 'media_provider_output',
    provider_failure_kind,
  });
}

function sameContent(first: MediaRow, second: MediaRow): boolean {
  return (
    first.mime_type === second.mime_type &&
    first.media_type === second.media_type &&
    first.filename === second.filename &&
    first.file_length === second.file_length &&
    first.file_sha256.equals(second.file_sha256)
  );
}

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

function isPemFilename(filename?: string | null): boolean {
  return filename?.toLowerCase().endsWith('.pem') === true;
}

function isPpkFilename(filename?: string | null): boolean {
  return filename?.toLowerCase().endsWith('.ppk') === true;
}

export function whatsappMediaMime(source: string, filename?: string | null): string {
  if (source === 'application/octet-stream' && isPemFilename(filename)) return source;
  if (source === 'application/octet-stream')
    throw new FoundationError('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
  if (source === 'application/x-putty-private-key') {
    if (isPpkFilename(filename)) return source;
    throw new FoundationError('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
  }
  if (extensions.has(source)) return source;
  if (source === source.trim() && /^audio\/ogg;[ \t]*codecs=(?:opus|"opus")$/.test(source))
    return 'audio/ogg';
  throw new FoundationError('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
}

function samePath(first: string, second: string): boolean {
  return process.platform === 'win32'
    ? first.toLowerCase() === second.toLowerCase()
    : first === second;
}

function inside(root: string, path: string): boolean {
  const child = relative(root, path);
  return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

/** Resolve only through a unique mapping recorded by this account's session. */
function mediaSourceKeys(binding: WhatsAppBinding, key: MediaKey): MediaKey[] {
  const phone = /^(\d+)@s\.whatsapp\.net$/.exec(key.chatId);
  const lid = /^(\d+)@lid$/.exec(key.chatId);
  if (!phone && !lid) return [key];
  let session: DatabaseSync;
  try {
    session = new DatabaseSync(join(binding.storePath, 'session.db'), { readOnly: true });
  } catch {
    throw new FoundationError('WHATSAPP_SOURCE_UNAVAILABLE');
  }
  try {
    const query = session.prepare('SELECT pn,lid FROM whatsmeow_lid_map WHERE pn=? OR lid=?');
    const schema = z.array(
      z.object({ pn: z.string().regex(/^\d+$/), lid: z.string().regex(/^\d+$/) }),
    );
    const rows = schema.parse(query.all(phone?.[1] ?? '', lid?.[1] ?? ''));
    if (rows.length === 0) return [key];
    if (rows.length !== 1 || (phone && rows[0].pn !== phone[1]) || (lid && rows[0].lid !== lid[1]))
      throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
    const confirmed = schema.parse(query.all(rows[0].pn, rows[0].lid));
    if (
      confirmed.length !== 1 ||
      confirmed[0].pn !== rows[0].pn ||
      confirmed[0].lid !== rows[0].lid
    )
      throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
    return [key, { ...key, chatId: phone ? `${rows[0].lid}@lid` : `${rows[0].pn}@s.whatsapp.net` }];
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('WHATSAPP_SOURCE_READ_FAILED');
  } finally {
    session.close();
  }
}

function mediaSourceKey(binding: WhatsAppBinding, keys: MediaKey[]): MediaKey {
  if (keys.length === 1) return keys[0];
  let source: DatabaseSync;
  try {
    source = new DatabaseSync(canonicalWhatsAppSource(binding), { readOnly: true });
  } catch {
    throw new FoundationError('WHATSAPP_SOURCE_UNAVAILABLE');
  }
  try {
    const rows = z
      .array(z.object({ chat_jid: z.string(), deleted_at: z.number().nullable() }))
      .parse(
        source
          .prepare('SELECT chat_jid,deleted_at FROM messages WHERE chat_jid IN (?,?) AND msg_id=?')
          .all(keys[0].chatId, keys[1].chatId, keys[0].messageId),
      );
    const purged = source
      .prepare('SELECT 1 FROM message_payload_purges WHERE chat_jid IN (?,?) AND msg_id=? LIMIT 1')
      .get(keys[0].chatId, keys[1].chatId, keys[0].messageId);
    if (purged || rows.length !== 1 || rows[0].deleted_at !== null)
      throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
    return { ...keys[0], chatId: rows[0].chat_jid };
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('WHATSAPP_SOURCE_READ_FAILED');
  } finally {
    source.close();
  }
}

/** local_path is the v0.20.0 MarkMediaDownloaded column; no guessed aliases. */
export function readWhatsAppMediaRow(
  binding: WhatsAppBinding,
  key: MediaKey,
  cutoffSecond: number | null = null,
): MediaRow {
  const path = canonicalWhatsAppSource(binding);
  let database: DatabaseSync;
  try {
    database = new DatabaseSync(path, { readOnly: true });
  } catch {
    throw new FoundationError('WHATSAPP_SOURCE_UNAVAILABLE');
  }
  try {
    const names = (table: string) =>
      new Set(
        database
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((row) => row.name),
      );
    const columns = names('messages');
    const purges = names('message_payload_purges');
    if (
      ![
        'chat_jid',
        'msg_id',
        'deleted_at',
        'media_type',
        'mime_type',
        'filename',
        'local_path',
        'file_sha256',
        'file_length',
        ...(cutoffSecond === null ? [] : ['ts']),
      ].every((name) => columns.has(name)) ||
      !['chat_jid', 'msg_id'].every((name) => purges.has(name))
    )
      throw new FoundationError('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
    const retained = columns.has('payload_purged_at') ? 'AND m.payload_purged_at IS NULL' : '';
    const timeEvidence = cutoffSecond === null ? '' : ',m.ts';
    const rows = database
      .prepare(
        `SELECT m.media_type,m.mime_type,m.filename,m.local_path,m.file_sha256,m.file_length${timeEvidence}
         FROM messages m
         WHERE m.chat_jid=? AND m.msg_id=? AND m.deleted_at IS NULL ${retained}
           AND NOT EXISTS (SELECT 1 FROM message_payload_purges p
             WHERE p.chat_jid=m.chat_jid AND p.msg_id=m.msg_id)`,
      )
      .all(key.chatId, key.messageId);
    if (rows.length !== 1) throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
    if (cutoffSecond !== null) {
      const timestamp = rows[0].ts;
      if (typeof timestamp !== 'number' || !Number.isSafeInteger(timestamp) || timestamp < cutoffSecond)
        throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
    }
    const parsed = sourceRow.safeParse(rows[0]);
    if (!parsed.success) throw new FoundationError('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
    whatsappMediaMime(parsed.data.mime_type, parsed.data.filename);
    const evidence = sourceEvidence.safeParse(rows[0]);
    if (!evidence.success) throw new FoundationError('WHATSAPP_MEDIA_SOURCE_EVIDENCE_INVALID');
    return { ...parsed.data, ...evidence.data };
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('WHATSAPP_SOURCE_READ_FAILED');
  } finally {
    database.close();
  }
}

export function whatsappMediaFilename(
  key: MediaKey,
  mime: string,
  filename?: string | null,
): string {
  const normalized = whatsappMediaMime(mime, filename);
  const extension =
    extensions.get(normalized) ??
    (normalized === 'application/octet-stream' && isPemFilename(filename) ? '.pem' : undefined);
  if (!extension) throw new FoundationError('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
  return (
    createHash('sha256')
      .update(JSON.stringify([key.chatId, key.messageId]))
      .digest('hex') + extension
  );
}

function decodeText(bytes: Buffer): string | undefined {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code <= 8 || code === 11 || code === 12 || (code >= 14 && code <= 31)) return undefined;
    }
    return text;
  } catch {
    return undefined;
  }
}

function validPem(bytes: Buffer): boolean {
  const value = decodeText(bytes);
  if (value === undefined) return false;
  const lines = value.replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n');
  const begin = /^-----BEGIN ([A-Z0-9][A-Z0-9 ]*)-----$/.exec(lines[0] ?? '');
  if (!begin || lines.length < 3 || lines[lines.length - 1] !== `-----END ${begin[1]}-----`)
    return false;
  const body = lines.slice(1, -1);
  const separator = body.indexOf('');
  let encodedLines = body;
  if (separator >= 0) {
    const headers = body.slice(0, separator);
    if (headers.length === 0 || headers.some((line) => !/^[A-Za-z0-9-]+: .+$/.test(line)))
      return false;
    encodedLines = body.slice(separator + 1);
  }
  if (
    encodedLines.length === 0 ||
    encodedLines.some((line) => !/^[A-Za-z0-9+/]+={0,2}$/.test(line))
  )
    return false;
  const encoded = encodedLines.join('');
  return encoded.length % 4 === 0 && Buffer.from(encoded, 'base64').toString('base64') === encoded;
}

function validPpk(bytes: Buffer): boolean {
  const value = decodeText(bytes);
  return (
    value !== undefined && /^PuTTY-User-Key-File-\d+: [A-Za-z0-9@._+-]+(?:\r?\n|$)/.test(value)
  );
}

function validSignature(bytes: Buffer, mime: string, filename?: string | null): boolean {
  const text = (start: number, end: number) => bytes.subarray(start, end).toString('ascii');
  switch (mime) {
    case 'image/jpeg':
      return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/png':
      return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    case 'image/webp':
      return text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP';
    case 'image/gif':
      return ['GIF87a', 'GIF89a'].includes(text(0, 6));
    case 'audio/ogg':
      return text(0, 4) === 'OggS';
    case 'audio/mpeg':
      return (
        text(0, 3) === 'ID3' ||
        (bytes.length >= 4 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
      );
    case 'audio/mp4':
    case 'video/mp4':
      return bytes.length >= 12 && text(4, 8) === 'ftyp';
    case 'audio/wav':
      return text(0, 4) === 'RIFF' && text(8, 12) === 'WAVE';
    case 'video/webm':
      return bytes.subarray(0, 4).equals(Buffer.from([26, 69, 223, 163]));
    case 'application/pdf':
      return text(0, 5) === '%PDF-';
    case 'text/plain':
    case 'text/csv':
    case 'text/markdown':
      return decodeText(bytes) !== undefined;
    case 'application/octet-stream':
      return isPemFilename(filename) && validPem(bytes);
    case 'application/x-putty-private-key':
      return isPpkFilename(filename) && validPpk(bytes);
    // Office documents remain download-only. These are container signatures, not
    // a claim that macros, embedded content or the document body are safe.
    case 'application/msword':
    case 'application/vnd.ms-excel':
    case 'application/vnd.ms-powerpoint':
      return bytes.subarray(0, 8).equals(Buffer.from([208, 207, 17, 224, 161, 177, 26, 225]));
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
    case 'application/vnd.openxmlformats-officedocument.presentationml.presentation':
      return bytes.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]));
    default:
      return false;
  }
}

async function mediaDirectory(binding: WhatsAppBinding, create: boolean): Promise<string> {
  const store = await realpath(binding.storePath);
  if (!samePath(canonicalWhatsAppSource(binding), join(store, 'wacli.db')))
    throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
  const path = join(store, 'media');
  if (create) await mkdir(path, { recursive: true, mode: 0o700 });
  try {
    if (!samePath(await realpath(path), path) || !(await lstat(path)).isDirectory())
      throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    if (hasErrorCode(error, 'ENOENT')) throw new FoundationError('WHATSAPP_MEDIA_NOT_DOWNLOADED');
    throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
  }
  return path;
}

/** Read the verified descriptor, never sendFile/reopen a provider-supplied path. */
export async function readWhatsAppMediaFile(binding: WhatsAppBinding, row: MediaRow) {
  if (row.local_path === null || row.local_path === '')
    throw new FoundationError('WHATSAPP_MEDIA_NOT_DOWNLOADED');
  const root = await mediaDirectory(binding, false);
  const path = row.local_path;
  if (
    !isAbsolute(path) ||
    path.includes('\0') ||
    path.split(/[\\/]/).includes('..') ||
    !inside(root, resolve(path))
  )
    throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
  try {
    const canonical = await realpath(path);
    if (!inside(root, canonical) || !samePath(canonical, resolve(path)))
      throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
    const before = await lstat(path);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1)
      throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
    const file = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = await file.stat();
      if (
        !opened.isFile() ||
        opened.ino !== before.ino ||
        opened.dev !== before.dev ||
        opened.nlink !== 1
      )
        throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
      if (opened.size <= 0 || opened.size > 64 * 1024 * 1024 || opened.size !== row.file_length)
        throw new FoundationError('WHATSAPP_MEDIA_FILE_INVALID');
      const bytes = await file.readFile();
      const after = await file.stat();
      const pathAfter = await lstat(path);
      if (
        !samePath(await realpath(root), root) ||
        !samePath(await realpath(path), canonical) ||
        pathAfter.ino !== opened.ino ||
        pathAfter.dev !== opened.dev ||
        !pathAfter.isFile() ||
        pathAfter.nlink !== 1
      )
        throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
      if (
        bytes.length !== opened.size ||
        after.size !== opened.size ||
        after.mtimeMs !== opened.mtimeMs
      )
        throw new FoundationError('WHATSAPP_MEDIA_FILE_INVALID');
      const mime = whatsappMediaMime(row.mime_type, row.filename);
      if (!validSignature(bytes, mime, row.filename))
        throw new FoundationError('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
      if (!createHash('sha256').update(bytes).digest().equals(row.file_sha256))
        throw new FoundationError('WHATSAPP_MEDIA_FILE_INVALID');
      return { bytes, mime };
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    if (hasErrorCode(error, 'ENOENT')) throw new FoundationError('WHATSAPP_MEDIA_NOT_DOWNLOADED');
    throw new FoundationError('WHATSAPP_MEDIA_FILE_INVALID');
  }
}

async function cleanupFailedMediaOutput(
  binding: WhatsAppBinding,
  key: MediaKey,
  expected: MediaRow,
  output: string,
): Promise<void> {
  let root: string;
  try {
    root = await mediaDirectory(binding, false);
  } catch (error) {
    if (
      error instanceof FoundationError &&
      ['WHATSAPP_MEDIA_NOT_DOWNLOADED', 'WHATSAPP_SOURCE_UNAVAILABLE'].includes(error.code)
    )
      return;
    throw error;
  }
  if (
    !samePath(output, join(root, whatsappMediaFilename(key, expected.mime_type, expected.filename)))
  )
    throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');

  let before: Awaited<ReturnType<typeof lstat>>;
  try {
    before = await lstat(output);
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return;
    throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
  }
  let canonical: string;
  try {
    canonical = await realpath(output);
  } catch {
    throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
  }
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.nlink !== 1 ||
    !samePath(canonical, output)
  )
    throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');

  let currentRow: MediaRow | undefined;
  try {
    currentRow = readWhatsAppMediaRow(binding, key);
  } catch (error) {
    if (!(error instanceof FoundationError)) throw error;
    if (
      [
        'WHATSAPP_SOURCE_READ_FAILED',
        'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
        'WHATSAPP_SOURCE_UNAVAILABLE',
      ].includes(error.code)
    )
      return;
    if (error.code === 'WHATSAPP_MESSAGE_NOT_FOUND') currentRow = undefined;
    else throw error;
  }

  if (currentRow?.local_path === output && sameContent(currentRow, expected)) {
    try {
      await readWhatsAppMediaFile(binding, currentRow);
      return;
    } catch (error) {
      if (
        !(error instanceof FoundationError) ||
        ![
          'WHATSAPP_MEDIA_NOT_DOWNLOADED',
          'WHATSAPP_MEDIA_FILE_INVALID',
          'WHATSAPP_MEDIA_TYPE_UNSUPPORTED',
        ].includes(error.code)
      )
        throw error;
    }
  }

  let current: Awaited<ReturnType<typeof lstat>>;
  try {
    current = await lstat(output);
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return;
    throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
  }
  let canonicalCurrent: string;
  try {
    canonicalCurrent = await realpath(output);
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) return;
    throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
  }
  if (
    !current.isFile() ||
    current.isSymbolicLink() ||
    current.nlink !== 1 ||
    current.dev !== before.dev ||
    current.ino !== before.ino ||
    !samePath(canonicalCurrent, output)
  )
    throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
  try {
    await unlink(output);
  } catch (error) {
    if (!hasErrorCode(error, 'ENOENT')) throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
  }
}

function run(
  executable: string,
  args: string[],
  timeout: number,
  signal?: AbortSignal,
): Promise<string> {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP'])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  return new Promise((accept, reject) => {
    execFile(
      executable,
      args,
      {
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        timeout,
        killSignal: 'SIGKILL',
        maxBuffer: 1024 * 1024,
        env,
        ...(signal ? { signal } : {}),
      },
      (error, stdout) => {
        if (signal?.aborted) reject(error ?? signal.reason);
        else if (error)
          reject(new WhatsAppMediaProviderError(classifyWhatsAppMediaProviderFailure(error)));
        else accept(stdout);
      },
    );
  });
}

export class WhatsAppMedia {
  constructor(
    private readonly pool: Pool,
    private readonly config: WhatsAppSendProviderConfig,
  ) {}

  private async row(
    client: PoolClient,
    binding: WhatsAppBinding,
    key: MediaKey,
    allowAlias: boolean,
  ): Promise<MediaRow & { sourceKey: MediaKey; sourceAliases: string }> {
    const captured = await client.query<{
      source_account_ref: string;
      canonical_source_ref: string | null;
      message_captured: boolean;
      message_removed: boolean | null;
      cutoff_second: string | null;
      message_after_cutoff: boolean | null;
    }>(
      `SELECT a.source_account_ref,a.canonical_source_ref,
         ceil(extract(epoch FROM a.capture_not_before))::text AS cutoff_second,
         m.source_timestamp >= a.capture_not_before AS message_after_cutoff,
         m.message_id IS NOT NULL AS message_captured,m.removed AS message_removed
       FROM leaf_whatsapp.accounts a
       LEFT JOIN leaf_whatsapp.messages m
         ON m.tenant_id=a.tenant_id AND m.river_user_id=a.river_user_id
           AND m.account_id=a.account_id AND m.chat_id=$4 AND m.message_id=$5
       WHERE a.tenant_id=$1 AND a.river_user_id=$2 AND a.account_id=$3`,
      [binding.tenantId, binding.riverUserId, binding.accountId, key.chatId, key.messageId],
    );
    const account = captured.rows[0];
    if (
      captured.rows.length !== 1 ||
      account?.source_account_ref !== binding.storePath ||
      account?.canonical_source_ref !== canonicalWhatsAppSource(binding) ||
      (account?.message_captured === true &&
        (account.message_removed !== false ||
          (account.cutoff_second !== null && account.message_after_cutoff !== true)))
    )
      throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
    const cutoffSecond = account.cutoff_second === null ? null : Number(account.cutoff_second);
    if (cutoffSecond !== null && (!Number.isSafeInteger(cutoffSecond) || cutoffSecond <= 0))
      throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
    const keys = mediaSourceKeys(binding, key);
    if (keys.length > 1) {
      const alias = await client.query<{ removed: boolean; after_cutoff: boolean | null }>(
        `SELECT m.removed,m.source_timestamp >= a.capture_not_before AS after_cutoff
         FROM leaf_whatsapp.messages m JOIN leaf_whatsapp.accounts a
         USING (tenant_id,river_user_id,account_id)
         WHERE m.tenant_id=$1 AND m.river_user_id=$2 AND m.account_id=$3
           AND m.chat_id=$4 AND m.message_id=$5`,
        [binding.tenantId, binding.riverUserId, binding.accountId, keys[1].chatId, key.messageId],
      );
      if (alias.rows.some((item) => item.removed || (cutoffSecond !== null && item.after_cutoff !== true)))
        throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
    }
    const sourceKey = mediaSourceKey(binding, keys);
    if (!allowAlias && sourceKey.chatId !== key.chatId)
      throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
    return {
      ...readWhatsAppMediaRow(binding, sourceKey, cutoffSecond),
      sourceKey,
      sourceAliases: JSON.stringify(keys.map((item) => item.chatId)),
    };
  }

  async retrieve(
    binding: WhatsAppBinding,
    key: MediaKey,
    authorize: Authorize,
    download: boolean,
    signal?: AbortSignal,
    allowAlias = true,
  ) {
    signal?.throwIfAborted();
    if (!whatsappMediaKeySchema.safeParse(key).success)
      throw new FoundationError('WHATSAPP_MEDIA_INPUT_INVALID');
    const client = await this.pool.connect();
    const locks: string[] = [];
    try {
      await authorize(client);
      signal?.throwIfAborted();
      let row = await this.row(client, binding, key, allowAlias);
      const sourceKey = row.sourceKey;
      const sourceAliases = row.sourceAliases;
      signal?.throwIfAborted();
      if (download) {
        const paths = new Set([binding.storePath, await realpath(binding.storePath)]);
        for (const path of paths) {
          const lockKey = JSON.stringify([
            'leaf_whatsapp.receiver',
            process.platform === 'win32' ? path.toLowerCase() : path,
          ]);
          const lock = await client.query<{ locked: boolean }>(
            'SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked',
            [lockKey],
          );
          if (lock.rows[0]?.locked !== true)
            throw new FoundationError('WHATSAPP_MEDIA_RECEIVER_RUNNING');
          locks.push(lockKey);
        }
        const executable = await realpath(this.config.executablePath);
        if (
          !isAbsolute(this.config.executablePath) ||
          !/^[a-fA-F0-9]{64}$/.test(this.config.executableSha256) ||
          !(await lstat(executable)).isFile() ||
          createHash('sha256')
            .update(await readFile(executable))
            .digest('hex') !== this.config.executableSha256.toLowerCase()
        )
          throw new FoundationError('WHATSAPP_MEDIA_PIN_INVALID');
        if (
          !/^wacli (?:version )?v?0\.20\.0(?:\s|$)/.test(
            (await run(executable, ['--version'], 5000, signal)).trim(),
          )
        )
          throw new FoundationError('WHATSAPP_MEDIA_PIN_INVALID');
        const root = await mediaDirectory(binding, true);
        const output = join(root, whatsappMediaFilename(sourceKey, row.mime_type, row.filename));
        try {
          const existing = await lstat(output);
          if (
            !existing.isFile() ||
            existing.isSymbolicLink() ||
            existing.nlink !== 1 ||
            !samePath(await realpath(output), output)
          )
            throw new FoundationError('WHATSAPP_MEDIA_PATH_INVALID');
        } catch (error) {
          if (!hasErrorCode(error, 'ENOENT')) throw error;
        }
        await authorize(client);
        signal?.throwIfAborted();
        row = await this.row(client, binding, key, allowAlias);
        if (row.sourceKey.chatId !== sourceKey.chatId || row.sourceAliases !== sourceAliases)
          throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
        if (output !== join(root, whatsappMediaFilename(sourceKey, row.mime_type, row.filename)))
          throw new FoundationError('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
        const expected = row;
        let stdout: string;
        try {
          stdout = await run(
            executable,
            [
              '--store',
              await realpath(binding.storePath),
              '--json',
              '--timeout',
              '30s',
              'media',
              'download',
              '--chat',
              sourceKey.chatId,
              '--id',
              key.messageId,
              '--output',
              output,
            ],
            40000,
            signal,
          );
        } catch (error) {
          await cleanupFailedMediaOutput(binding, sourceKey, expected, output);
          throw error;
        } finally {
          await authorize(client);
        }
        let parsed: object;
        try {
          parsed = JSON.parse(stdout);
        } catch {
          throw providerOutputFailure('invalid_json');
        }
        const result = z
          .object({
            success: z.literal(true),
            error: z.null(),
            data: z.object({
              chat: z.literal(sourceKey.chatId),
              id: z.literal(key.messageId),
              path: z.literal(output),
              bytes: z.number().int().positive().safe(),
              media_type: z.literal(row.media_type),
              mime_type: z.literal(row.mime_type),
              downloaded: z.literal(true),
              downloaded_at: z.string().datetime({ offset: true }),
            }),
          })
          .safeParse(parsed);
        if (!result.success) throw providerOutputFailure('contract_mismatch');
        row = await this.row(client, binding, key, allowAlias);
        if (row.sourceKey.chatId !== sourceKey.chatId || row.sourceAliases !== sourceAliases)
          throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
        if (row.local_path !== output || row.mime_type !== result.data.data.mime_type)
          throw new FoundationError('WHATSAPP_MEDIA_PROVIDER_FAILED');
        if (!sameContent(row, expected)) throw new FoundationError('WHATSAPP_MEDIA_FILE_INVALID');
        const media = await readWhatsAppMediaFile(binding, row);
        if (media.bytes.length !== result.data.data.bytes)
          throw new FoundationError('WHATSAPP_MEDIA_FILE_INVALID');
        await authorize(client);
        const current = await this.row(client, binding, key, allowAlias);
        if (
          current.sourceKey.chatId !== sourceKey.chatId ||
          current.sourceAliases !== sourceAliases ||
          current.local_path !== output ||
          !sameContent(current, expected)
        )
          throw new FoundationError('WHATSAPP_MEDIA_FILE_INVALID');
        await authorize(client);
        return media;
      }
      const media = await readWhatsAppMediaFile(binding, row);
      await authorize(client);
      const current = await this.row(client, binding, key, allowAlias);
      if (
        current.sourceKey.chatId !== sourceKey.chatId ||
        current.sourceAliases !== sourceAliases ||
        current.local_path !== row.local_path ||
        !sameContent(current, row)
      )
        throw new FoundationError('WHATSAPP_MEDIA_FILE_INVALID');
      await authorize(client);
      return media;
    } catch (error) {
      await authorize(client);
      throw error;
    } finally {
      await this.release(client, locks);
    }
  }

  private async release(client: PoolClient, locks: string[]): Promise<void> {
    let discard = false;
    try {
      for (const lock of locks) {
        const released = await client.query<{ unlocked: boolean }>(
          'SELECT pg_advisory_unlock(hashtextextended($1,0)) AS unlocked',
          [lock],
        );
        if (released.rows[0]?.unlocked !== true)
          throw new FoundationError('WHATSAPP_MEDIA_UNLOCK_FAILED');
      }
    } catch {
      discard = true;
      throw new FoundationError('WHATSAPP_MEDIA_UNLOCK_FAILED');
    } finally {
      client.release(discard);
    }
  }
}
