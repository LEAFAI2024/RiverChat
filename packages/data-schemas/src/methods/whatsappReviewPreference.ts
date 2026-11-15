interface WhatsAppReviewClient {
  query<Row extends object = object>(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
}

export type WhatsAppReviewMode = 'risk_policy' | 'manual_review';
export interface WhatsAppReviewScope {
  tenantId: string;
  userId: string;
  accountId: string;
}

export const WHATSAPP_REVIEW_PREFERENCE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS leaf_whatsapp.action_review_preferences (
    tenant_id text NOT NULL,
    user_id text NOT NULL,
    account_id text NOT NULL,
    mode text NOT NULL CHECK (mode IN ('risk_policy', 'manual_review')),
    PRIMARY KEY (tenant_id, user_id, account_id)
  )`;

function values(scope: WhatsAppReviewScope): string[] {
  if (![scope.tenantId, scope.userId, scope.accountId].every((value) => value.trim().length > 0)) {
    throw new Error('WHATSAPP_REVIEW_SCOPE_INVALID');
  }
  return [scope.tenantId, scope.userId, scope.accountId];
}

/** Existing accounts use the existing project risk policy until the user selects otherwise. */
export async function readWhatsAppReviewMode(
  client: WhatsAppReviewClient,
  scope: WhatsAppReviewScope,
  lock = false,
): Promise<WhatsAppReviewMode> {
  const params = values(scope);
  if (lock) {
    await client.query(
      `INSERT INTO leaf_whatsapp.action_review_preferences (tenant_id,user_id,account_id,mode)
       VALUES ($1,$2,$3,'risk_policy') ON CONFLICT DO NOTHING`,
      params,
    );
  }
  const result = await client.query<{ mode: WhatsAppReviewMode }>(
    `SELECT mode FROM leaf_whatsapp.action_review_preferences
     WHERE tenant_id=$1 AND user_id=$2 AND account_id=$3${lock ? ' FOR SHARE' : ''}`,
    params,
  );
  if (result.rowCount === 0 && !lock) return 'risk_policy';
  if (result.rowCount !== 1 || !['risk_policy', 'manual_review'].includes(result.rows[0].mode)) {
    throw new Error('WHATSAPP_REVIEW_PREFERENCE_INVALID');
  }
  return result.rows[0].mode;
}

export async function writeWhatsAppReviewMode(
  client: WhatsAppReviewClient,
  scope: WhatsAppReviewScope,
  mode: WhatsAppReviewMode,
): Promise<void> {
  if (mode !== 'risk_policy' && mode !== 'manual_review') {
    throw new Error('WHATSAPP_REVIEW_PREFERENCE_INVALID');
  }
  await client.query(
    `INSERT INTO leaf_whatsapp.action_review_preferences (tenant_id,user_id,account_id,mode)
     VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id,user_id,account_id)
     DO UPDATE SET mode=EXCLUDED.mode`,
    [...values(scope), mode],
  );
}
