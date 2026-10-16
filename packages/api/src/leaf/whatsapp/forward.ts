import { z } from 'zod';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isUint8Array } from 'node:util/types';
import type { PoolClient } from 'pg';
import type { WhatsAppForwardSource, WhatsAppForwardPreview } from 'librechat-data-provider';
import type { WhatsAppMessage } from 'librechat-data-provider';
import type { WhatsAppBinding } from './types';
import { canonicalWhatsAppSource } from './bindings';
import { FoundationError } from '../foundation/types';
import { validateWhatsAppMessage } from './store';

const nullableText = z.string().nullable();
const bytes = z.custom<Uint8Array>(isUint8Array).nullable();
const sourceSchema = z.object({
  sender_jid: nullableText,
  from_me: z.union([z.literal(0), z.literal(1)]),
  text: nullableText,
  display_text: nullableText,
  media_type: nullableText,
  media_caption: nullableText,
  filename: nullableText,
  mime_type: nullableText,
  direct_path: nullableText,
  media_key: bytes,
  file_sha256: bytes,
  file_enc_sha256: bytes,
  file_length: z.number().int().nonnegative().safe().nullable(),
  reaction_to_id: nullableText,
  forwarding_score: z.number().int().nonnegative().max(4294967294),
});

export interface WhatsAppForwardEvidence {
  chatId: string;
  messageId: string;
  fingerprint: string;
}

/** Validate the exact retained row the v0.20.0 forward command will reconstruct. */
export function readWhatsAppForwardSource(
  binding: WhatsAppBinding,
  source: Pick<WhatsAppForwardSource, 'chatId' | 'messageId'>,
  captured: WhatsAppMessage,
): WhatsAppForwardEvidence {
  const message = validateWhatsAppMessage(captured);
  const path = canonicalWhatsAppSource(binding);
  let database: DatabaseSync;
  try {
    database = new DatabaseSync(path, { readOnly: true });
  } catch {
    throw new FoundationError('WHATSAPP_SOURCE_UNAVAILABLE');
  }
  try {
    database.exec('PRAGMA busy_timeout=250; BEGIN');
    const columns = new Set(
      database
        .prepare('PRAGMA table_info(messages)')
        .all()
        .map((row) => row.name),
    );
    const fields = Object.keys(sourceSchema.shape);
    const purgeColumns = new Set(
      database
        .prepare('PRAGMA table_info(message_payload_purges)')
        .all()
        .map((row) => row.name),
    );
    if (
      ![
        ...fields,
        'chat_jid',
        'msg_id',
        'deleted_at',
        'payload_purged_at',
        'revoked',
        'deleted_for_me',
      ].every((field) => columns.has(field)) ||
      !['chat_jid', 'msg_id'].every((field) => purgeColumns.has(field))
    )
      throw new FoundationError('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
    const parsed = z
      .array(sourceSchema)
      .length(1)
      .safeParse(
        database
          .prepare(
            `SELECT ${fields.join(',')} FROM messages m WHERE chat_jid=? AND msg_id=?
       AND deleted_at IS NULL AND payload_purged_at IS NULL AND revoked=0 AND deleted_for_me=0
       AND NOT EXISTS (SELECT 1 FROM message_payload_purges p WHERE p.chat_jid=m.chat_jid AND p.msg_id=m.msg_id)`,
          )
          .all(source.chatId, source.messageId),
      );
    if (!parsed.success) throw new FoundationError('WHATSAPP_FORWARD_SOURCE_INVALID');
    const row = parsed.data[0];
    if (row.reaction_to_id?.trim()) throw new FoundationError('WHATSAPP_FORWARD_TYPE_UNSUPPORTED');
    const media = row.media_type !== null && row.media_type !== '';
    if (media) {
      if (row.media_type !== 'image' && row.media_type !== 'document')
        throw new FoundationError('WHATSAPP_FORWARD_TYPE_UNSUPPORTED');
      if (
        !row.direct_path?.trim() ||
        !row.mime_type?.trim() ||
        row.media_key?.byteLength !== 32 ||
        row.file_sha256?.byteLength !== 32 ||
        row.file_enc_sha256?.byteLength !== 32 ||
        !row.file_length ||
        (row.media_type === 'document' && !row.filename?.trim()) ||
        (row.media_type === 'image' && !row.mime_type.startsWith('image/'))
      )
        throw new FoundationError('WHATSAPP_FORWARD_MEDIA_INVALID');
    } else {
      if (!row.text?.trim()) throw new FoundationError('WHATSAPP_FORWARD_SOURCE_INVALID');
      if (message.text !== row.text) throw new FoundationError('WHATSAPP_FORWARD_SOURCE_CHANGED');
    }
    const visibleText = row.display_text !== null ? row.display_text : row.text;
    if (
      message.id !== source.messageId ||
      message.chatId !== source.chatId ||
      message.senderId !== (row.sender_jid || undefined) ||
      message.fromMe !== (row.from_me === 1) ||
      message.text !== (visibleText || undefined) ||
      message.media?.type !== (row.media_type || undefined) ||
      message.media?.caption !== (row.media_caption || undefined) ||
      message.media?.filename !== (row.filename || undefined) ||
      message.media?.mimeType !== (row.mime_type || undefined)
    )
      throw new FoundationError('WHATSAPP_FORWARD_SOURCE_CHANGED');
    const hashBytes = (value: Uint8Array | null) =>
      value === null ? null : createHash('sha256').update(value).digest('hex');
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          binding.tenantId,
          binding.riverUserId,
          binding.accountId,
          path,
          source.chatId,
          source.messageId,
          message,
          {
            ...row,
            media_key: hashBytes(row.media_key),
            file_sha256: hashBytes(row.file_sha256),
            file_enc_sha256: hashBytes(row.file_enc_sha256),
          },
        ]),
      )
      .digest('hex');
    database.exec('COMMIT');
    return { chatId: source.chatId, messageId: source.messageId, fingerprint };
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('WHATSAPP_FORWARD_SOURCE_INVALID');
  } finally {
    database.close();
  }
}

