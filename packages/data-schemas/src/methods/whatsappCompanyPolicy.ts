import type { WhatsAppCompanyPolicy } from 'librechat-data-provider';
export type { WhatsAppCompanyPolicy } from 'librechat-data-provider';

export interface WhatsAppCompanyPolicyWrite {
  readonly tenantId: string;
  readonly lineId: string;
  readonly receivingEnabled: boolean;
  readonly dailySummaryEnabled: boolean;
  readonly timeZone: string;
  readonly expectedRevision: number;
  readonly auditId: string;
  readonly changedByUserId: string;
  readonly reason: string;
  readonly occurredAt: string;
}

export type WhatsAppCompanyPolicyErrorCode =
  | 'COMPANY_LINE_NOT_FOUND'
  | 'POLICY_INVALID'
  | 'POLICY_REVISION_CONFLICT'
  | 'POLICY_AUDIT_CONFLICT'
  | 'POLICY_RECORD_INVALID';

export class WhatsAppCompanyPolicyError extends Error {
  constructor(readonly code: WhatsAppCompanyPolicyErrorCode) {
    super(code);
    this.name = 'WhatsAppCompanyPolicyError';
  }
}

export class WhatsAppCompanyPolicyRollbackError extends Error {
  constructor(
    readonly transactionError: unknown,
    readonly rollbackError: unknown,
  ) {
    super('Company policy transaction and rollback failed');
    this.name = 'WhatsAppCompanyPolicyRollbackError';
  }
}

interface QueryResult<Row extends object> {
  readonly rows: Row[];
  readonly rowCount: number | null;
}

export interface WhatsAppCompanyPolicyClient {
  query<Row extends object = object>(sql: string, values?: unknown[]): Promise<QueryResult<Row>>;
  release(error?: Error | boolean): void;
}

export interface WhatsAppCompanyPolicyPool {
  connect(): Promise<WhatsAppCompanyPolicyClient>;
}

interface PolicyRow {
  readonly receiving_enabled: boolean;
  readonly daily_summary_enabled: boolean;
  readonly time_zone: string;
  readonly revision: number;
}

const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

export const WHATSAPP_COMPANY_POLICY_SCHEMA = `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.line_policies (
  tenant_id text NOT NULL,
  line_id uuid NOT NULL,
  receiving_enabled boolean NOT NULL,
  daily_summary_enabled boolean NOT NULL,
  time_zone text NOT NULL CHECK (length(btrim(time_zone)) > 0),
  revision integer NOT NULL CHECK (revision > 0),
  changed_by_user_id text NOT NULL CHECK (length(btrim(changed_by_user_id)) > 0),
  changed_at timestamptz NOT NULL,
  summary_enabled_at timestamptz,
  CHECK (daily_summary_enabled = (summary_enabled_at IS NOT NULL)),
  PRIMARY KEY (tenant_id, line_id),
  FOREIGN KEY (tenant_id, line_id)
    REFERENCES leaf_whatsapp_company.lines (tenant_id, line_id) ON DELETE RESTRICT
  )`;

function validScope(tenantId: string, lineId: string): boolean {
  return (
    typeof tenantId === 'string' &&
    tenantId.length > 0 &&
    tenantId.trim() === tenantId &&
    typeof lineId === 'string' &&
    uuidPattern.test(lineId)
  );
}

function validTimezone(timeZone: string): boolean {
  if (typeof timeZone !== 'string' || timeZone.length === 0 || timeZone.trim() !== timeZone) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}

function policy(row: PolicyRow): WhatsAppCompanyPolicy {
  if (
    typeof row.receiving_enabled !== 'boolean' ||
    typeof row.daily_summary_enabled !== 'boolean' ||
    !validTimezone(row.time_zone) ||
    !Number.isSafeInteger(row.revision) ||
    row.revision < 1
  ) {
    throw new WhatsAppCompanyPolicyError('POLICY_RECORD_INVALID');
  }
  return {
    receivingEnabled: row.receiving_enabled,
    dailySummaryEnabled: row.daily_summary_enabled,
    timeZone: row.time_zone,
    revision: row.revision,
  };
}

function validWrite(input: WhatsAppCompanyPolicyWrite): boolean {
  return (
    input !== null &&
    typeof input === 'object' &&
    validScope(input.tenantId, input.lineId) &&
    typeof input.receivingEnabled === 'boolean' &&
    typeof input.dailySummaryEnabled === 'boolean' &&
    validTimezone(input.timeZone) &&
    Number.isSafeInteger(input.expectedRevision) &&
    input.expectedRevision >= 0 &&
    input.expectedRevision < 2147483647 &&
    uuidPattern.test(input.auditId) &&
    typeof input.changedByUserId === 'string' &&
    input.changedByUserId.length > 0 &&
    input.changedByUserId.trim() === input.changedByUserId &&
    typeof input.reason === 'string' &&
    input.reason.length > 0 &&
    input.reason.trim() === input.reason &&
    typeof input.occurredAt === 'string' &&
    Number.isFinite(Date.parse(input.occurredAt)) &&
    new Date(Date.parse(input.occurredAt)).toISOString() === input.occurredAt
  );
}

export class WhatsAppCompanyPolicyStore {
  constructor(private readonly pool: WhatsAppCompanyPolicyPool) {}

