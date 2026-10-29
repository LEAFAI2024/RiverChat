import type { WhatsAppCompanyPolicyClient } from './whatsappCompanyPolicy';
import { companyLineAccessSql, WhatsAppAccessError } from './whatsappAccess';

/** Read-only engine anchor: capture owns establishment, attachment GET never claims it. */
export async function assertWhatsAppEngineSource(
  client: WhatsAppCompanyPolicyClient,
  scope: {
    tenantId: string;
    storageOwnerId: string;
    accountId: string;
    sourceAccountReference: string;
    canonicalSourceReference: string;
  },
): Promise<void> {
  const result = await client.query<{
    source_account_ref: string | null;
    canonical_source_ref: string | null;
  }>(
    `SELECT source_account_ref,canonical_source_ref FROM leaf_whatsapp.accounts
     WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3`,
    [scope.tenantId, scope.storageOwnerId, scope.accountId],
  );
  if (
    result.rows.length !== 1 ||
    result.rows[0].source_account_ref !== scope.sourceAccountReference ||
    result.rows[0].canonical_source_ref !== scope.canonicalSourceReference
  )
    throw new WhatsAppAccessError('WHATSAPP_ACCESS_RECORD_INVALID');
}

export async function bootstrapWhatsAppSendActor(
  client: WhatsAppCompanyPolicyClient,
): Promise<void> {
  await client.query(
    'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN IF NOT EXISTS actor_user_id text',
  );
}

export interface WhatsAppManualActorScope {
  readonly tenantId: string;
  readonly storageOwnerId: string;
  readonly accountId: string;
  readonly clientRequestId: string;
  readonly actorUserId: string;
}

export async function recordWhatsAppSendActor(
  client: WhatsAppCompanyPolicyClient,
  scope: WhatsAppManualActorScope,
): Promise<void> {
  const result = await client.query(
    `UPDATE leaf_whatsapp.manual_sends SET actor_user_id=$5
     WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND client_request_id=$4
       AND state='dispatching' AND actor_user_id IS NULL RETURNING actor_user_id`,
    [
      scope.tenantId,
      scope.storageOwnerId,
      scope.accountId,
      scope.clientRequestId,
      scope.actorUserId,
    ],
  );
  if (result.rows.length !== 1) throw new WhatsAppAccessError('WHATSAPP_ACCESS_CONFLICT');
}

export async function matchesWhatsAppSendActor(
  client: WhatsAppCompanyPolicyClient,
  scope: WhatsAppManualActorScope,
): Promise<boolean> {
  const result = await client.query(
    `SELECT actor_user_id FROM leaf_whatsapp.manual_sends
     WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND client_request_id=$4 AND actor_user_id=$5`,
    [
      scope.tenantId,
      scope.storageOwnerId,
      scope.accountId,
      scope.clientRequestId,
      scope.actorUserId,
    ],
  );
  return result.rows.length === 1;
}

/** Current captured company history, independent of the former employee's personal mirror. */
export async function companyCapturedAccess(
  client: WhatsAppCompanyPolicyClient,
  scope: {
    tenantId: string;
    lineId: string;
    identityGeneration: number;
    providerAccountReference: string;
  },
  userId: string,
  chatId: string,
  messageId?: string,
  companyAdminAuthorized = false,
  requireHolder = false,
): Promise<string | null> {
  const rows = await client.query<{ sender_id: string | null }>(
    `SELECT m.payload->>'senderId' AS sender_id
     FROM leaf_whatsapp_company.chats c
     JOIN leaf_whatsapp_company.identity_generations g
       ON g.tenant_id=c.tenant_id AND g.line_id=c.line_id AND g.generation=c.identity_generation
     LEFT JOIN leaf_whatsapp_company.messages m
       ON m.tenant_id=c.tenant_id AND m.line_id=c.line_id AND m.identity_generation=c.identity_generation
       AND m.chat_id=c.chat_id AND m.message_id=$7::text AND NOT m.removed
     WHERE c.tenant_id=$1 AND c.line_id=$2 AND c.identity_generation=$3 AND c.chat_id=$4
       AND g.provider_account_reference=$5 AND g.lifecycle IN ('active','disconnected')
       AND ($7::text IS NULL OR m.message_id IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.identity_generations newer
         WHERE newer.tenant_id=g.tenant_id AND newer.line_id=g.line_id AND newer.generation>g.generation)
       AND (($9::boolean AND EXISTS (
         SELECT 1 FROM leaf_whatsapp_company.number_user_assignments holder
         WHERE holder.tenant_id=c.tenant_id AND holder.line_id=c.line_id AND holder.user_id=$6
           AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users o
             WHERE o.tenant_id=holder.tenant_id AND o.platform_user_id=holder.user_id)
       )) OR (NOT $9::boolean AND ${companyLineAccessSql('c', '$6', '$8')}))`,
    [
      scope.tenantId,
      scope.lineId,
      scope.identityGeneration,
      chatId,
      scope.providerAccountReference,
      userId,
      messageId ?? null,
      companyAdminAuthorized,
      requireHolder,
    ],
  );
  if (rows.rows.length !== 1) throw new WhatsAppAccessError('WHATSAPP_ACCESS_DENIED');
  const sender = rows.rows[0].sender_id;
  if (sender !== null && (typeof sender !== 'string' || !sender.trim()))
    throw new WhatsAppAccessError('WHATSAPP_ACCESS_RECORD_INVALID');
  return sender;
}
