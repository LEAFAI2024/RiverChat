import { z } from 'zod';
import { constants } from 'node:fs';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join, relative, isAbsolute, sep } from 'node:path';
import { mkdir, open, lstat, realpath, rmdir } from 'node:fs/promises';
import type { WhatsAppUploadResult } from 'librechat-data-provider';
import type { Readable } from 'node:stream';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppUploadEvidence, WhatsAppUploadTypeDetector } from './uploadSecurity';
import type { WhatsAppResolvedUpload, WhatsAppSendAuthorize } from './contracts';
import type { WhatsAppOperationAccess } from './operation';
import type { WhatsAppBinding } from './types';
import {
  inspectWhatsAppUpload,
  removeWhatsAppUpload,
  whatsappUploadRoot,
  whatsappUploadDirectory,
  whatsappUploadFilename,
  validateWhatsAppUploadFilename,
  WHATSAPP_DWG_MIME,
  WHATSAPP_UPLOAD_MAX_BYTES,
} from './uploadSecurity';
import { whatsappRecipientInputSchema } from './recipient';
import { FoundationError } from '../foundation/types';
import { operationSource } from './operation';
import { WhatsAppStore } from './store';

export type { WhatsAppResolvedUpload } from './contracts';

export const WHATSAPP_VOICE_MIME = 'audio/ogg; codecs=opus';

export async function bootstrapLegacyUploadFence(client: PoolClient): Promise<void> {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext('leaf_whatsapp.manual_sends.bootstrap'))",
  );
  const ledger = await client.query<{ available: boolean }>(
    "SELECT to_regclass('leaf_whatsapp.manual_sends') IS NOT NULL AS available",
  );
  if (!ledger.rows[0]?.available) return;
  await client.query(
    'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN IF NOT EXISTS content_hash text',
  );
  await client.query(
    'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN IF NOT EXISTS legacy_upload_id uuid',
  );
  await client.query(
    'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN IF NOT EXISTS legacy_upload_sha256 text',
  );
}

async function ensureLegacyUploadFence(client: PoolClient): Promise<void> {
  const columns = await client.query<{ available: boolean; count: number }>(
    `SELECT to_regclass('leaf_whatsapp.manual_sends') IS NOT NULL AS available,
       count(*)::int AS count FROM pg_attribute
       WHERE attrelid=to_regclass('leaf_whatsapp.manual_sends') AND NOT attisdropped
         AND attname IN ('content_hash','legacy_upload_id','legacy_upload_sha256')`,
  );
  if (!columns.rows[0]?.available || columns.rows[0].count !== 3)
    await bootstrapLegacyUploadFence(client);
}

/** Preserve the byte detector's codec MIME while the shared inspector validates its Ogg base type. */
export async function inspectWhatsAppSendUpload(
  root: string,
  id: string,
  detectFileType: WhatsAppUploadTypeDetector,
): Promise<WhatsAppUploadEvidence> {
  if (typeof detectFileType !== 'function')
    throw new FoundationError('WHATSAPP_UPLOAD_CONFIG_INVALID');
  let opus = false;
  const evidence = await inspectWhatsAppUpload(root, id, async (path) => {
    const detected = await detectFileType(path);
    opus = detected?.mime === WHATSAPP_VOICE_MIME;
    return opus ? { mime: 'audio/ogg' } : detected;
  });
  if (!opus) return evidence;
  return { ...evidence, mimeType: WHATSAPP_VOICE_MIME };
}

const oggCrcTable = Array.from({ length: 256 }, (_, index) => {
  let value = index << 24;
  for (let bit = 0; bit < 8; bit++) value = (value << 1) ^ (value < 0 ? 0x04c11db7 : 0);
  return value >>> 0;
});