  /** Only verified, previously authenticated company phones can resume without a person scanning. */
  async receivingAccounts(): Promise<{ tenantId: string; accountId: string }[]> {
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ tenant_id: string; account_id: string }>(
        `SELECT p.tenant_id,g.provider_account_reference AS account_id
         FROM leaf_whatsapp_company.line_policies p
         JOIN leaf_whatsapp_company.identity_generations g USING (tenant_id,line_id)
         JOIN leaf_whatsapp_company.lines l USING (tenant_id,line_id)
         JOIN leaf_whatsapp.connections c ON c.tenant_id=g.tenant_id
           AND c.account_id::text=g.provider_account_reference
         WHERE p.receiving_enabled AND l.number_type='company' AND g.lifecycle='active'
           AND c.registered AND c.authenticated`,
      );
      return result.rows.map((row) => ({ tenantId: row.tenant_id, accountId: row.account_id }));
    } finally {
      client.release();
    }
  }

  async get(
    tenantId: string,
    lineId: string,
    suppliedClient?: WhatsAppCompanyPolicyClient,
  ): Promise<WhatsAppCompanyPolicy | null> {
    if (!validScope(tenantId, lineId)) throw new WhatsAppCompanyPolicyError('POLICY_INVALID');
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const result = await client.query<PolicyRow>(
        `SELECT policy.receiving_enabled,policy.daily_summary_enabled,policy.time_zone,policy.revision
         FROM leaf_whatsapp_company.line_policies policy
         JOIN leaf_whatsapp_company.lines line USING (tenant_id,line_id)
         WHERE policy.tenant_id=$1 AND policy.line_id=$2 AND line.number_type='company'`,
        [tenantId, lineId],
      );
      if (result.rows.length > 1) throw new WhatsAppCompanyPolicyError('POLICY_RECORD_INVALID');
      return result.rows[0] ? policy(result.rows[0]) : null;
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  async set(input: WhatsAppCompanyPolicyWrite): Promise<WhatsAppCompanyPolicy> {
    if (!validWrite(input)) throw new WhatsAppCompanyPolicyError('POLICY_INVALID');
    const client = await this.pool.connect();
    let active = false;
    let discard = false;
    try {
      await client.query('BEGIN');
      active = true;
      const line = await client.query<{ line_id: string; number_type: string }>(
        `SELECT line_id,number_type FROM leaf_whatsapp_company.lines
         WHERE tenant_id=$1 AND line_id=$2 FOR UPDATE`,
        [input.tenantId, input.lineId],
      );
      if (line.rows.length !== 1) throw new WhatsAppCompanyPolicyError('COMPANY_LINE_NOT_FOUND');
      if (line.rows[0].number_type !== 'company')
        throw new WhatsAppCompanyPolicyError('POLICY_INVALID');
      const current = await client.query<PolicyRow>(
        `SELECT receiving_enabled,daily_summary_enabled,time_zone,revision
         FROM leaf_whatsapp_company.line_policies
         WHERE tenant_id=$1 AND line_id=$2 FOR UPDATE`,
        [input.tenantId, input.lineId],
      );
      if (current.rows.length > 1) throw new WhatsAppCompanyPolicyError('POLICY_RECORD_INVALID');
      const revision = current.rows[0] ? policy(current.rows[0]).revision : 0;
      if (revision !== input.expectedRevision) {
        throw new WhatsAppCompanyPolicyError('POLICY_REVISION_CONFLICT');
      }
      const audit = await client.query(
        `INSERT INTO leaf_whatsapp_company.admin_audit_events
          (tenant_id,audit_id,action,resource_id,changed_by_user_id,reason,occurred_at)
         VALUES ($1,$2,'line.policy_update',$3,$4,$5,$6)
         ON CONFLICT (tenant_id,audit_id) DO NOTHING`,
        [
          input.tenantId,
          input.auditId,
          input.lineId,
          input.changedByUserId,
          input.reason,
          input.occurredAt,
        ],
      );
      if (audit.rowCount !== 1) throw new WhatsAppCompanyPolicyError('POLICY_AUDIT_CONFLICT');
      const next = await client.query<PolicyRow>(
        `INSERT INTO leaf_whatsapp_company.line_policies
          (tenant_id,line_id,receiving_enabled,daily_summary_enabled,time_zone,revision,
           changed_by_user_id,changed_at,summary_enabled_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (tenant_id,line_id) DO UPDATE SET
           receiving_enabled=EXCLUDED.receiving_enabled,
           daily_summary_enabled=EXCLUDED.daily_summary_enabled,
           time_zone=EXCLUDED.time_zone,
           revision=EXCLUDED.revision,
           changed_by_user_id=EXCLUDED.changed_by_user_id,
           changed_at=EXCLUDED.changed_at,
           summary_enabled_at=CASE WHEN EXCLUDED.daily_summary_enabled AND line_policies.daily_summary_enabled
             THEN line_policies.summary_enabled_at ELSE EXCLUDED.summary_enabled_at END
         RETURNING receiving_enabled,daily_summary_enabled,time_zone,revision`,
        [
          input.tenantId,
          input.lineId,
          input.receivingEnabled,
          input.dailySummaryEnabled,
          input.timeZone,
          revision + 1,
          input.changedByUserId,
          input.occurredAt,
          input.dailySummaryEnabled ? input.occurredAt : null,
        ],
      );
      if (next.rows.length !== 1) throw new WhatsAppCompanyPolicyError('POLICY_RECORD_INVALID');
      const saved = policy(next.rows[0]);
      await client.query('COMMIT');
      active = false;
      return saved;
    } catch (error) {
      if (active) {
        try {
          await client.query('ROLLBACK');
        } catch (rollbackError) {
          discard = true;
          throw new WhatsAppCompanyPolicyRollbackError(error, rollbackError);
        }
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }
}
