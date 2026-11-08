import { z } from 'zod';
import { createHash } from 'node:crypto';
import { readWhatsAppCallAvailability, readWhatsAppTimelineRows } from '@librechat/data-schemas';
import type { WhatsAppTimelineAnchor, WhatsAppTimelineScope } from '@librechat/data-schemas';
import type { WhatsAppPage, WhatsAppTimelineItem } from 'librechat-data-provider';
import type { Pool } from 'pg';
import { FoundationError } from '../foundation/types';

const cursorSchema = z
  .object({
    v: z.literal(1),
    scope: z.string().length(64),
    at: z.string().datetime({ offset: true }),
    kind: z.enum(['message', 'call']),
    id: z.string().min(1).max(512),
  })
  .strict();
const messageSchema = z
  .object({
    id: z.string().min(1),
    chatId: z.string().min(1),
    timestamp: z.string(),
    fromMe: z.boolean(),
  })
  .passthrough();
const callSchema = z
  .object({
    chatId: z.string().min(1),
    chatName: z.string().optional(),
    callId: z.string().min(1),
    timestamp: z.number().int().nonnegative().safe(),
    eventType: z.string().min(1),
    direction: z.string().optional(),
    media: z.string().optional(),
    outcome: z.string().optional(),
    durationSeconds: z.number().int().positive().safe().optional(),
  })
  .strict();

/** A cursor is valid only for the same authorized account, chat and access mode. */
export async function readWhatsAppTimeline(
  pool: Pool,
  scope: WhatsAppTimelineScope,
  chatId: string,
  cursor?: string,
): Promise<WhatsAppPage<WhatsAppTimelineItem>> {
  const scopeHash = createHash('sha256')
    .update(JSON.stringify(['timeline-v1', scope, chatId]))
    .digest('hex');
  let anchor: WhatsAppTimelineAnchor | undefined;
  if (cursor !== undefined) {
    try {
      if (cursor.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error();
      const bytes = Buffer.from(cursor, 'base64url');
      if (bytes.toString('base64url') !== cursor) throw new Error();
      const value = cursorSchema.parse(JSON.parse(bytes.toString('utf8')));
      if (value.scope !== scopeHash) throw new Error();
      anchor = { at: value.at, kind: value.kind, id: value.id };
    } catch {
      throw new FoundationError('WHATSAPP_CURSOR_INVALID');
    }
  }
  const client = await pool.connect();
  let inTransaction = false;
  let discard = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    inTransaction = true;
    const rows = await readWhatsAppTimelineRows(client, scope, chatId, anchor);
    const callHistoryAvailable = await readWhatsAppCallAvailability(client, scope);
    const page = rows.slice(0, 50);
    const items: WhatsAppTimelineItem[] = page.map((row) => {
      if (row.kind === 'message') {
        const message = messageSchema.parse(row.payload);
        if (message.id !== row.id || message.chatId !== chatId)
          throw new Error('WHATSAPP_TIMELINE_RECORD_INVALID');
        return { kind: 'message', message };
      }
      const call = callSchema.parse(row.payload);
      if (call.callId !== row.id || call.chatId !== chatId)
        throw new Error('WHATSAPP_TIMELINE_RECORD_INVALID');
      return { kind: 'call', call };
    });
    const last = page[page.length - 1];
    await client.query('COMMIT');
    inTransaction = false;
    return {
      items,
      callHistoryAvailable,
      nextCursor:
        rows.length > 50 && last
          ? Buffer.from(
              JSON.stringify({ v: 1, scope: scopeHash, at: last.at, kind: last.kind, id: last.id }),
            ).toString('base64url')
          : null,
    };
  } catch (error) {
    if (inTransaction) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
