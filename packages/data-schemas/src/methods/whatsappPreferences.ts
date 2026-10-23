import type { WhatsAppChatPreferences, WhatsAppPreferenceInput } from 'librechat-data-provider';
import type { WhatsAppCompanyPolicyClient } from './whatsappCompanyPolicy';
import { companyLineAccessSql, WhatsAppAccessError } from './whatsappAccess';

export const WHATSAPP_COMPANY_USER_PREFERENCES_SCHEMA = `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.user_chat_preferences (
  tenant_id text NOT NULL,line_id uuid NOT NULL,identity_generation integer NOT NULL,
  chat_id text COLLATE "C" NOT NULL,river_user_id text NOT NULL,
  pinned boolean NOT NULL DEFAULT false,read_timestamp timestamptz,read_message_id text COLLATE "C",
  CHECK ((read_timestamp IS NULL)=(read_message_id IS NULL)),
  PRIMARY KEY(tenant_id,line_id,identity_generation,chat_id,river_user_id),
  FOREIGN KEY(tenant_id,line_id,identity_generation,chat_id) REFERENCES leaf_whatsapp_company.chats ON DELETE RESTRICT
)`;

export async function companyChatPreferences(
  client: WhatsAppCompanyPolicyClient,
  scope: { tenantId: string; lineId: string; identityGeneration: number },
  userId: string,
  chatId: string,
  input?: WhatsAppPreferenceInput,
): Promise<WhatsAppChatPreferences> {
  if (input && 'dailySummaryEnabled' in input)
    throw new WhatsAppAccessError('WHATSAPP_ACCESS_DENIED');
  const values = [scope.tenantId, scope.lineId, scope.identityGeneration, chatId, userId];
  const permitted = await client.query(
    `SELECT c.chat_id FROM leaf_whatsapp_company.chats c
    JOIN leaf_whatsapp_company.identity_generations g ON g.tenant_id=c.tenant_id AND g.line_id=c.line_id AND g.generation=c.identity_generation
    WHERE c.tenant_id=$1 AND c.line_id=$2 AND c.identity_generation=$3 AND c.chat_id=$4
      AND g.lifecycle IN ('active','disconnected') AND ${companyLineAccessSql('c', '$5', '$6')}`,
    [...values, false],
  );
  if (permitted.rows.length !== 1) throw new WhatsAppAccessError('WHATSAPP_ACCESS_DENIED');
  if (input && 'pinned' in input) {
    await client.query(
      `INSERT INTO leaf_whatsapp_company.user_chat_preferences(tenant_id,line_id,identity_generation,chat_id,river_user_id,pinned)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(tenant_id,line_id,identity_generation,chat_id,river_user_id) DO UPDATE SET pinned=EXCLUDED.pinned`,
      [...values, input.pinned],
    );
  }
  if (input && 'readPosition' in input) {
    const position = input.readPosition;
    const observed = await client.query(
      `SELECT message_id FROM leaf_whatsapp_company.messages WHERE tenant_id=$1 AND line_id=$2 AND identity_generation=$3 AND chat_id=$4
      AND message_id=$5 AND source_timestamp=$6::timestamptz AND NOT removed`,
      [...values.slice(0, 4), position.messageId, position.timestamp],
    );
    if (observed.rows.length !== 1) throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
    await client.query(
      `INSERT INTO leaf_whatsapp_company.user_chat_preferences(tenant_id,line_id,identity_generation,chat_id,river_user_id,read_timestamp,read_message_id)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(tenant_id,line_id,identity_generation,chat_id,river_user_id) DO UPDATE
      SET read_timestamp=EXCLUDED.read_timestamp,read_message_id=EXCLUDED.read_message_id
      WHERE user_chat_preferences.read_timestamp IS NULL OR (EXCLUDED.read_timestamp,EXCLUDED.read_message_id)>(user_chat_preferences.read_timestamp,user_chat_preferences.read_message_id)`,
      [...values, position.timestamp, position.messageId],
    );
  }
  const result = await client.query<{
    pinned: boolean;
    daily_summary_enabled: boolean;
    read_timestamp: Date | null;
    read_message_id: string | null;
    unread_count: string | null;
  }>(
    `SELECT
    COALESCE(p.pinned,false) AS pinned,
    EXISTS(SELECT 1 FROM leaf_whatsapp_company.line_policies policy WHERE policy.tenant_id=c.tenant_id AND policy.line_id=c.line_id AND policy.daily_summary_enabled) AS daily_summary_enabled,
    p.read_timestamp,p.read_message_id,
    CASE WHEN s.source_cursor IS NULL OR s.source_cursor<0 THEN NULL ELSE
      (SELECT count(*) FROM leaf_whatsapp_company.messages m WHERE m.tenant_id=c.tenant_id AND m.line_id=c.line_id AND m.identity_generation=c.identity_generation AND m.chat_id=c.chat_id
      AND NOT m.removed AND m.payload->'fromMe'='false'::jsonb AND (p.read_timestamp IS NULL OR (m.source_timestamp,m.message_id)>(p.read_timestamp,p.read_message_id)))::text END AS unread_count
    FROM leaf_whatsapp_company.chats c LEFT JOIN leaf_whatsapp_company.user_chat_preferences p
      ON p.tenant_id=c.tenant_id AND p.line_id=c.line_id AND p.identity_generation=c.identity_generation AND p.chat_id=c.chat_id AND p.river_user_id=$5
    LEFT JOIN leaf_whatsapp_company.source_state s ON s.tenant_id=c.tenant_id AND s.line_id=c.line_id AND s.identity_generation=c.identity_generation
    WHERE c.tenant_id=$1 AND c.line_id=$2 AND c.identity_generation=$3 AND c.chat_id=$4
      AND ${companyLineAccessSql('c', '$5', '$6')}`,
    [...values, false],
  );
  const row = result.rows[0];
  if (!row) throw new WhatsAppAccessError('WHATSAPP_ACCESS_DENIED');
  const unreadCount = row.unread_count === null ? null : Number(row.unread_count);
  if (unreadCount !== null && (!Number.isSafeInteger(unreadCount) || unreadCount < 0))
    throw new WhatsAppAccessError('WHATSAPP_ACCESS_RECORD_INVALID');
  return {
    chatId,
    pinned: row.pinned,
    dailySummaryEnabled: row.daily_summary_enabled,
    readPosition:
      row.read_timestamp && row.read_message_id
        ? { timestamp: row.read_timestamp.toISOString(), messageId: row.read_message_id }
        : null,
    unreadCount,
    unreadScope: 'captured_history',
  };
}
