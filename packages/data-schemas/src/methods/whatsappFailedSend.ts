import type { WhatsAppCompanyPolicyClient } from './whatsappCompanyPolicy';

export interface WhatsAppFailedSendScope {
  tenantId: string;
  storageOwnerId: string;
  accountId: string;
  sourceAccountRef: string;
  chatId: string;
  actorUserId: string | null;
}

export interface WhatsAppFailedSendRow {
  client_request_id: string;
  chat_id: string;
  rejected_snapshot: unknown;
  rejected_at: Date;
  retry_pending: boolean;
}

export interface WhatsAppFailedSnapshot {
  text: string;
  hasAttachment: boolean;
  voice?: true;
  attachmentSha256?: string;
  attachmentFilename?: string;
  forward?: { chatId: string; messageId: string; confirmed: true; previewFingerprint: string };
  replyTo?: { messageId: string; senderId?: string };
  mentions?: string[];
}

function parameters(scope: WhatsAppFailedSendScope): (string | null)[] {
  return [
    scope.tenantId,
    scope.storageOwnerId,
    scope.accountId,
    scope.sourceAccountRef,
    scope.chatId,
    scope.actorUserId,
  ];
}

export async function bootstrapWhatsAppFailedSends(
  client: WhatsAppCompanyPolicyClient,
): Promise<void> {
  await client.query(
    'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN IF NOT EXISTS rejected_at timestamptz',
  );
  await client.query(
    'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN IF NOT EXISTS rejected_snapshot jsonb',
  );
  await client.query(
    'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN IF NOT EXISTS dismissed_at timestamptz',
  );
  await client.query(
    'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN IF NOT EXISTS retry_of_request_id uuid',
  );
  await client.query(
    'ALTER TABLE leaf_whatsapp.manual_sends ADD COLUMN IF NOT EXISTS resolved_by_request_id uuid',
  );
}

export async function hasWhatsAppFailedSendChat(
  client: WhatsAppCompanyPolicyClient,
  scope: WhatsAppFailedSendScope,
): Promise<boolean> {
  const rows = await client.query(
    `SELECT c.chat_id FROM leaf_whatsapp.chats c JOIN leaf_whatsapp.accounts a
     USING (tenant_id,river_user_id,account_id)
     WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.account_id=$3 AND c.chat_id=$5
       AND a.source_account_ref=$4 FOR SHARE OF c,a`,
    parameters(scope).slice(0, 5),
  );
  return rows.rowCount === 1;
}

export async function listWhatsAppFailedSends(
  client: WhatsAppCompanyPolicyClient,
  scope: WhatsAppFailedSendScope,
  cursor: string | null,
): Promise<WhatsAppFailedSendRow[]> {
  const rows = await client.query<WhatsAppFailedSendRow>(
    `SELECT root.client_request_id,root.chat_id,root.rejected_snapshot,root.rejected_at,
       EXISTS (SELECT 1 FROM leaf_whatsapp.manual_sends attempt
         WHERE attempt.tenant_id=root.tenant_id AND attempt.river_user_id=root.river_user_id
           AND attempt.account_id=root.account_id AND attempt.source_account_ref=root.source_account_ref
           AND attempt.chat_id=root.chat_id AND attempt.actor_user_id IS NOT DISTINCT FROM root.actor_user_id
           AND attempt.retry_of_request_id=root.client_request_id
           AND attempt.state IN ('dispatching','uncertain')) AS retry_pending
     FROM leaf_whatsapp.manual_sends root
     WHERE root.tenant_id=$1 AND root.river_user_id=$2 AND root.account_id=$3
       AND root.source_account_ref=$4 AND root.chat_id=$5 AND root.state='rejected'
       AND root.dismissed_at IS NULL AND root.rejected_snapshot IS NOT NULL
       AND root.retry_of_request_id IS NULL AND root.resolved_by_request_id IS NULL
       AND root.actor_user_id IS NOT DISTINCT FROM $6::text
       AND ($7::uuid IS NULL OR root.client_request_id > $7::uuid)
     ORDER BY root.client_request_id LIMIT 101`,
    [...parameters(scope), cursor],
  );
  return rows.rows;
}

/** The caller must hold the surrounding transaction through the retry fence insertion. */
export async function lockWhatsAppFailedRetry(
  client: WhatsAppCompanyPolicyClient,
  scope: WhatsAppFailedSendScope,
  rootRequestId: string,
  expectedSnapshot?: WhatsAppFailedSnapshot,
): Promise<'available' | 'pending' | 'resolved' | 'not_found' | 'mismatch'> {
  const root = await client.query<{ matches: boolean }>(
    `SELECT ($8::jsonb IS NULL OR (rejected_snapshot - 'attachmentSha256' - 'attachmentFilename')=$8::jsonb) AS matches
     FROM leaf_whatsapp.manual_sends
     WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND source_account_ref=$4
       AND chat_id=$5 AND actor_user_id IS NOT DISTINCT FROM $6::text
       AND client_request_id=$7 AND state='rejected' AND retry_of_request_id IS NULL
       AND dismissed_at IS NULL AND resolved_by_request_id IS NULL
     FOR UPDATE`,
    [
      ...parameters(scope),
      rootRequestId,
      expectedSnapshot ? JSON.stringify(expectedSnapshot) : null,
    ],
  );
  if (root.rowCount !== 1) return 'not_found';
  if (!root.rows[0].matches) return 'mismatch';
  const attempts = await client.query<{ state: 'dispatching' | 'uncertain' | 'sent' }>(
    `SELECT state FROM leaf_whatsapp.manual_sends
     WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND source_account_ref=$4
       AND chat_id=$5 AND actor_user_id IS NOT DISTINCT FROM $6::text
       AND retry_of_request_id=$7 AND state IN ('dispatching','uncertain','sent')
     ORDER BY CASE WHEN state='sent' THEN 0 ELSE 1 END LIMIT 1`,
    [...parameters(scope), rootRequestId],
  );
  if (attempts.rows[0]?.state === 'sent') return 'resolved';
  return attempts.rowCount ? 'pending' : 'available';
}

