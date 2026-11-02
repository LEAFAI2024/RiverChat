import type {
  WhatsAppCompanyPolicyClient,
  WhatsAppCompanyPolicyPool,
} from './whatsappCompanyPolicy';
import { WhatsAppCompanyPolicyRollbackError } from './whatsappCompanyPolicy';
import { WhatsAppAccessError } from './whatsappAccess';

export interface WhatsAppLineEnrollment {
  readonly tenantId: string;
  readonly lineId: string;
  readonly generation: number;
  readonly accountId: string;
  readonly expectedPhoneNumber: string;
  readonly enrolledByUserId: string;
  readonly auditId: string;
  readonly lifecycle: 'pending_verification' | 'active' | 'disconnected';
}

export const WHATSAPP_COMPANY_ENROLLMENT_ATTEMPT_SCHEMA = `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.line_enrollment_attempts (
  tenant_id text NOT NULL,
  line_id uuid NOT NULL,
  generation integer NOT NULL,
  account_id uuid NOT NULL UNIQUE,
  expected_phone_number text NOT NULL CHECK (expected_phone_number ~ '^\\+[1-9][0-9]{1,14}$'),
  enrolled_by_user_id text NOT NULL CHECK (length(btrim(enrolled_by_user_id)) > 0),
  audit_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,account_id),
  FOREIGN KEY (tenant_id,line_id,generation) REFERENCES leaf_whatsapp_company.identity_generations ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,audit_id) REFERENCES leaf_whatsapp_company.admin_audit_events ON DELETE RESTRICT
  )`;

export const WHATSAPP_COMPANY_ENROLLMENT_SCHEMA = `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.line_enrollments (
  tenant_id text NOT NULL,
  line_id uuid NOT NULL,
  generation integer NOT NULL,
  account_id uuid NOT NULL UNIQUE,
  expected_phone_number text NOT NULL CHECK (expected_phone_number ~ '^\\+[1-9][0-9]{1,14}$'),
  enrolled_by_user_id text NOT NULL CHECK (length(btrim(enrolled_by_user_id)) > 0),
  audit_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,line_id,generation),
  FOREIGN KEY (tenant_id,line_id,generation) REFERENCES leaf_whatsapp_company.identity_generations ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,audit_id) REFERENCES leaf_whatsapp_company.admin_audit_events ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id,account_id) REFERENCES leaf_whatsapp_company.line_enrollment_attempts ON DELETE RESTRICT
  )`;

interface EnrollmentRow {
  tenant_id: string;
  line_id: string;
  generation: number;
  account_id: string;
  expected_phone_number: string;
  enrolled_by_user_id: string;
  audit_id: string;
  lifecycle: WhatsAppLineEnrollment['lifecycle'];
}