/** RFC 6716 §3.2 framing, including DTX frames; validates framing, not decoded acoustic content. */
function validateOpusPacket(packet: Buffer): void {
  const invalid = () => new FoundationError('WHATSAPP_VOICE_BYTES_INVALID');
  if (packet.length === 0) throw invalid();
  const code = packet[0] & 3;
  let offset = 1;
  let end = packet.length;
  const readLength = (): number => {
    if (offset >= end) throw invalid();
    const first = packet[offset++];
    if (first < 252) return first;
    if (offset >= end) throw invalid();
    return first + 4 * packet[offset++];
  };
  const validateLength = (length: number): void => {
    if (length < 0 || length > 1275) throw invalid();
  };
  if (code === 0) {
    validateLength(end - offset);
    return;
  }
  if (code === 1) {
    if ((end - offset) % 2 !== 0) throw invalid();
    validateLength((end - offset) / 2);
    return;
  }
  if (code === 2) {
    const firstLength = readLength();
    validateLength(firstLength);
    validateLength(end - offset - firstLength);
    return;
  }
  if (offset >= end) throw invalid();
  const control = packet[offset++];
  const count = control & 63;
  const config = packet[0] >>> 3;
  let frameTicks = 4 << (config & 3);
  if (config >= 16) frameTicks = 1 << (config & 3);
  else if (config >= 12) frameTicks = 4 << (config & 1);
  else if ((config & 3) === 3) frameTicks = 24;
  // Exact integer units of 2.5 ms: a packet may contain at most 48 ticks (120 ms).
  if (count === 0 || count * frameTicks > 48) throw invalid();
  if (control & 64) {
    let continued: boolean;
    do {
      if (offset >= end) throw invalid();
      const padding = packet[offset++];
      continued = padding === 255;
      end -= continued ? 254 : padding;
      if (end < offset) throw invalid();
    } while (continued);
  }
  if (!(control & 128)) {
    if ((end - offset) % count !== 0) throw invalid();
    validateLength((end - offset) / count);
    return;
  }
  let frameBytes = 0;
  for (let frame = 0; frame < count - 1; frame++) {
    const length = readLength();
    validateLength(length);
    frameBytes += length;
    if (frameBytes > end - offset) throw invalid();
  }
  validateLength(end - offset - frameBytes);
}

/** Require a complete, single-stream Ogg/Opus container, not a MIME label or renamed WebM. */
export function validateWhatsAppVoiceBytes(bytes: Buffer): void {
  const invalid = () => new FoundationError('WHATSAPP_VOICE_BYTES_INVALID');
  let offset = 0;
  let serial: number | undefined;
  let sequence = 0;
  let packetCount = 0;
  let pending: Buffer[] = [];
  let ended = false;
  while (offset < bytes.length) {
    if (
      ended ||
      offset + 27 > bytes.length ||
      bytes.toString('ascii', offset, offset + 4) !== 'OggS' ||
      bytes[offset + 4] !== 0
    )
      throw invalid();
    const flags = bytes[offset + 5];
    const segmentCount = bytes[offset + 26];
    const body = offset + 27 + segmentCount;
    if (
      body > bytes.length ||
      segmentCount === 0 ||
      (flags & ~7) !== 0 ||
      Boolean(flags & 1) !== pending.length > 0 ||
      Boolean(flags & 2) !== (sequence === 0)
    )
      throw invalid();
    const pageSerial = bytes.readUInt32LE(offset + 14);
    if (serial === undefined) serial = pageSerial;
    if (pageSerial !== serial || bytes.readUInt32LE(offset + 18) !== sequence++) throw invalid();
    let bodyLength = 0;
    for (let index = offset + 27; index < body; index++) bodyLength += bytes[index];
    const end = body + bodyLength;
    if (end > bytes.length) throw invalid();
    let crc = 0;
    for (let index = offset; index < end; index++) {
      const octet = index >= offset + 22 && index < offset + 26 ? 0 : bytes[index];
      crc = ((crc << 8) ^ oggCrcTable[((crc >>> 24) ^ octet) & 255]) >>> 0;
    }
    if (crc !== bytes.readUInt32LE(offset + 22)) throw invalid();
    let start = body;
    for (let index = offset + 27; index < body; index++) {
      const length = bytes[index];
      pending.push(bytes.subarray(start, start + length));
      start += length;
      if (length === 255) continue;
      const packet = Buffer.concat(pending);
      pending = [];
      if (packetCount === 0) {
        if (
          packet.length !== 19 ||
          packet.toString('ascii', 0, 8) !== 'OpusHead' ||
          packet[8] !== 1 ||
          ![1, 2].includes(packet[9]) ||
          packet[18] !== 0
        )
          throw invalid();
      } else if (packetCount === 1) {
        if (packet.length < 16 || packet.toString('ascii', 0, 8) !== 'OpusTags') throw invalid();
        let tagOffset = 12 + packet.readUInt32LE(8);
        if (tagOffset + 4 > packet.length) throw invalid();
        const count = packet.readUInt32LE(tagOffset);
        tagOffset += 4;
        for (let tag = 0; tag < count; tag++) {
          if (tagOffset + 4 > packet.length) throw invalid();
          tagOffset += 4 + packet.readUInt32LE(tagOffset);
          if (tagOffset > packet.length) throw invalid();
        }
      } else validateOpusPacket(packet);
      packetCount++;
    }
    ended = Boolean(flags & 4);
    offset = end;
  }
  if (!ended || pending.length > 0 || packetCount < 3) throw invalid();
}