/** Call only while holding the same root row lock obtained by lockWhatsAppFailedRetry. */
export async function matchesWhatsAppFailedRetryAttachment(
  client: WhatsAppCompanyPolicyClient,
  scope: WhatsAppFailedSendScope,
  rootRequestId: string,
  sha256: string,
): Promise<boolean> {
  const rows = await client.query<{ matches: boolean }>(
    `SELECT COALESCE(rejected_snapshot->>'attachmentSha256'=$8, false) AS matches
     FROM leaf_whatsapp.manual_sends
     WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND source_account_ref=$4
       AND chat_id=$5 AND actor_user_id IS NOT DISTINCT FROM $6::text
       AND client_request_id=$7 AND state='rejected' AND dismissed_at IS NULL
       AND resolved_by_request_id IS NULL`,
    [...parameters(scope), rootRequestId, sha256],
  );
  return rows.rowCount === 1 && rows.rows[0].matches;
}

export async function linkWhatsAppFailedRetry(
  client: WhatsAppCompanyPolicyClient,
  scope: WhatsAppFailedSendScope,
  rootRequestId: string,
  attemptRequestId: string,
): Promise<boolean> {
  const rows = await client.query(
    `UPDATE leaf_whatsapp.manual_sends SET retry_of_request_id=$7
     WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND source_account_ref=$4
       AND chat_id=$5 AND actor_user_id IS NOT DISTINCT FROM $6::text
       AND client_request_id=$8 AND state='dispatching' AND retry_of_request_id IS NULL`,
    [...parameters(scope), rootRequestId, attemptRequestId],
  );
  return rows.rowCount === 1;
}

export async function resolveWhatsAppFailedRetry(
  client: WhatsAppCompanyPolicyClient,
  scope: WhatsAppFailedSendScope,
  rootRequestId: string,
  attemptRequestId: string,
): Promise<boolean> {
  const rows = await client.query(
    `UPDATE leaf_whatsapp.manual_sends root SET resolved_by_request_id=$8,rejected_snapshot=NULL
     WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND source_account_ref=$4
       AND chat_id=$5 AND actor_user_id IS NOT DISTINCT FROM $6::text
       AND client_request_id=$7 AND state='rejected' AND retry_of_request_id IS NULL
       AND resolved_by_request_id IS NULL
       AND EXISTS (
         SELECT 1 FROM leaf_whatsapp.manual_sends attempt
         WHERE attempt.tenant_id=root.tenant_id AND attempt.river_user_id=root.river_user_id
           AND attempt.account_id=root.account_id AND attempt.source_account_ref=root.source_account_ref
           AND attempt.chat_id=root.chat_id AND attempt.actor_user_id IS NOT DISTINCT FROM root.actor_user_id
           AND attempt.client_request_id=$8 AND attempt.retry_of_request_id=root.client_request_id
           AND attempt.state='sent'
       )`,
    [...parameters(scope), rootRequestId, attemptRequestId],
  );
  return rows.rowCount === 1;
}

export async function dismissWhatsAppFailedSend(
  client: WhatsAppCompanyPolicyClient,
  scope: WhatsAppFailedSendScope,
  clientRequestId: string,
): Promise<boolean> {
  const rows = await client.query(
    `UPDATE leaf_whatsapp.manual_sends SET dismissed_at=clock_timestamp(),rejected_snapshot=NULL
     WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND source_account_ref=$4
       AND chat_id=$5 AND client_request_id=$7 AND state='rejected' AND dismissed_at IS NULL
       AND actor_user_id IS NOT DISTINCT FROM $6::text`,
    [...parameters(scope), clientRequestId],
  );
  return rows.rowCount === 1;
}

export async function saveWhatsAppFailedSnapshot(
  client: WhatsAppCompanyPolicyClient,
  scope: WhatsAppFailedSendScope,
  clientRequestId: string,
  snapshot: WhatsAppFailedSnapshot,
): Promise<boolean> {
  const rows = await client.query(
    `UPDATE leaf_whatsapp.manual_sends SET rejected_at=clock_timestamp(),rejected_snapshot=$8::jsonb
     WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND source_account_ref=$4
       AND chat_id=$5 AND actor_user_id IS NOT DISTINCT FROM $6::text
       AND client_request_id=$7 AND state='rejected'`,
    [...parameters(scope), clientRequestId, JSON.stringify(snapshot)],
  );
  return rows.rowCount === 1;
}

export async function insertWhatsAppPreDispatchFailure(
  client: WhatsAppCompanyPolicyClient,
  scope: WhatsAppFailedSendScope,
  failure: {
    clientRequestId: string;
    inputHash: string;
    errorCode: string;
    snapshot: WhatsAppFailedSnapshot;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO leaf_whatsapp.manual_sends
     (tenant_id,river_user_id,account_id,source_account_ref,chat_id,actor_user_id,
      client_request_id,input_hash,state,error_code,rejected_at,rejected_snapshot)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'rejected',$9,clock_timestamp(),$10::jsonb)`,
    [
      ...parameters(scope),
      failure.clientRequestId,
      failure.inputHash,
      failure.errorCode,
      JSON.stringify(failure.snapshot),
    ],
  );
}