function enrollment(row: EnrollmentRow): WhatsAppLineEnrollment {
  return {
    tenantId: row.tenant_id,
    lineId: row.line_id,
    generation: row.generation,
    accountId: row.account_id,
    expectedPhoneNumber: row.expected_phone_number,
    enrolledByUserId: row.enrolled_by_user_id,
    auditId: row.audit_id,
    lifecycle: row.lifecycle,
  };
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const text = (value: string) =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && !value.includes('\0');

interface EnrollmentIdentityEvidence {
  tenantId: string;
  lineId: string;
  identityGeneration: number;
  providerAccountReference: string;
  observedPhoneNumber: string;
  verifiedByUserId: string;
  verificationReference: string;
}

/** Caller owns the generation lock and transaction; never starts or changes a provider session. */
async function adoptConfirmedEnrollment(
  client: WhatsAppCompanyPolicyClient,
  evidence: EnrollmentIdentityEvidence,
  previousAccountId: string | null,
): Promise<void> {
  if (!uuid.test(evidence.providerAccountReference))
    throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
  const auditId = evidence.verificationReference.slice('admin:'.length);
  const audit = await client.query(
    `SELECT audit_id FROM leaf_whatsapp_company.admin_audit_events
     WHERE tenant_id=$1 AND audit_id=$2 AND action='line.confirm_identity'
       AND resource_id=$3 AND changed_by_user_id=$4`,
    [evidence.tenantId, auditId, evidence.lineId, evidence.verifiedByUserId],
  );
  if (audit.rows.length !== 1) throw new WhatsAppAccessError('WHATSAPP_ACCESS_DENIED');

  const connectionIds = [
    ...new Set([
      evidence.providerAccountReference,
      ...(previousAccountId === null ? [] : [previousAccountId]),
    ]),
  ].sort();
  const connections = await client.query<{
    account_id: string;
    registered: boolean;
    authenticated: boolean;
    desired_running: boolean;
    leased: boolean;
  }>(
    `SELECT account_id,registered,authenticated,desired_running,
       (lease_until IS NOT NULL AND lease_until>clock_timestamp()) AS leased
     FROM leaf_whatsapp.connections WHERE tenant_id=$1 AND account_id=ANY($2::uuid[])
     ORDER BY account_id FOR UPDATE`,
    [evidence.tenantId, connectionIds],
  );
  const target = connections.rows.find(
    (row) => row.account_id === evidence.providerAccountReference,
  );
  if (!target?.registered || !target.authenticated)
    throw new WhatsAppAccessError('WHATSAPP_ACCESS_DENIED');
  if (
    connections.rows.length !== connectionIds.length ||
    connections.rows.some(
      (row) =>
        row.desired_running ||
        row.leased ||
        (row.account_id !== target.account_id && row.authenticated),
    )
  )
    throw new WhatsAppAccessError('WHATSAPP_ACCESS_CONFLICT');

  const reserved = await client.query<{
    tenant_id: string;
    line_id: string;
    generation: number;
    expected_phone_number: string;
  }>(
    `SELECT tenant_id,line_id,generation,expected_phone_number FROM leaf_whatsapp_company.line_enrollment_attempts
     WHERE account_id=$1::uuid
     UNION SELECT tenant_id,line_id,generation,e164_phone_number AS expected_phone_number
       FROM leaf_whatsapp_company.identity_generations WHERE provider_account_reference=$1::text`,
    [evidence.providerAccountReference],
  );
  if (
    reserved.rows.some(
      (row) =>
        row.tenant_id !== evidence.tenantId ||
        row.line_id !== evidence.lineId ||
        row.generation !== evidence.identityGeneration ||
        row.expected_phone_number !== evidence.observedPhoneNumber,
    )
  )
    throw new WhatsAppAccessError('WHATSAPP_ACCESS_CONFLICT');

  const values = [
    evidence.tenantId,
    evidence.lineId,
    evidence.identityGeneration,
    evidence.providerAccountReference,
    evidence.observedPhoneNumber,
    evidence.verifiedByUserId,
    auditId,
  ];
  await client.query(
    `INSERT INTO leaf_whatsapp_company.line_enrollment_attempts
       (tenant_id,line_id,generation,account_id,expected_phone_number,enrolled_by_user_id,audit_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id,account_id) DO NOTHING`,
    values,
  );
  await client.query(
    `INSERT INTO leaf_whatsapp_company.line_enrollments
       (tenant_id,line_id,generation,account_id,expected_phone_number,enrolled_by_user_id,audit_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id,line_id,generation) DO UPDATE SET
       account_id=EXCLUDED.account_id,expected_phone_number=EXCLUDED.expected_phone_number,
       enrolled_by_user_id=EXCLUDED.enrolled_by_user_id,audit_id=EXCLUDED.audit_id`,
    values,
  );
}

async function checkCompanyEnrollmentEvidence(
  client: WhatsAppCompanyPolicyClient,
  evidence: EnrollmentIdentityEvidence,
  allowAdoption: boolean,
): Promise<void> {
  const result = await client.query<{
    account_id: string;
    expected_phone_number: string;
    enrolled_by_user_id: string;
    audit_id: string;
  }>(
    `SELECT account_id,expected_phone_number,enrolled_by_user_id,audit_id FROM leaf_whatsapp_company.line_enrollments
    WHERE tenant_id=$1 AND line_id=$2 AND generation=$3 FOR UPDATE`,
    [evidence.tenantId, evidence.lineId, evidence.identityGeneration],
  );
  const current = result.rows[0];
  if (
    allowAdoption &&
    evidence.verificationReference.startsWith('admin:') &&
    uuid.test(evidence.verificationReference.slice('admin:'.length))
  ) {
    if (current && current.expected_phone_number !== evidence.observedPhoneNumber)
      throw new WhatsAppAccessError('WHATSAPP_ACCESS_CONFLICT');
    await adoptConfirmedEnrollment(client, evidence, current?.account_id ?? null);
    return;
  }
  if (
    current &&
    (current.account_id !== evidence.providerAccountReference ||
      current.expected_phone_number !== evidence.observedPhoneNumber ||
      current.enrolled_by_user_id !== evidence.verifiedByUserId ||
      `admin-enrollment:${current.audit_id}` !== evidence.verificationReference)
  )
    throw new WhatsAppAccessError('WHATSAPP_ACCESS_CONFLICT');
}

/** Caller holds the line/generation locks also used by enrollment resets. */
export async function assertCompanyEnrollmentEvidence(
  client: WhatsAppCompanyPolicyClient,
  evidence: EnrollmentIdentityEvidence,
): Promise<void> {
  await checkCompanyEnrollmentEvidence(client, evidence, false);
}

/** Confirms an audited existing provider account atomically with the caller's identity write. */
export async function confirmCompanyEnrollmentEvidence(
  client: WhatsAppCompanyPolicyClient,
  evidence: EnrollmentIdentityEvidence,
): Promise<void> {
  await checkCompanyEnrollmentEvidence(client, evidence, true);
}

export class WhatsAppEnrollmentStore {
  constructor(private readonly pool: WhatsAppCompanyPolicyPool) {}

  async list(
    tenantId: string,
    suppliedClient?: WhatsAppCompanyPolicyClient,
  ): Promise<WhatsAppLineEnrollment[]> {
    if (!text(tenantId)) throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const result = await client.query<EnrollmentRow>(
        `SELECT e.*,g.lifecycle FROM leaf_whatsapp_company.line_enrollments e
         JOIN leaf_whatsapp_company.identity_generations g USING (tenant_id,line_id,generation)
         WHERE e.tenant_id=$1 AND g.lifecycle<>'retired' ORDER BY e.line_id`,
        [tenantId],
      );
      return result.rows.map(enrollment);
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  async byAccount(
    tenantId: string,
    accountId: string,
    suppliedClient?: WhatsAppCompanyPolicyClient,
  ): Promise<WhatsAppLineEnrollment | null> {
    if (!text(tenantId) || !uuid.test(accountId))
      throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const result = await client.query<EnrollmentRow>(
        `SELECT e.*,g.lifecycle FROM leaf_whatsapp_company.line_enrollments e
         JOIN leaf_whatsapp_company.identity_generations g USING (tenant_id,line_id,generation)
         WHERE e.tenant_id=$1 AND e.account_id=$2 AND g.lifecycle<>'retired'`,
        [tenantId, accountId],
      );
      if (result.rows.length > 1) throw new WhatsAppAccessError('WHATSAPP_ACCESS_RECORD_INVALID');
      return result.rows[0] ? enrollment(result.rows[0]) : null;
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  /** Registration and the pending line are committed together; the browser never supplies a store path or provider reference. */
  async enroll(input: {
    tenantId: string;
    lineId: string;
    accountId: string;
    expectedAccountId: string | null;
    expectedPhoneNumber: string;
    actorUserId: string;
    auditId: string;
    reason: string;
    label: string;
    storePath: string;
    timeZone: string;
  }): Promise<WhatsAppLineEnrollment> {
    if (
      !text(input.tenantId) ||
      !uuid.test(input.lineId) ||
      !uuid.test(input.accountId) ||
      !uuid.test(input.auditId) ||
      !/^\+[1-9]\d{1,14}$/.test(input.expectedPhoneNumber) ||
      !text(input.actorUserId) ||
      !text(input.reason) ||
      !text(input.label) ||
      !text(input.storePath) ||
      !text(input.timeZone)
    )
      throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
    if (input.expectedAccountId !== null && !uuid.test(input.expectedAccountId))
      throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
    const client = await this.pool.connect();
    let active = false;
    let discard = false;
    try {
      await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
      active = true;
      const current = await client.query<{ generation: number; lifecycle: string }>(
        `SELECT g.generation,g.lifecycle FROM leaf_whatsapp_company.lines l
         JOIN leaf_whatsapp_company.identity_generations g USING (tenant_id,line_id)
         WHERE l.tenant_id=$1 AND l.line_id=$2 AND g.lifecycle<>'retired' FOR UPDATE OF l,g`,
        [input.tenantId, input.lineId],
      );
      if (current.rows.length !== 1 || current.rows[0].lifecycle !== 'pending_verification')
        throw new WhatsAppAccessError('WHATSAPP_ACCESS_DENIED');

      // Use a new statement snapshot after acquiring the line lock. Assignment writes lock the
      // same line row, so this check sees an unassignment that committed while we waited.
      const holder = await client.query<{ has_active_user: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM leaf_whatsapp_company.number_user_assignments assignment
           WHERE assignment.tenant_id=$1 AND assignment.line_id=$2
             AND assignment.user_id IS NOT NULL
             AND NOT EXISTS (
               SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users offboard
               WHERE offboard.tenant_id=assignment.tenant_id
                 AND offboard.platform_user_id=assignment.user_id
             )
         ) AS has_active_user`,
        [input.tenantId, input.lineId],
      );
      if (holder.rows.length !== 1 || holder.rows[0].has_active_user !== true)
        throw new WhatsAppAccessError('WHATSAPP_ACCESS_CONFLICT');

      const generation = current.rows[0].generation;
      const existing = await client.query<{ account_id: string }>(
        `SELECT account_id FROM leaf_whatsapp_company.line_enrollments WHERE tenant_id=$1 AND line_id=$2 AND generation=$3 FOR UPDATE`,
        [input.tenantId, input.lineId, generation],
      );
      if ((existing.rows[0]?.account_id ?? null) !== input.expectedAccountId)
        throw new WhatsAppAccessError('WHATSAPP_ACCESS_CONFLICT');
      await client.query(
        `INSERT INTO leaf_whatsapp_company.admin_audit_events (tenant_id,audit_id,action,resource_id,changed_by_user_id,reason,occurred_at)
        VALUES ($1,$2,'line.enroll',$3,$4,$5,clock_timestamp())`,
        [input.tenantId, input.auditId, input.lineId, input.actorUserId, input.reason],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.line_enrollment_attempts (tenant_id,line_id,generation,account_id,expected_phone_number,enrolled_by_user_id,audit_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          input.tenantId,
          input.lineId,
          generation,
          input.accountId,
          input.expectedPhoneNumber,
          input.actorUserId,
          input.auditId,
        ],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.line_enrollments (tenant_id,line_id,generation,account_id,expected_phone_number,enrolled_by_user_id,audit_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id,line_id,generation) DO UPDATE SET
        account_id=EXCLUDED.account_id,expected_phone_number=EXCLUDED.expected_phone_number,
        enrolled_by_user_id=EXCLUDED.enrolled_by_user_id,audit_id=EXCLUDED.audit_id`,
        [
          input.tenantId,
          input.lineId,
          generation,
          input.accountId,
          input.expectedPhoneNumber,
          input.actorUserId,
          input.auditId,
        ],
      );
      if (input.expectedAccountId)
        await client.query(
          `UPDATE leaf_whatsapp.connections SET desired_running=false,qr_code=NULL,qr_expires_at=NULL WHERE tenant_id=$1 AND account_id=$2`,
          [input.tenantId, input.expectedAccountId],
        );
      await client.query(
        `INSERT INTO leaf_whatsapp.connections (tenant_id,river_user_id,account_id,label,store_path,time_zone,registered)
        VALUES ($1,$2,$3,$4,$5,$6,true)`,
        [
          input.tenantId,
          `company-line:${input.lineId}`,
          input.accountId,
          input.label,
          input.storePath,
          input.timeZone,
        ],
      );
      await client.query('COMMIT');
      active = false;
      return {
        tenantId: input.tenantId,
        lineId: input.lineId,
        generation,
        accountId: input.accountId,
        expectedPhoneNumber: input.expectedPhoneNumber,
        enrolledByUserId: input.actorUserId,
        auditId: input.auditId,
        lifecycle: 'pending_verification',
      };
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