export async function readWhatsAppUploadBytes(evidence: WhatsAppUploadEvidence): Promise<Buffer> {
  const info = await lstat(evidence.path);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.nlink !== 1 ||
    info.size !== evidence.byteLength ||
    info.size <= 0 ||
    info.size > WHATSAPP_UPLOAD_MAX_BYTES
  )
    throw new FoundationError('WHATSAPP_UPLOAD_CHANGED');
  const handle = await open(evidence.path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const bytes = Buffer.alloc(info.size);
  try {
    const opened = await handle.stat();
    if (opened.dev !== info.dev || opened.ino !== info.ino)
      throw new FoundationError('WHATSAPP_UPLOAD_CHANGED');
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) throw new FoundationError('WHATSAPP_UPLOAD_CHANGED');
      offset += bytesRead;
    }
    const after = await handle.stat();
    const current = await lstat(evidence.path);
    if (
      after.size !== info.size ||
      after.mtimeMs !== info.mtimeMs ||
      after.ctimeMs !== info.ctimeMs ||
      current.isSymbolicLink() ||
      current.nlink !== 1 ||
      current.dev !== info.dev ||
      current.ino !== info.ino
    )
      throw new FoundationError('WHATSAPP_UPLOAD_CHANGED');
  } finally {
    await handle.close();
  }
  if (
    bytes.length !== evidence.byteLength ||
    createHash('sha256').update(bytes).digest('hex') !== evidence.sha256
  )
    throw new FoundationError('WHATSAPP_UPLOAD_CHANGED');
  return bytes;
}

export function whatsappVoiceNeedsConversion(evidence: WhatsAppUploadEvidence): boolean {
  return ['audio/webm', 'video/webm', 'audio/mp4', 'video/mp4'].includes(evidence.mimeType);
}

export async function verifyWhatsAppVoiceUpload(evidence: WhatsAppUploadEvidence): Promise<void> {
  if (
    evidence.mediaType !== 'audio' ||
    !['audio/ogg', 'audio/opus', WHATSAPP_VOICE_MIME].includes(evidence.mimeType)
  )
    throw new FoundationError('WHATSAPP_VOICE_TYPE_UNSUPPORTED');
  validateWhatsAppVoiceBytes(await readWhatsAppUploadBytes(evidence));
}

interface UploadRow {
  upload_id: string;
  chat_id: string | null;
  filename: string | null;
  mime_type: string | null;
  byte_length: number | null;
  sha256: string | null;
  expires_at: Date;
  state: 'receiving' | 'ready' | 'bound' | 'deleting';
  client_request_id: string | null;
}

const values = (binding: WhatsAppBinding) => [
  binding.tenantId,
  binding.riverUserId,
  binding.accountId,
];
const owned = `tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND upload_id=$4
  AND source_account_ref=$5 AND staging_root=$6`;