export async function readWhatsAppForwardPreview(
  client: PoolClient,
  binding: WhatsAppBinding,
  source: Pick<WhatsAppForwardSource, 'chatId' | 'messageId'>,
): Promise<WhatsAppForwardPreview> {
  const path = canonicalWhatsAppSource(binding);
  const account = await client.query(
    `SELECT account_id FROM leaf_whatsapp.accounts WHERE tenant_id=$1 AND river_user_id=$2
     AND account_id=$3 AND source_account_ref=$4 AND canonical_source_ref=$5 FOR SHARE`,
    [binding.tenantId, binding.riverUserId, binding.accountId, binding.storePath, path],
  );
  if (account.rowCount !== 1) throw new FoundationError('WHATSAPP_SOURCE_OWNERSHIP_INVALID');
  const rows = await client.query<{ payload: WhatsAppMessage }>(
    `SELECT payload FROM leaf_whatsapp.messages WHERE tenant_id=$1 AND river_user_id=$2
     AND account_id=$3 AND chat_id=$4 AND message_id=$5 AND NOT removed FOR SHARE`,
    [binding.tenantId, binding.riverUserId, binding.accountId, source.chatId, source.messageId],
  );
  if (rows.rowCount !== 1) throw new FoundationError('WHATSAPP_FORWARD_NOT_FOUND');
  const message = validateWhatsAppMessage(rows.rows[0].payload);
  const evidence = readWhatsAppForwardSource(binding, source, message);
  return { accountId: binding.accountId, message, previewFingerprint: evidence.fingerprint };
}

export async function validateWhatsAppForward(
  client: PoolClient,
  binding: WhatsAppBinding,
  source: WhatsAppForwardSource,
): Promise<WhatsAppForwardEvidence> {
  if (
    !z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .safeParse(source.previewFingerprint).success
  )
    throw new FoundationError('WHATSAPP_SEND_INPUT_INVALID');
  const preview = await readWhatsAppForwardPreview(client, binding, source);
  if (preview.previewFingerprint !== source.previewFingerprint)
    throw new FoundationError('WHATSAPP_FORWARD_SOURCE_CHANGED');
  return {
    chatId: source.chatId,
    messageId: source.messageId,
    fingerprint: preview.previewFingerprint,
  };
}
