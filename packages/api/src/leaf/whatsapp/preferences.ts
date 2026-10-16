import { z } from 'zod';
import type { PoolClient } from 'pg';
import type { WhatsAppChatPreferences, WhatsAppPreferenceInput } from 'librechat-data-provider';
import { FoundationError } from '../foundation/types';

const id = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => !!value.trim() && !value.includes('\0'));
export const preferenceInputSchema: z.ZodType<WhatsAppPreferenceInput> = z.union([
  z.object({ pinned: z.boolean() }).strict(),
  z.object({ dailySummaryEnabled: z.boolean() }).strict(),
  z
    .object({
      readPosition: z
        .object({
          messageId: id,
          timestamp: z
            .string()
            .datetime({ offset: true })
            .refine((value) =>
              /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(
                value,
              ),
            ),
        })
        .strict(),
    })
    .strict(),
]);

export const preferenceTable = `
  CREATE TABLE IF NOT EXISTS leaf_whatsapp.preferences (
    tenant_id text NOT NULL, river_user_id text NOT NULL, account_id text NOT NULL,
    chat_id text COLLATE "C" NOT NULL, pinned boolean NOT NULL DEFAULT false,
    daily_summary_enabled boolean NOT NULL DEFAULT false,
    read_timestamp timestamptz, read_message_id text COLLATE "C",
    CHECK ((read_timestamp IS NULL) = (read_message_id IS NULL)),
    PRIMARY KEY (tenant_id,river_user_id,account_id,chat_id),
    FOREIGN KEY (tenant_id,river_user_id,account_id,chat_id)
      REFERENCES leaf_whatsapp.chats ON DELETE CASCADE
  );`;

export interface PreferenceRow {
  pinned: boolean;
  daily_summary_enabled: boolean;
  read_timestamp: string | null;
  read_message_id: string | null;
  unread_count: string | null;
}

export const preferenceJoins = `
  JOIN leaf_whatsapp.accounts a ON a.tenant_id=c.tenant_id AND a.river_user_id=c.river_user_id
    AND a.account_id=c.account_id
  LEFT JOIN leaf_whatsapp.preferences p ON p.tenant_id=c.tenant_id AND p.river_user_id=c.river_user_id
    AND p.account_id=c.account_id AND p.chat_id=c.chat_id
  JOIN LATERAL (
    SELECT count(*) AS count FROM leaf_whatsapp.messages incoming
    WHERE incoming.tenant_id=c.tenant_id AND incoming.river_user_id=c.river_user_id
      AND incoming.account_id=c.account_id AND incoming.chat_id=c.chat_id AND NOT incoming.removed
      AND incoming.payload->'fromMe' = 'false'::jsonb
      AND (p.read_timestamp IS NULL OR (incoming.source_timestamp,incoming.message_id) >
        (p.read_timestamp,p.read_message_id))
  ) unread ON true`;

export const preferenceColumns = `
  CASE WHEN p.chat_id IS NULL THEN false ELSE p.pinned END AS pinned,
  CASE WHEN p.chat_id IS NULL THEN false ELSE p.daily_summary_enabled END AS daily_summary_enabled,
  to_char(p.read_timestamp AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS read_timestamp,
  p.read_message_id,
  CASE WHEN a.source_cursor < 0 THEN NULL ELSE unread.count::text END AS unread_count`;

export function preferenceFromRow(chatId: string, row: PreferenceRow): WhatsAppChatPreferences {
  const unreadCount = row.unread_count === null ? null : Number(row.unread_count);
  if (unreadCount !== null && (!Number.isSafeInteger(unreadCount) || unreadCount < 0))
    throw new FoundationError('WHATSAPP_PREFERENCES_INVALID');
  if ((row.read_timestamp === null) !== (row.read_message_id === null))
    throw new FoundationError('WHATSAPP_PREFERENCES_INVALID');
  return {
    chatId,
    pinned: row.pinned,
    dailySummaryEnabled: row.daily_summary_enabled,
    readPosition:
      row.read_timestamp === null || row.read_message_id === null
        ? null
        : {
            messageId: row.read_message_id,
            timestamp: row.read_timestamp,
          },
    unreadCount,
    unreadScope: 'captured_history',
  };
}

export async function writePreference(
  client: PoolClient,
  values: string[],
  input: WhatsAppPreferenceInput,
): Promise<void> {
  if ('pinned' in input) {
    await client.query(
      `INSERT INTO leaf_whatsapp.preferences AS p
      (tenant_id,river_user_id,account_id,chat_id,pinned) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (tenant_id,river_user_id,account_id,chat_id) DO UPDATE SET pinned=EXCLUDED.pinned`,
      [...values, input.pinned],
    );
    return;
  }
  if ('dailySummaryEnabled' in input) {
    await client.query(
      `INSERT INTO leaf_whatsapp.preferences AS p
      (tenant_id,river_user_id,account_id,chat_id,daily_summary_enabled) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (tenant_id,river_user_id,account_id,chat_id)
      DO UPDATE SET daily_summary_enabled=EXCLUDED.daily_summary_enabled`,
      [...values, input.dailySummaryEnabled],
    );
    return;
  }
  const position = input.readPosition;
  const message = await client.query(
    `SELECT 1 FROM leaf_whatsapp.messages
    WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND chat_id=$4
      AND message_id=$5 AND source_timestamp=$6::timestamptz AND NOT removed FOR SHARE`,
    [...values, position.messageId, position.timestamp],
  );
  if (!message.rows[0]) throw new FoundationError('WHATSAPP_READ_POSITION_INVALID');
  await client.query(
    `INSERT INTO leaf_whatsapp.preferences AS p
    (tenant_id,river_user_id,account_id,chat_id,read_timestamp,read_message_id)
    VALUES ($1,$2,$3,$4,$6::timestamptz,$5)
    ON CONFLICT (tenant_id,river_user_id,account_id,chat_id) DO UPDATE
      SET read_timestamp=EXCLUDED.read_timestamp,read_message_id=EXCLUDED.read_message_id
      WHERE p.read_timestamp IS NULL OR (p.read_timestamp,p.read_message_id) <
        (EXCLUDED.read_timestamp,EXCLUDED.read_message_id)`,
    [...values, position.messageId, position.timestamp],
  );
}