function isMissingPath(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

async function removeWhatsAppUploadIfPresent(root: string, id: string): Promise<void> {
  await whatsappUploadRoot(root);
  let directory: string;
  try {
    directory = await whatsappUploadDirectory(root, id);
  } catch (error) {
    if (isMissingPath(error)) return;
    throw error;
  }

  try {
    await removeWhatsAppUpload(root, id);
  } catch (error) {
    if (!isMissingPath(error)) throw error;
    try {
      await lstat(directory);
    } catch (directoryError) {
      if (isMissingPath(directoryError)) return;
      throw directoryError;
    }
    try {
      await lstat(join(directory, 'payload'));
    } catch (payloadError) {
      if (!isMissingPath(payloadError)) throw payloadError;
      await rmdir(directory);
      return;
    }
    throw error;
  }
}

export class WhatsAppUploads {
  constructor(
    private readonly pool: Pool,
    private readonly stagingRoot: string,
    private readonly detectFileType: WhatsAppUploadTypeDetector,
  ) {}

  async bootstrap(): Promise<void> {
    await whatsappUploadRoot(this.stagingRoot);
    if (typeof this.detectFileType !== 'function')
      throw new FoundationError('WHATSAPP_UPLOAD_CONFIG_INVALID');
    await new WhatsAppStore(this.pool).bootstrap();
    await this.transaction(async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('leaf_whatsapp.uploads.bootstrap'))",
      );
      await client.query(`CREATE TABLE IF NOT EXISTS leaf_whatsapp.uploads (
        tenant_id text NOT NULL, river_user_id text NOT NULL, account_id text NOT NULL,
        upload_id uuid NOT NULL, source_account_ref text NOT NULL, staging_root text NOT NULL,
        chat_id text, filename text, mime_type text, byte_length integer, sha256 text,
        expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '24 hours',
        state text NOT NULL CHECK (state IN ('receiving','ready','bound','deleting')),
        client_request_id uuid,
        PRIMARY KEY (tenant_id,river_user_id,account_id,upload_id),
        UNIQUE (staging_root,upload_id),
        CHECK (byte_length IS NULL OR byte_length BETWEEN 1 AND 104857600),
        CHECK (sha256 IS NULL OR sha256 ~ '^[a-f0-9]{64}$'),
        CHECK (state NOT IN ('ready','bound') OR (chat_id IS NOT NULL AND filename IS NOT NULL
          AND mime_type IS NOT NULL AND byte_length IS NOT NULL AND sha256 IS NOT NULL)),
        CHECK ((state='bound')=(client_request_id IS NOT NULL))
      )`);
      await bootstrapLegacyUploadFence(client);
    });
  }

  async transaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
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
        throw new FoundationError('WHATSAPP_UPLOAD_LEDGER_FAILED');
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  private async preserveLegacyFences(
    client: PoolClient,
    binding: WhatsAppBinding,
    uploadIds: string[],
  ): Promise<void> {
    if (uploadIds.length === 0) return;
    await client.query(
      `UPDATE leaf_whatsapp.manual_sends s
       SET legacy_upload_id=u.upload_id, legacy_upload_sha256=u.sha256
       FROM leaf_whatsapp.uploads u
       WHERE u.tenant_id=$1 AND u.river_user_id=$2 AND u.account_id=$3
         AND u.upload_id=ANY($4::uuid[]) AND u.state='bound'
         AND s.tenant_id=u.tenant_id AND s.river_user_id=u.river_user_id
         AND s.account_id=u.account_id AND s.source_account_ref=u.source_account_ref
         AND s.client_request_id=u.client_request_id AND s.chat_id=u.chat_id
         AND s.state='uncertain' AND s.content_hash IS NULL`,
      [...values(binding), uploadIds],
    );
  }

  async authorize(binding: WhatsAppBinding, authorize: WhatsAppSendAuthorize): Promise<void> {
    await this.transaction(async (client) => {
      await authorize(client);
      const rows = await client.query(
        `SELECT account_id FROM leaf_whatsapp.accounts
        WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND source_account_ref=$4 FOR SHARE`,
        [...values(binding), binding.storePath],
      );
      if (rows.rowCount !== 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    });
  }

  async begin(
    binding: WhatsAppBinding,
    authorize: WhatsAppSendAuthorize,
    access?: WhatsAppOperationAccess,
  ): Promise<string> {
    const root = await whatsappUploadRoot(this.stagingRoot);
    const source = await realpath(binding.storePath);
    const child = relative(source, root);
    const reverse = relative(root, source);
    const within = (value: string) =>
      value === '' || (!isAbsolute(value) && value !== '..' && !value.startsWith(`..${sep}`));
    if (within(child) || within(reverse)) throw new FoundationError('WHATSAPP_UPLOAD_ROOT_UNSAFE');
    await this.authorize(binding, authorize);
    const id = randomUUID();
    await this.pool.query(
      `INSERT INTO leaf_whatsapp.uploads
      (tenant_id,river_user_id,account_id,upload_id,source_account_ref,staging_root,state)
      VALUES ($1,$2,$3,$4,$5,$6,'receiving')`,
      [...values(binding), id, operationSource(binding, access), root],
    );
    await mkdir(join(root, id), { mode: 0o700 });
    const file = await open(join(await whatsappUploadDirectory(root, id), 'payload'), 'wx', 0o600);
    await file.close();
    return id;
  }

  async receive(id: string, stream: Readable): Promise<number> {
    const directory = await whatsappUploadDirectory(this.stagingRoot, id);
    const path = join(directory, 'payload');
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size !== 0)
      throw new FoundationError('WHATSAPP_UPLOAD_PATH_UNSAFE');
    const handle = await open(path, constants.O_RDWR | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat();
      if (opened.dev !== info.dev || opened.ino !== info.ino)
        throw new FoundationError('WHATSAPP_UPLOAD_PATH_UNSAFE');
      let bytes = 0;
      const sink = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          bytes += chunk.length;
          if (bytes > WHATSAPP_UPLOAD_MAX_BYTES) {
            callback(new FoundationError('WHATSAPP_UPLOAD_TOO_LARGE'));
            return;
          }
          handle.writeFile(chunk).then(
            () => callback(),
            (error: Error) => callback(error),
          );
        },
      });
      await pipeline(stream, sink);
      await whatsappUploadDirectory(this.stagingRoot, id);
      const current = await lstat(path);
      if (
        current.isSymbolicLink() ||
        current.dev !== info.dev ||
        current.ino !== info.ino ||
        current.nlink !== 1
      )
        throw new FoundationError('WHATSAPP_UPLOAD_PATH_UNSAFE');
      return (await handle.stat()).size;
    } finally {
      await handle.close();
    }
  }

  async finish(
    binding: WhatsAppBinding,
    id: string,
    chatId: string,
    filename: string,
    authorize: WhatsAppSendAuthorize,
    access?: WhatsAppOperationAccess,
  ): Promise<WhatsAppUploadResult> {
    const name = whatsappUploadFilename(filename);
    const parsedRecipient = whatsappRecipientInputSchema.safeParse(chatId);
    if (!parsedRecipient.success) throw new FoundationError('WHATSAPP_UPLOAD_INPUT_INVALID');
    chatId = parsedRecipient.data;
    const root = await whatsappUploadRoot(this.stagingRoot);
    const evidence = await inspectWhatsAppSendUpload(root, id, this.detectFileType);
    validateWhatsAppUploadFilename(name, evidence.mimeType);
    if (access && evidence.mediaType !== 'image' && evidence.mimeType !== WHATSAPP_DWG_MIME)
      throw new FoundationError('WHATSAPP_UPLOAD_TYPE_UNSUPPORTED');
    return this.transaction(async (client) => {
      await authorize(client);
      if (access) await access.assertAccount(client);
      else {
        const account = await client.query<{ source_account_ref: string }>(
          `SELECT source_account_ref FROM leaf_whatsapp.accounts
           WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 FOR SHARE`,
          values(binding),
        );
        if (account.rowCount !== 1 || account.rows[0].source_account_ref !== binding.storePath)
          throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      }
      const rows = await client.query<UploadRow>(
        `UPDATE leaf_whatsapp.uploads SET
        chat_id=$7,filename=$8,mime_type=$9,byte_length=$10,sha256=$11,state='ready'
        WHERE ${owned} AND state='receiving' AND expires_at>clock_timestamp() RETURNING *`,
        [
          ...values(binding),
          id,
          operationSource(binding, access),
          root,
          chatId,
          name,
          evidence.mimeType,
          evidence.byteLength,
          evidence.sha256,
        ],
      );
      if (rows.rowCount !== 1) throw new FoundationError('WHATSAPP_UPLOAD_NOT_FOUND');
      await authorize(client);
      return {
        uploadId: id,
        chatId,
        filename: name,
        mimeType: evidence.mimeType,
        byteLength: evidence.byteLength,
        sha256: evidence.sha256,
        expiresAt: rows.rows[0].expires_at.toISOString(),
      };
    });
  }

  async resolve(
    client: PoolClient,
    binding: WhatsAppBinding,
    id: string,
    chatId: string,
    requestId: string,
    bind: boolean,
    voice = false,
    access?: WhatsAppOperationAccess,
  ): Promise<WhatsAppResolvedUpload> {
    if (!z.string().uuid().safeParse(id).success)
      throw new FoundationError('WHATSAPP_UPLOAD_INPUT_INVALID');
    const root = await whatsappUploadRoot(this.stagingRoot);
    const rows = await client.query<UploadRow>(
      `SELECT * FROM leaf_whatsapp.uploads WHERE ${owned}
      AND chat_id=$7 AND expires_at>clock_timestamp() FOR UPDATE`,
      [...values(binding), id, operationSource(binding, access), root, chatId],
    );
    const row = rows.rows[0];
    if (
      rows.rowCount !== 1 ||
      (bind ? row.state !== 'ready' : row.state !== 'bound' || row.client_request_id !== requestId)
    )
      throw new FoundationError('WHATSAPP_UPLOAD_NOT_FOUND');
    const evidence = await inspectWhatsAppSendUpload(root, id, this.detectFileType);
    if (access && evidence.mediaType !== 'image' && evidence.mimeType !== WHATSAPP_DWG_MIME)
      throw new FoundationError('WHATSAPP_UPLOAD_TYPE_UNSUPPORTED');
    if (
      evidence.byteLength !== row.byte_length ||
      evidence.sha256 !== row.sha256 ||
      evidence.mimeType !== row.mime_type ||
      row.filename === null
    )
      throw new FoundationError('WHATSAPP_UPLOAD_CHANGED');
    validateWhatsAppUploadFilename(row.filename, evidence.mimeType);
    if (voice && !whatsappVoiceNeedsConversion(evidence)) await verifyWhatsAppVoiceUpload(evidence);
    if (bind)
      await client.query(
        `UPDATE leaf_whatsapp.uploads SET state='bound',client_request_id=$7
      WHERE ${owned}`,
        [...values(binding), id, operationSource(binding, access), root, requestId],
      );
    return {
      ...evidence,
      stagingRoot: root,
      uploadId: id,
      filename: row.filename,
      detectFileType: this.detectFileType,
      ...(voice ? { voice: true as const } : {}),
    };
  }

  async cancel(
    binding: WhatsAppBinding,
    id: string,
    authorize: WhatsAppSendAuthorize,
    receivingOnly = false,
    access?: WhatsAppOperationAccess,
  ): Promise<void> {
    if (!z.string().uuid().safeParse(id).success)
      throw new FoundationError('WHATSAPP_UPLOAD_INPUT_INVALID');
    const root = await whatsappUploadRoot(this.stagingRoot);
    await this.transaction(async (client) => {
      await authorize(client);
      const row = await client.query<UploadRow>(
        `SELECT * FROM leaf_whatsapp.uploads WHERE ${owned} FOR UPDATE`,
        [...values(binding), id, operationSource(binding, access), root],
      );
      if (row.rowCount !== 1) throw new FoundationError('WHATSAPP_UPLOAD_NOT_FOUND');
      if (row.rows[0].state === 'bound' || (receivingOnly && row.rows[0].state !== 'receiving'))
        throw new FoundationError('WHATSAPP_UPLOAD_BOUND');
      const marked = await client.query(
        `UPDATE leaf_whatsapp.uploads SET state='deleting',client_request_id=NULL,
          expires_at=clock_timestamp()
        WHERE ${owned} RETURNING upload_id`,
        [...values(binding), id, operationSource(binding, access), root],
      );
      if (marked.rowCount !== 1) throw new FoundationError('WHATSAPP_UPLOAD_NOT_FOUND');
    });
    await this.removeDeletingUpload(binding, id, root, authorize, operationSource(binding, access));
  }

  /** Keep the deleting ledger marker until its file is removed, so interrupted cleanup can retry. */
  private async removeDeletingUpload(
    binding: WhatsAppBinding,
    id: string,
    root: string,
    authorize: WhatsAppSendAuthorize,
    source: string,
  ): Promise<boolean> {
    const pending = await this.transaction(async (client) => {
      await authorize(client);
      const rows = await client.query<{ upload_id: string }>(
        `SELECT upload_id FROM leaf_whatsapp.uploads WHERE ${owned}
          AND state='deleting' AND client_request_id IS NULL FOR UPDATE`,
        [...values(binding), id, source, root],
      );
      return rows.rowCount === 1;
    });
    if (!pending) return false;

    await removeWhatsAppUploadIfPresent(root, id);

    return this.transaction(async (client) => {
      await authorize(client);
      const rows = await client.query<{ upload_id: string }>(
        `SELECT upload_id FROM leaf_whatsapp.uploads WHERE ${owned}
          AND state='deleting' AND client_request_id IS NULL FOR UPDATE`,
        [...values(binding), id, source, root],
      );
      if (rows.rowCount !== 1) return false;
      const removed = await client.query(
        `DELETE FROM leaf_whatsapp.uploads WHERE ${owned}
          AND state='deleting' AND client_request_id IS NULL RETURNING upload_id`,
        [...values(binding), id, source, root],
      );
      if (removed.rowCount !== 1) throw new FoundationError('WHATSAPP_UPLOAD_LEDGER_FAILED');
      return true;
    });
  }

  /** Caller supplies a live owner authorization; no timer or account-wide file scan. */
  async cleanupExpired(
    binding: WhatsAppBinding,
    authorize: WhatsAppSendAuthorize,
    access?: WhatsAppOperationAccess,
  ): Promise<number> {
    if (access?.gui) return this.cleanupExpiredCompany(binding, authorize, access);
    const root = await whatsappUploadRoot(this.stagingRoot);
    const pendingIds = await this.transaction(async (client) => {
      await authorize(client);
      await ensureLegacyUploadFence(client);
      const sendLedger = await client.query<{ available: boolean }>(
        "SELECT to_regclass('leaf_whatsapp.manual_sends') IS NOT NULL AS available",
      );
      const terminalBoundUploads =
        sendLedger.rows[0]?.available === true
          ? `OR (
            u.state='bound' AND u.client_request_id IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM leaf_whatsapp.manual_sends s
              WHERE s.tenant_id=u.tenant_id AND s.river_user_id=u.river_user_id
                AND s.account_id=u.account_id AND s.source_account_ref=u.source_account_ref
                AND s.client_request_id=u.client_request_id
                AND s.state IN ('sent','rejected','uncertain')
            )
          )`
          : '';
      const rows = await client.query<{ upload_id: string }>(
        `SELECT u.upload_id FROM leaf_whatsapp.uploads u
        WHERE u.tenant_id=$1 AND u.river_user_id=$2 AND u.account_id=$3
          AND u.source_account_ref=$4 AND u.staging_root=$5
          AND u.expires_at<=clock_timestamp()
          AND (
            (u.state<>'bound' AND u.client_request_id IS NULL)
            ${terminalBoundUploads}
          )
        ORDER BY u.expires_at LIMIT 100 FOR UPDATE OF u SKIP LOCKED`,
        [...values(binding), operationSource(binding, access), root],
      );
      const uploadIds = rows.rows.map(({ upload_id }) => upload_id);
      if (uploadIds.length > 0) {
        if (sendLedger.rows[0]?.available === true)
          await this.preserveLegacyFences(client, binding, uploadIds);
        const marked = await client.query(
          `UPDATE leaf_whatsapp.uploads SET state='deleting',client_request_id=NULL
           WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
             AND source_account_ref=$4 AND staging_root=$5 AND upload_id=ANY($6::uuid[])`,
          [...values(binding), operationSource(binding, access), root, uploadIds],
        );
        if (marked.rowCount !== uploadIds.length)
          throw new FoundationError('WHATSAPP_UPLOAD_LEDGER_FAILED');
      }
      return uploadIds;
    });
    let cleaned = 0;
    for (const id of pendingIds) {
      if (
        await this.removeDeletingUpload(
          binding,
          id,
          root,
          authorize,
          operationSource(binding, access),
        )
      )
        cleaned++;
    }
    return cleaned;
  }

  /** Reclaim expired company GUI receipts across prior holders and generations after reauthorization. */
  private async cleanupExpiredCompany(
    binding: WhatsAppBinding,
    authorize: WhatsAppSendAuthorize,
    access: WhatsAppOperationAccess,
  ): Promise<number> {
    operationSource(binding, access);
    const root = await whatsappUploadRoot(this.stagingRoot);
    const prefix =
      JSON.stringify([
        'company-gui-v1',
        binding.storePath,
        binding.riverUserId,
        access.lineId,
      ]).slice(0, -1) + ',';
    const reauthorize = async (client: PoolClient) => {
      await authorize(client);
      await access.assertAccount(client);
    };
    let cleaned = 0;
    for (let attempt = 0; attempt < 100; attempt++) {
      const pending = await this.transaction(async (client) => {
        await reauthorize(client);
        await ensureLegacyUploadFence(client);
        const ledger = await client.query<{ available: boolean }>(
          "SELECT to_regclass('leaf_whatsapp.manual_sends') IS NOT NULL AS available",
        );
        const terminal =
          ledger.rows[0]?.available === true
            ? `OR (u.state='bound' AND u.client_request_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM leaf_whatsapp.manual_sends s
          WHERE s.tenant_id=u.tenant_id AND s.river_user_id=u.river_user_id
            AND s.account_id=u.account_id AND s.source_account_ref=u.source_account_ref
            AND s.client_request_id=u.client_request_id AND s.state IN ('sent','rejected','uncertain')
        ))`
            : '';
        const rows = await client.query<{ upload_id: string; source_account_ref: string }>(
          `SELECT u.upload_id,u.source_account_ref FROM leaf_whatsapp.uploads u
         WHERE u.tenant_id=$1 AND u.river_user_id=$2 AND u.account_id=$3
           AND left(u.source_account_ref,char_length($4))=$4 AND u.staging_root=$5
           AND u.expires_at<=clock_timestamp()
           AND ((u.state IN ('receiving','ready','deleting') AND u.client_request_id IS NULL) ${terminal})
         ORDER BY u.expires_at LIMIT 100 FOR UPDATE OF u SKIP LOCKED`,
          [...values(binding), prefix, root],
        );
        const valid = rows.rows.filter(({ source_account_ref: source }) => {
          try {
            const parsed: unknown = JSON.parse(source);
            return (
              Array.isArray(parsed) &&
              parsed.length === 6 &&
              parsed[0] === 'company-gui-v1' &&
              parsed[1] === binding.storePath &&
              parsed[2] === binding.riverUserId &&
              parsed[3] === access.lineId &&
              Number.isSafeInteger(parsed[4]) &&
              Number(parsed[4]) > 0 &&
              typeof parsed[5] === 'string' &&
              !!parsed[5] &&
              JSON.stringify(parsed) === source
            );
          } catch {
            return false;
          }
        });
        const selected = valid[0];
        if (selected) {
          if (ledger.rows[0]?.available === true)
            await this.preserveLegacyFences(client, binding, [selected.upload_id]);
          const marked = await client.query(
            `UPDATE leaf_whatsapp.uploads SET state='deleting',client_request_id=NULL
           WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3
             AND upload_id=$4 AND source_account_ref=$5 AND staging_root=$6`,
            [...values(binding), selected.upload_id, selected.source_account_ref, root],
          );
          if (marked.rowCount !== 1) throw new FoundationError('WHATSAPP_UPLOAD_LEDGER_FAILED');
        }
        return selected;
      });
      if (!pending) break;
      if (
        await this.removeDeletingUpload(
          binding,
          pending.upload_id,
          root,
          reauthorize,
          pending.source_account_ref,
        )
      )
        cleaned++;
    }
    return cleaned;
  }
}
