import { randomUUID } from 'node:crypto';
import {
  assertCompanyEnrollmentEvidence,
  confirmCompanyEnrollmentEvidence,
} from '@librechat/data-schemas';
import type {
  IdentifiedWhatsAppCompanyLine,
  LineAssignmentEvent,
  PendingWhatsAppCompanyLine,
  StaffProfile,
  VerifiedPhoneIdentityEvidence,
  WhatsAppCompanyLine,
} from './types';
import type { WhatsAppCompanyLineDataScope } from './line-data';
import type { PostgresClient, PostgresPool } from './postgres';
import {
  createPendingWhatsAppCompanyLine,
  disconnectWhatsAppCompanyLine,
  recordWhatsAppLineAssignment,
  reconnectWhatsAppCompanyLine,
  requireVerifiedIdentityForData,
  rollOverWhatsAppCompanyLineIdentity,
  validateStaffProfile,
  verifyWhatsAppCompanyLineIdentity,
} from './domain';
import { inventoryLegacyWhatsAppSources } from './legacyInventory';
import { PostgresTransactionRollbackError } from './postgres';
import { WhatsAppCompanyLineError } from './types';

interface IdentityRow {
  readonly generation: number;
  readonly lifecycle: string;
  readonly e164_phone_number: string | null;
  readonly provider_account_reference: string | null;
  readonly evidence_source_kind: string | null;
  readonly evidence_source_reference: string | null;
  readonly identity_observed_at: string | null;
  readonly verified_at: string | null;
  readonly verified_by_user_id: string | null;
  readonly verification_reference: string | null;
}

interface LineRow extends IdentityRow {
  readonly tenant_id: string;
  readonly line_id: string;
  readonly display_name: string | null;
  readonly created_by_user_id: string;
  readonly created_at: string;
}

interface StaffRow {
  readonly tenant_id: string;
  readonly staff_profile_id: string;
  readonly display_name: string;
  readonly platform_user_id: string | null;
  readonly status: string;
}

interface AssignmentRow {
  readonly sequence_number: string;
  readonly audit_id: string;
  readonly previous_staff_profile_id: string | null;
  readonly assigned_staff_profile_id: string | null;
  readonly changed_by_user_id: string;
  readonly reason: string;
  readonly occurred_at: string;
}

interface CurrentAssignmentRow {
  readonly line_id: string;
  readonly sequence_number: string;
  readonly assigned_staff_profile_id: string | null;
}

export interface WhatsAppCompanyLineSummary {
  readonly line: WhatsAppCompanyLine;
  readonly displayName?: string;
  readonly createdByUserId: string;
  readonly createdAt: string;
}

export interface CompanyLineAuditInput {
  readonly auditId: string;
  readonly changedByUserId: string;
  readonly reason: string;
  readonly occurredAt: string;
}

export interface CreateCompanyLineInput {
  readonly tenantId: string;
  readonly lineId: string;
  readonly displayName?: string;
  readonly createdByUserId: string;
}

export interface SaveStaffProfileInput extends CompanyLineAuditInput {
  readonly tenantId: string;
  readonly staffProfileId: string;
  readonly displayName: string;
  readonly platformUserId?: string | null;
  readonly status: StaffProfile['status'];
  readonly sourceReference: string;
}

export interface OffboardWhatsAppPlatformUserInput {
  readonly tenantId: string;
  readonly platformUserId: string;
  readonly changedByUserId: string;
  readonly reason: string;
  readonly occurredAt: string;
}

export interface OffboardWhatsAppPlatformUserResult {
  readonly deactivatedProfiles: number;
  readonly unassignedLines: number;
}

export interface CompanyLineAdminAuditEvent extends CompanyLineAuditInput {
  readonly tenantId: string;
  readonly action: string;
  readonly resourceId: string;
}

interface QueryScope {
  readonly tenantId: string;
  readonly lineId: string;
}

const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const lineSelect = `SELECT l.tenant_id, l.line_id, l.display_name, l.created_by_user_id,
  to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  g.generation, g.lifecycle, g.e164_phone_number, g.provider_account_reference,
  g.evidence_source_kind, g.evidence_source_reference,
  to_char(g.identity_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS identity_observed_at,
  to_char(g.verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS verified_at,
  g.verified_by_user_id,g.verification_reference
  FROM leaf_whatsapp_company.lines l
  JOIN leaf_whatsapp_company.identity_generations g
    ON g.tenant_id=l.tenant_id AND g.line_id=l.line_id`;

function requireTenantId(value: string): void {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new WhatsAppCompanyLineError('INVALID_TENANT_ID');
  }
}

function requireLineId(value: string): void {
  if (typeof value !== 'string' || !uuidPattern.test(value)) {
    throw new WhatsAppCompanyLineError('INVALID_LINE_ID');
  }
}

function requireAudit(input: CompanyLineAuditInput): void {
  if (
    !input ||
    typeof input !== 'object' ||
    !uuidPattern.test(input.auditId) ||
    typeof input.changedByUserId !== 'string' ||
    input.changedByUserId.length === 0 ||
    input.changedByUserId.trim() !== input.changedByUserId ||
    typeof input.reason !== 'string' ||
    input.reason.length === 0 ||
    input.reason.trim() !== input.reason ||
    typeof input.occurredAt !== 'string' ||
    !Number.isFinite(Date.parse(input.occurredAt)) ||
    new Date(Date.parse(input.occurredAt)).toISOString() !== input.occurredAt
  ) {
    throw new WhatsAppCompanyLineError('INVALID_AUDIT_RECORD');
  }
}

/**
 * Serialize staff-profile mutations with platform-user offboarding within a tenant.
 * Profile linking is low-volume administrative work, so a tenant-scoped transaction
 * lock avoids races where a newly linked profile appears after offboarding's lookup.
 * Every profile writer and the deletion hook must take this lock before profile rows.
 */
async function lockStaffProfileMutations(client: PostgresClient, tenantId: string): Promise<void> {
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtext($1), hashtext('leaf.whatsapp-company.staff-profiles'))`,
    [tenantId],
  );
}

function mapGeneration(scope: QueryScope, row: IdentityRow): WhatsAppCompanyLine {
  if (!Number.isSafeInteger(row.generation) || row.generation < 1) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  if (row.lifecycle === 'pending_verification') {
    if (
      row.e164_phone_number !== null ||
      row.provider_account_reference !== null ||
      row.evidence_source_kind !== null ||
      row.evidence_source_reference !== null ||
      row.identity_observed_at !== null ||
      row.verified_at !== null ||
      row.verified_by_user_id !== null ||
      row.verification_reference !== null
    ) {
      throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
    }
    const pending: PendingWhatsAppCompanyLine = {
      ...scope,
      identityGeneration: row.generation,
      lifecycle: 'pending_verification',
    };
    return pending;
  }
  if (
    (row.lifecycle !== 'active' &&
      row.lifecycle !== 'disconnected' &&
      row.lifecycle !== 'retired') ||
    row.e164_phone_number === null ||
    row.provider_account_reference === null ||
    row.evidence_source_kind === null ||
    row.evidence_source_reference === null ||
    row.identity_observed_at === null ||
    row.verified_at === null ||
    row.verified_by_user_id === null ||
    row.verification_reference === null ||
    !Number.isFinite(Date.parse(row.identity_observed_at)) ||
    !Number.isFinite(Date.parse(row.verified_at))
  ) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  const evidence: VerifiedPhoneIdentityEvidence = {
    verificationStatus: 'verified',
    tenantId: scope.tenantId,
    lineId: scope.lineId,
    identityGeneration: row.generation,
    providerAccountReference: row.provider_account_reference,
    observedPhoneNumber: row.e164_phone_number,
    observedAt: row.identity_observed_at,
    sourceKind: row.evidence_source_kind,
    sourceReference: row.evidence_source_reference,
    verifiedAt: row.verified_at,
    verifiedByUserId: row.verified_by_user_id,
    verificationReference: row.verification_reference,
  };
  const identified: IdentifiedWhatsAppCompanyLine = {
    ...scope,
    identityGeneration: row.generation,
    lifecycle: row.lifecycle,
    phoneIdentity: {
      e164PhoneNumber: row.e164_phone_number,
      evidence,
    },
  };
  requireVerifiedIdentityForData(identified);
  return identified;
}

function mapStaff(row: StaffRow): StaffProfile {
  if (row.status !== 'active' && row.status !== 'inactive') {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  const profile: StaffProfile = {
    tenantId: row.tenant_id,
    staffProfileId: row.staff_profile_id,
    displayName: row.display_name,
    status: row.status,
    ...(row.platform_user_id === null ? {} : { platformUserId: row.platform_user_id }),
  };
  return validateStaffProfile(profile);
}

function mapAssignment(scope: QueryScope, row: AssignmentRow): LineAssignmentEvent {
  if (!/^[1-9]\d*$/.test(row.sequence_number)) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  const sequence = BigInt(row.sequence_number);
  if (
    sequence < 1n ||
    !uuidPattern.test(row.audit_id) ||
    typeof row.changed_by_user_id !== 'string' ||
    !row.changed_by_user_id.trim() ||
    typeof row.reason !== 'string' ||
    !row.reason.trim() ||
    !Number.isFinite(Date.parse(row.occurred_at))
  ) {
    throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
  }
  return {
    auditId: row.audit_id,
    lineId: scope.lineId,
    tenantId: scope.tenantId,
    previousStaffProfileId: row.previous_staff_profile_id,
    assignedStaffProfileId: row.assigned_staff_profile_id,
    changedByUserId: row.changed_by_user_id,
    reason: row.reason,
    occurredAt: row.occurred_at,
  };
}

async function currentGeneration(
  client: PostgresClient,
  scope: QueryScope,
  lock: boolean,
): Promise<WhatsAppCompanyLine> {
  const result = await client.query<IdentityRow>(
    `SELECT generation, lifecycle, e164_phone_number, provider_account_reference,
      evidence_source_kind, evidence_source_reference,
      to_char(identity_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS identity_observed_at,
      to_char(verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS verified_at
      ,verified_by_user_id,verification_reference
      FROM leaf_whatsapp_company.identity_generations
      WHERE tenant_id=$1 AND line_id=$2 AND lifecycle <> 'retired'
      ORDER BY generation DESC LIMIT 2${lock ? ' FOR UPDATE' : ''}`,
    [scope.tenantId, scope.lineId],
  );
  if (result.rows.length !== 1) {
    throw new WhatsAppCompanyLineError('COMPANY_LINE_GENERATION_NOT_FOUND');
  }
  return mapGeneration(scope, result.rows[0]);
}

async function requireLineRow(
  client: PostgresClient,
  scope: QueryScope,
  lock = false,
): Promise<void> {
  const result = await client.query<{ line_id: string }>(
    `SELECT line_id FROM leaf_whatsapp_company.lines
      WHERE tenant_id=$1 AND line_id=$2${lock ? ' FOR UPDATE' : ''}`,
    [scope.tenantId, scope.lineId],
  );
  if (result.rows.length !== 1) throw new WhatsAppCompanyLineError('COMPANY_LINE_NOT_FOUND');
}

export class WhatsAppCompanyLineStore {
  constructor(private readonly pool: PostgresPool) {}

  async inventoryLegacySources(
    tenantId: string,
  ): ReturnType<typeof inventoryLegacyWhatsAppSources> {
    return inventoryLegacyWhatsAppSources(this.pool, tenantId);
  }

  private async transaction<T>(run: (client: PostgresClient) => Promise<T>): Promise<T> {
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
      } catch (rollbackError) {
        discard = true;
        throw new PostgresTransactionRollbackError(
          'WhatsApp company-line transaction and rollback both failed',
          error,
          rollbackError,
        );
      }
      throw error;
    } finally {
      client.release(discard);
    }
  }

  async createLine(input: CreateCompanyLineInput): Promise<PendingWhatsAppCompanyLine> {
    const line = createPendingWhatsAppCompanyLine(input);
    if (
      typeof input.createdByUserId !== 'string' ||
      input.createdByUserId.length === 0 ||
      input.createdByUserId.trim() !== input.createdByUserId ||
      (input.displayName !== undefined &&
        (input.displayName.trim() !== input.displayName || input.displayName.length === 0))
    ) {
      throw new WhatsAppCompanyLineError(
        input.displayName === undefined ? 'INVALID_AUDIT_RECORD' : 'INVALID_DISPLAY_NAME',
      );
    }
    await this.transaction(async (client) => {
      await client.query(
        `INSERT INTO leaf_whatsapp_company.lines
          (tenant_id,line_id,display_name,created_by_user_id,number_type)
          VALUES ($1,$2,$3,$4,'company')`,
        [input.tenantId, input.lineId, input.displayName ?? null, input.createdByUserId],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.identity_generations
          (tenant_id,line_id,generation,lifecycle)
          VALUES ($1,$2,$3,'pending_verification')`,
        [line.tenantId, line.lineId, line.identityGeneration],
      );
    });
    return line;
  }

  async recordAdminAuditEvent(input: CompanyLineAdminAuditEvent): Promise<void> {
    requireTenantId(input.tenantId);
    requireAudit(input);
    if (
      !/^[a-z][a-z0-9_.-]{2,127}$/.test(input.action) ||
      typeof input.resourceId !== 'string' ||
      input.resourceId.length === 0 ||
      input.resourceId.trim() !== input.resourceId
    ) {
      throw new WhatsAppCompanyLineError('INVALID_AUDIT_RECORD');
    }
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `INSERT INTO leaf_whatsapp_company.admin_audit_events
          (tenant_id,audit_id,action,resource_id,changed_by_user_id,reason,occurred_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id,audit_id) DO NOTHING`,
        [
          input.tenantId,
          input.auditId,
          input.action,
          input.resourceId,
          input.changedByUserId,
          input.reason,
          input.occurredAt,
        ],
      );
      if (result.rowCount !== 1) throw new WhatsAppCompanyLineError('DUPLICATE_AUDIT_ID');
    } finally {
      client.release();
    }
  }

  async getLine(tenantId: string, lineId: string): Promise<WhatsAppCompanyLineSummary | null> {
    requireTenantId(tenantId);
    requireLineId(lineId);
    const result = await this.pool.connect();
    try {
      const rows = await result.query<LineRow>(
        `${lineSelect}
          WHERE l.tenant_id=$1 AND l.line_id=$2 AND g.lifecycle <> 'retired'
          ORDER BY g.generation DESC LIMIT 2`,
        [tenantId, lineId],
      );
      if (rows.rows.length === 0) return null;
      if (rows.rows.length !== 1) {
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      }
      return this.summary(rows.rows[0]);
    } finally {
      result.release();
    }
  }

  /** Resolve a provider account only when its current phone generation is verified and active. */
  async resolveActiveProviderAccount(
    tenantId: string,
    providerAccountReference: string,
  ): Promise<WhatsAppCompanyLineDataScope | null> {
    requireTenantId(tenantId);
    if (
      typeof providerAccountReference !== 'string' ||
      providerAccountReference.length === 0 ||
      providerAccountReference.trim() !== providerAccountReference
    ) {
      throw new WhatsAppCompanyLineError('PROVIDER_ACCOUNT_REFERENCE_INVALID');
    }
    const client = await this.pool.connect();
    try {
      const result = await client.query<IdentityRow & { tenant_id: string; line_id: string }>(
        `SELECT tenant_id,line_id,generation,lifecycle,e164_phone_number,
          provider_account_reference,evidence_source_kind,evidence_source_reference,
          to_char(identity_observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS identity_observed_at,
          to_char(verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS verified_at,
          verified_by_user_id,verification_reference
         FROM leaf_whatsapp_company.identity_generations
         WHERE tenant_id=$1 AND provider_account_reference=$2 AND lifecycle='active'
         ORDER BY line_id,generation LIMIT 2`,
        [tenantId, providerAccountReference],
      );
      if (result.rows.length === 0) return null;
      if (result.rows.length !== 1) throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      const row = result.rows[0];
      const line = mapGeneration({ tenantId: row.tenant_id, lineId: row.line_id }, row);
      if (line.lifecycle !== 'active' || !line.phoneIdentity)
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      return {
        tenantId: line.tenantId,
        lineId: line.lineId,
        identityGeneration: line.identityGeneration,
        providerAccountReference: line.phoneIdentity.evidence.providerAccountReference,
      };
    } finally {
      client.release();
    }
  }

  async listLines(
    tenantId: string,
    suppliedClient?: PostgresClient,
  ): Promise<WhatsAppCompanyLineSummary[]> {
    requireTenantId(tenantId);
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const rows = await client.query<LineRow>(
        `${lineSelect}
          WHERE l.tenant_id=$1 AND g.lifecycle <> 'retired'
          ORDER BY l.created_at DESC,l.line_id`,
        [tenantId],
      );
      return rows.rows.map((row) => this.summary(row));
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  async listLinesByIds(
    tenantId: string,
    lineIds: readonly string[],
    suppliedClient?: PostgresClient,
  ): Promise<WhatsAppCompanyLineSummary[]> {
    requireTenantId(tenantId);
    if (!Array.isArray(lineIds) || lineIds.some((lineId) => !uuidPattern.test(lineId))) {
      throw new WhatsAppCompanyLineError('INVALID_LINE_ID');
    }
    if (lineIds.length === 0) return [];
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const rows = await client.query<LineRow>(
        `${lineSelect}
          WHERE l.tenant_id=$1 AND l.line_id=ANY($2::uuid[]) AND g.lifecycle <> 'retired'
          ORDER BY l.created_at DESC,l.line_id`,
        [tenantId, [...lineIds]],
      );
      return rows.rows.map((row) => this.summary(row));
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  async listDirectAssignedLines(
    tenantId: string,
    platformUserId: string,
    suppliedClient?: PostgresClient,
  ): Promise<WhatsAppCompanyLineSummary[]> {
    requireTenantId(tenantId);
    if (!platformUserId || platformUserId.trim() !== platformUserId) {
      throw new WhatsAppCompanyLineError('INVALID_PLATFORM_USER_ID');
    }
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const rows = await client.query<LineRow>(
        `${lineSelect}
          JOIN leaf_whatsapp_company.number_user_assignments assignment
            ON assignment.tenant_id=l.tenant_id AND assignment.line_id=l.line_id
          WHERE l.tenant_id=$1 AND assignment.user_id=$2 AND g.lifecycle='active'
            AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.identity_generations newer
              WHERE newer.tenant_id=g.tenant_id AND newer.line_id=g.line_id
                AND newer.generation>g.generation)
            AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users offboard
              WHERE offboard.tenant_id=l.tenant_id AND offboard.platform_user_id=$2)
          ORDER BY l.line_id,g.generation DESC`,
        [tenantId, platformUserId],
      );
      const mapped = rows.rows.map((row) => this.summary(row));
      if (new Set(mapped.map(({ line }) => line.lineId)).size !== mapped.length) {
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      }
      return mapped;
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  /** Current generation of every non-retired line assigned to this active user. */
  async listAssignedRegistrationLines(
    tenantId: string,
    platformUserId: string,
    suppliedClient?: PostgresClient,
  ): Promise<WhatsAppCompanyLineSummary[]> {
    requireTenantId(tenantId);
    if (!platformUserId || platformUserId.trim() !== platformUserId) {
      throw new WhatsAppCompanyLineError('INVALID_PLATFORM_USER_ID');
    }
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const rows = await client.query<LineRow>(
        `${lineSelect}
          JOIN leaf_whatsapp_company.number_user_assignments assignment
            ON assignment.tenant_id=l.tenant_id AND assignment.line_id=l.line_id
          WHERE l.tenant_id=$1 AND assignment.user_id=$2
            AND g.lifecycle IN ('pending_verification','active','disconnected')
            AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.identity_generations newer
              WHERE newer.tenant_id=g.tenant_id AND newer.line_id=g.line_id
                AND newer.generation>g.generation)
            AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users offboard
              WHERE offboard.tenant_id=l.tenant_id AND offboard.platform_user_id=$2)
          ORDER BY l.display_name NULLS LAST,l.line_id,g.generation DESC`,
        [tenantId, platformUserId],
      );
      const mapped = rows.rows.map((row) => this.summary(row));
      if (new Set(mapped.map(({ line }) => line.lineId)).size !== mapped.length) {
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      }
      return mapped;
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  async listAssignedLines(
    tenantId: string,
    platformUserId: string,
    suppliedClient?: PostgresClient,
  ): Promise<WhatsAppCompanyLineSummary[]> {
    requireTenantId(tenantId);
    if (
      typeof platformUserId !== 'string' ||
      platformUserId.length === 0 ||
      platformUserId.trim() !== platformUserId
    ) {
      throw new WhatsAppCompanyLineError('INVALID_PLATFORM_USER_ID');
    }
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const rows = await client.query<LineRow>(
        `${lineSelect}
          JOIN leaf_whatsapp_company.number_user_assignments user_assignment
            ON user_assignment.tenant_id=l.tenant_id AND user_assignment.line_id=l.line_id
          WHERE l.tenant_id=$1 AND g.lifecycle IN ('active','disconnected','pending_verification')
            AND user_assignment.user_id=$2
            AND EXISTS (
              SELECT 1 FROM leaf_whatsapp_company.project_lines p
              JOIN leaf_foundation.memberships member ON member.tenant_id=p.tenant_id
                AND member.group_id=p.group_id AND member.revoked_at IS NULL
              WHERE p.tenant_id=l.tenant_id AND p.line_id=l.line_id AND p.enabled
                AND member.river_user_id=$2
                AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users offboard
                  WHERE offboard.tenant_id=p.tenant_id AND offboard.platform_user_id=$2)
            )
          ORDER BY l.display_name NULLS LAST,l.line_id,g.generation DESC`,
        [tenantId, platformUserId],
      );
      const mapped = rows.rows.map((row) => this.summary(row));
      const seen = new Set<string>();
      for (const summary of mapped) {
        if (seen.has(summary.line.lineId))
          throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
        seen.add(summary.line.lineId);
      }
      return mapped;
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  /** Provider account references reserved by any verified company-phone generation. */
  async listCompanyProviderAccountReferences(tenantId: string): Promise<string[]> {
    requireTenantId(tenantId);
    const client = await this.pool.connect();
    try {
      const rows = await client.query<{ provider_account_reference: string }>(
        `SELECT DISTINCT generation.provider_account_reference
         FROM leaf_whatsapp_company.identity_generations generation
         JOIN leaf_whatsapp_company.lines line USING (tenant_id,line_id)
         WHERE generation.tenant_id=$1 AND line.number_type='company'
           AND generation.lifecycle IN ('active','disconnected','retired')
           AND generation.provider_account_reference IS NOT NULL
         UNION SELECT attempt.account_id::text AS provider_account_reference
           FROM leaf_whatsapp_company.line_enrollment_attempts attempt
           JOIN leaf_whatsapp_company.lines line USING (tenant_id,line_id)
           WHERE attempt.tenant_id=$1 AND line.number_type='company'
         ORDER BY provider_account_reference`,
        [tenantId],
      );
      return rows.rows.map((row) => {
        if (
          typeof row.provider_account_reference !== 'string' ||
          row.provider_account_reference.length === 0 ||
          row.provider_account_reference.trim() !== row.provider_account_reference
        )
          throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
        return row.provider_account_reference;
      });
    } finally {
      client.release();
    }
  }

  /** References reserved by any registration, so they cannot fall back to static personal bindings. */
  async listRegisteredProviderAccountReferences(tenantId: string): Promise<string[]> {
    requireTenantId(tenantId);
    const client = await this.pool.connect();
    try {
      const rows = await client.query<{ provider_account_reference: string }>(
        `SELECT DISTINCT generation.provider_account_reference
         FROM leaf_whatsapp_company.identity_generations generation
         WHERE generation.tenant_id=$1
           AND generation.lifecycle IN ('active','disconnected','retired')
           AND generation.provider_account_reference IS NOT NULL
         UNION SELECT attempt.account_id::text AS provider_account_reference
           FROM leaf_whatsapp_company.line_enrollment_attempts attempt
           WHERE attempt.tenant_id=$1
         ORDER BY provider_account_reference`,
        [tenantId],
      );
      const values = rows.rows.map((row) => row.provider_account_reference);
      if (
        values.some((value) => !value || value.trim() !== value) ||
        new Set(values).size !== values.length
      )
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      return values;
    } finally {
      client.release();
    }
  }

  async isCompanyProviderAccountReference(
    tenantId: string,
    providerAccountReference: string,
    suppliedClient?: PostgresClient,
  ): Promise<boolean> {
    requireTenantId(tenantId);
    if (
      typeof providerAccountReference !== 'string' ||
      providerAccountReference.length === 0 ||
      providerAccountReference.trim() !== providerAccountReference
    )
      throw new WhatsAppCompanyLineError('PROVIDER_ACCOUNT_REFERENCE_INVALID');
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const result = await client.query(
        `SELECT 1 FROM leaf_whatsapp_company.identity_generations generation
         JOIN leaf_whatsapp_company.lines line USING (tenant_id,line_id)
         WHERE generation.tenant_id=$1 AND generation.provider_account_reference=$2
           AND line.number_type='company'
           AND generation.lifecycle IN ('active','disconnected','retired')
         UNION SELECT 1 FROM leaf_whatsapp_company.line_enrollment_attempts attempt
           JOIN leaf_whatsapp_company.lines line USING (tenant_id,line_id)
           WHERE attempt.tenant_id=$1 AND attempt.account_id::text=$2
             AND line.number_type='company' LIMIT 1`,
        [tenantId, providerAccountReference],
      );
      return result.rows.length === 1;
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  async isRegisteredProviderAccountReference(
    tenantId: string,
    providerAccountReference: string,
    suppliedClient?: PostgresClient,
  ): Promise<boolean> {
    requireTenantId(tenantId);
    if (
      typeof providerAccountReference !== 'string' ||
      providerAccountReference.length === 0 ||
      providerAccountReference.trim() !== providerAccountReference
    )
      throw new WhatsAppCompanyLineError('PROVIDER_ACCOUNT_REFERENCE_INVALID');
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const result = await client.query(
        `SELECT 1 FROM leaf_whatsapp_company.identity_generations
         WHERE tenant_id=$1 AND provider_account_reference=$2
           AND lifecycle IN ('active','disconnected','retired')
         UNION SELECT 1 FROM leaf_whatsapp_company.line_enrollment_attempts
           WHERE tenant_id=$1 AND account_id::text=$2 LIMIT 1`,
        [tenantId, providerAccountReference],
      );
      return result.rows.length === 1;
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  async verifyIdentity(
    scope: QueryScope,
    evidence: VerifiedPhoneIdentityEvidence,
  ): Promise<IdentifiedWhatsAppCompanyLine> {
    requireTenantId(scope.tenantId);
    requireLineId(scope.lineId);
    if (evidence.verificationStatus !== 'verified') {
      throw new WhatsAppCompanyLineError(
        evidence.verificationStatus === 'ambiguous'
          ? 'IDENTITY_EVIDENCE_AMBIGUOUS'
          : 'IDENTITY_EVIDENCE_UNVERIFIED',
      );
    }
    return this.transaction(async (client) => {
      await requireLineRow(client, scope, true);
      const pending = await currentGeneration(client, scope, true);
      const verified = verifyWhatsAppCompanyLineIdentity(pending, evidence);
      await confirmCompanyEnrollmentEvidence(client, evidence);
      const result = await client.query(
        `UPDATE leaf_whatsapp_company.identity_generations
          SET lifecycle='active',e164_phone_number=$4,provider_account_reference=$5,
            evidence_source_kind=$6,evidence_source_reference=$7,identity_observed_at=$8,
            verified_at=$9,verified_by_user_id=$10,verification_reference=$11
          WHERE tenant_id=$1 AND line_id=$2 AND generation=$3 AND lifecycle='pending_verification'`,
        [
          scope.tenantId,
          scope.lineId,
          verified.identityGeneration,
          verified.phoneIdentity.e164PhoneNumber,
          verified.phoneIdentity.evidence.providerAccountReference,
          verified.phoneIdentity.evidence.sourceKind,
          verified.phoneIdentity.evidence.sourceReference,
          verified.phoneIdentity.evidence.observedAt,
          verified.phoneIdentity.evidence.verifiedAt,
          verified.phoneIdentity.evidence.verifiedByUserId,
          verified.phoneIdentity.evidence.verificationReference,
        ],
      );
      if (result.rowCount !== 1) throw new WhatsAppCompanyLineError('DATABASE_WRITE_CONFLICT');
      return verified;
    });
  }

  async disconnectLine(scope: QueryScope): Promise<IdentifiedWhatsAppCompanyLine> {
    requireTenantId(scope.tenantId);
    requireLineId(scope.lineId);
    return this.transaction(async (client) => {
      await requireLineRow(client, scope, true);
      const line = await currentGeneration(client, scope, true);
      const disconnected = disconnectWhatsAppCompanyLine(line);
      const result = await client.query(
        `UPDATE leaf_whatsapp_company.identity_generations SET lifecycle='disconnected'
          WHERE tenant_id=$1 AND line_id=$2 AND generation=$3 AND lifecycle='active'`,
        [scope.tenantId, scope.lineId, disconnected.identityGeneration],
      );
      if (result.rowCount !== 1) throw new WhatsAppCompanyLineError('DATABASE_WRITE_CONFLICT');
      return disconnected;
    });
  }

  async reconnectLine(
    scope: QueryScope,
    evidence: VerifiedPhoneIdentityEvidence,
  ): Promise<IdentifiedWhatsAppCompanyLine> {
    requireTenantId(scope.tenantId);
    requireLineId(scope.lineId);
    if (evidence.verificationStatus !== 'verified') {
      throw new WhatsAppCompanyLineError(
        evidence.verificationStatus === 'ambiguous'
          ? 'IDENTITY_EVIDENCE_AMBIGUOUS'
          : 'IDENTITY_EVIDENCE_UNVERIFIED',
      );
    }
    return this.transaction(async (client) => {
      await requireLineRow(client, scope, true);
      const current = await currentGeneration(client, scope, true);
      await assertCompanyEnrollmentEvidence(client, evidence);
      const connected = reconnectWhatsAppCompanyLine(current, evidence);
      const result = await client.query(
        `UPDATE leaf_whatsapp_company.identity_generations
          SET lifecycle='active',provider_account_reference=$4,evidence_source_kind=$5,
            evidence_source_reference=$6,identity_observed_at=$7,verified_at=$8,
            verified_by_user_id=$9,verification_reference=$10
          WHERE tenant_id=$1 AND line_id=$2 AND generation=$3 AND lifecycle='disconnected'
            AND e164_phone_number=$11`,
        [
          scope.tenantId,
          scope.lineId,
          connected.identityGeneration,
          connected.phoneIdentity.evidence.providerAccountReference,
          connected.phoneIdentity.evidence.sourceKind,
          connected.phoneIdentity.evidence.sourceReference,
          connected.phoneIdentity.evidence.observedAt,
          connected.phoneIdentity.evidence.verifiedAt,
          connected.phoneIdentity.evidence.verifiedByUserId,
          connected.phoneIdentity.evidence.verificationReference,
          connected.phoneIdentity.e164PhoneNumber,
        ],
      );
      if (result.rowCount !== 1) throw new WhatsAppCompanyLineError('DATABASE_WRITE_CONFLICT');
      return connected;
    });
  }

  async rollOverIdentity(
    scope: QueryScope,
    input: CompanyLineAuditInput,
  ): Promise<{
    readonly previousGeneration: IdentifiedWhatsAppCompanyLine;
    readonly nextGeneration: PendingWhatsAppCompanyLine;
  }> {
    requireTenantId(scope.tenantId);
    requireLineId(scope.lineId);
    requireAudit(input);
    return this.transaction(async (client) => {
      await requireLineRow(client, scope, true);
      const current = await currentGeneration(client, scope, true);
      const rolled = rollOverWhatsAppCompanyLineIdentity(current, input);
      const update = await client.query(
        `UPDATE leaf_whatsapp_company.identity_generations SET lifecycle='retired'
          WHERE tenant_id=$1 AND line_id=$2 AND generation=$3
            AND lifecycle IN ('active','disconnected')`,
        [scope.tenantId, scope.lineId, rolled.audit.previousGeneration],
      );
      if (update.rowCount !== 1) throw new WhatsAppCompanyLineError('DATABASE_WRITE_CONFLICT');
      await client.query(
        `INSERT INTO leaf_whatsapp_company.identity_generations
          (tenant_id,line_id,generation,lifecycle) VALUES ($1,$2,$3,'pending_verification')`,
        [scope.tenantId, scope.lineId, rolled.nextGeneration.identityGeneration],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.identity_generation_events
          (tenant_id,line_id,audit_id,previous_generation,next_generation,changed_by_user_id,reason,occurred_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          scope.tenantId,
          scope.lineId,
          rolled.audit.auditId,
          rolled.audit.previousGeneration,
          rolled.audit.nextGeneration,
          rolled.audit.changedByUserId,
          rolled.audit.reason,
          rolled.audit.occurredAt,
        ],
      );
      return {
        previousGeneration: rolled.previousGeneration,
        nextGeneration: rolled.nextGeneration,
      };
    });
  }

  async saveStaffProfile(input: SaveStaffProfileInput): Promise<StaffProfile> {
    requireTenantId(input.tenantId);
    requireAudit(input);
    if (
      typeof input.sourceReference !== 'string' ||
      input.sourceReference.length === 0 ||
      input.sourceReference.trim() !== input.sourceReference
    ) {
      throw new WhatsAppCompanyLineError('INVALID_SOURCE_PROVENANCE');
    }
    const profile = validateStaffProfile({
      tenantId: input.tenantId,
      staffProfileId: input.staffProfileId,
      displayName: input.displayName,
      status: input.status,
      ...(input.platformUserId == null ? {} : { platformUserId: input.platformUserId }),
    });
    return this.transaction(async (client) => {
      await lockStaffProfileMutations(client, input.tenantId);
      if (profile.platformUserId !== undefined) {
        const offboarded = await client.query<{ platform_user_id: string }>(
          `SELECT platform_user_id FROM leaf_whatsapp_company.offboarded_platform_users
            WHERE tenant_id=$1 AND platform_user_id=$2`,
          [input.tenantId, profile.platformUserId],
        );
        if (offboarded.rows.length > 0) {
          throw new WhatsAppCompanyLineError('PLATFORM_USER_OFFBOARDED');
        }
      }
      if (profile.status === 'inactive') {
        // Assignment mutations lock lines before staff profiles; keep the same lock order here.
        await client.query(
          `SELECT line_id FROM leaf_whatsapp_company.lines
            WHERE tenant_id=$1 ORDER BY line_id FOR UPDATE`,
          [input.tenantId],
        );
      }
      const previousResult = await client.query<StaffRow>(
        `SELECT tenant_id,staff_profile_id,display_name,platform_user_id,status
          FROM leaf_whatsapp_company.staff_profiles
          WHERE tenant_id=$1 AND staff_profile_id=$2 FOR UPDATE`,
        [input.tenantId, input.staffProfileId],
      );
      const previous =
        previousResult.rows.length === 0 ? undefined : mapStaff(previousResult.rows[0]);
      if (previousResult.rows.length > 1) {
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      }
      if (previous) {
        await client.query(
          `UPDATE leaf_whatsapp_company.staff_profiles
            SET display_name=$3,platform_user_id=$4,status=$5,updated_at=$6
            WHERE tenant_id=$1 AND staff_profile_id=$2`,
          [
            input.tenantId,
            input.staffProfileId,
            profile.displayName,
            profile.platformUserId ?? null,
            profile.status,
            input.occurredAt,
          ],
        );
      } else {
        await client.query(
          `INSERT INTO leaf_whatsapp_company.staff_profiles
            (tenant_id,staff_profile_id,display_name,platform_user_id,status,created_by_user_id,created_at,updated_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$7)`,
          [
            input.tenantId,
            input.staffProfileId,
            profile.displayName,
            profile.platformUserId ?? null,
            profile.status,
            input.changedByUserId,
            input.occurredAt,
          ],
        );
      }
      await client.query(
        `INSERT INTO leaf_whatsapp_company.staff_profile_events
          (tenant_id,staff_profile_id,audit_id,changed_by_user_id,reason,source_kind,source_reference,
            previous_display_name,display_name,previous_platform_user_id,platform_user_id,
            previous_status,status,occurred_at)
          VALUES ($1,$2,$3,$4,$5,'administrator',$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          input.tenantId,
          input.staffProfileId,
          input.auditId,
          input.changedByUserId,
          input.reason,
          input.sourceReference,
          previous?.displayName ?? null,
          profile.displayName,
          previous?.platformUserId ?? null,
          profile.platformUserId ?? null,
          previous?.status ?? null,
          profile.status,
          input.occurredAt,
        ],
      );
      if (profile.status === 'inactive' && previous?.status === 'active') {
        const assignments = await client.query<CurrentAssignmentRow>(
          `SELECT DISTINCT ON (line_id) line_id,sequence_number::text,
              assigned_staff_profile_id
            FROM leaf_whatsapp_company.line_assignment_events
            WHERE tenant_id=$1
            ORDER BY line_id,sequence_number DESC`,
          [input.tenantId],
        );
        for (const assignment of assignments.rows) {
          if (assignment.assigned_staff_profile_id !== input.staffProfileId) continue;
          if (
            !uuidPattern.test(assignment.line_id) ||
            !/^[1-9]\d*$/.test(assignment.sequence_number) ||
            BigInt(assignment.sequence_number) >= 9_223_372_036_854_775_807n
          ) {
            throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
          }
          await client.query(
            `INSERT INTO leaf_whatsapp_company.line_assignment_events
              (tenant_id,line_id,sequence_number,audit_id,previous_staff_profile_id,
                assigned_staff_profile_id,changed_by_user_id,reason,occurred_at)
              VALUES ($1,$2,$3,$4,$5,NULL,$6,$7,$8)`,
            [
              input.tenantId,
              assignment.line_id,
              (BigInt(assignment.sequence_number) + 1n).toString(),
              randomUUID(),
              input.staffProfileId,
              input.changedByUserId,
              input.reason,
              input.occurredAt,
            ],
          );
        }
      }
      return profile;
    });
  }

  async offboardPlatformUser(
    input: OffboardWhatsAppPlatformUserInput,
  ): Promise<OffboardWhatsAppPlatformUserResult> {
    requireTenantId(input.tenantId);
    if (
      typeof input.platformUserId !== 'string' ||
      input.platformUserId.length === 0 ||
      input.platformUserId.trim() !== input.platformUserId ||
      typeof input.changedByUserId !== 'string' ||
      input.changedByUserId.length === 0 ||
      input.changedByUserId.trim() !== input.changedByUserId ||
      typeof input.reason !== 'string' ||
      input.reason.length === 0 ||
      input.reason.trim() !== input.reason ||
      typeof input.occurredAt !== 'string' ||
      !Number.isFinite(Date.parse(input.occurredAt)) ||
      new Date(Date.parse(input.occurredAt)).toISOString() !== input.occurredAt
    ) {
      throw new WhatsAppCompanyLineError('INVALID_AUDIT_RECORD');
    }

    return this.transaction(async (client) => {
      await lockStaffProfileMutations(client, input.tenantId);
      await client.query(
        `INSERT INTO leaf_whatsapp_company.offboarded_platform_users
          (tenant_id,platform_user_id,audit_id,changed_by_user_id,reason,occurred_at)
          VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id,platform_user_id) DO NOTHING`,
        [
          input.tenantId,
          input.platformUserId,
          randomUUID(),
          input.changedByUserId,
          input.reason,
          input.occurredAt,
        ],
      );
      // Match the lock order used by line assignment and staff deactivation. An
      // assignment racing with offboarding either commits before this snapshot or
      // observes the inactive profile after this transaction commits.
      await client.query(
        `SELECT line_id FROM leaf_whatsapp_company.lines
          WHERE tenant_id=$1 ORDER BY line_id FOR UPDATE`,
        [input.tenantId],
      );
      const profilesResult = await client.query<StaffRow>(
        `SELECT tenant_id,staff_profile_id,display_name,platform_user_id,status
          FROM leaf_whatsapp_company.staff_profiles
          WHERE tenant_id=$1 AND platform_user_id=$2
          ORDER BY staff_profile_id FOR UPDATE`,
        [input.tenantId, input.platformUserId],
      );
      const profiles = profilesResult.rows.map(mapStaff);
      if (
        profiles.some(
          (profile) =>
            profile.tenantId !== input.tenantId || profile.platformUserId !== input.platformUserId,
        )
      ) {
        throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      }
      if (profiles.length === 0) {
        return { deactivatedProfiles: 0, unassignedLines: 0 };
      }

      const profileIds = profiles.map((profile) => profile.staffProfileId);
      const assignmentsResult = await client.query<CurrentAssignmentRow>(
        `SELECT current.line_id,current.sequence_number,current.assigned_staff_profile_id
          FROM (
            SELECT DISTINCT ON (line_id) line_id,sequence_number::text,
              assigned_staff_profile_id
            FROM leaf_whatsapp_company.line_assignment_events
            WHERE tenant_id=$1
            ORDER BY line_id,sequence_number DESC
          ) current
          WHERE current.assigned_staff_profile_id = ANY($2::uuid[])
          ORDER BY current.line_id`,
        [input.tenantId, profileIds],
      );
      const assignedProfiles = new Set(profileIds);
      const assignments = assignmentsResult.rows.filter((assignment) => {
        if (
          !uuidPattern.test(assignment.line_id) ||
          !/^[1-9]\d*$/.test(assignment.sequence_number) ||
          BigInt(assignment.sequence_number) >= 9_223_372_036_854_775_807n ||
          assignment.assigned_staff_profile_id === null ||
          !assignedProfiles.has(assignment.assigned_staff_profile_id)
        ) {
          throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
        }
        return true;
      });
      const profilesWithAssignments = new Set(
        assignments.map((assignment) => assignment.assigned_staff_profile_id),
      );
      let deactivatedProfiles = 0;

      for (const profile of profiles) {
        const isDeactivation = profile.status === 'active';
        const hasAssignments = profilesWithAssignments.has(profile.staffProfileId);
        if (!isDeactivation && !hasAssignments) continue;

        const auditId = randomUUID();
        if (isDeactivation) {
          const update = await client.query(
            `UPDATE leaf_whatsapp_company.staff_profiles
              SET status='inactive',updated_at=$3
              WHERE tenant_id=$1 AND staff_profile_id=$2 AND status='active'`,
            [input.tenantId, profile.staffProfileId, input.occurredAt],
          );
          if (update.rowCount !== 1) {
            throw new WhatsAppCompanyLineError('DATABASE_WRITE_CONFLICT');
          }
          await client.query(
            `INSERT INTO leaf_whatsapp_company.staff_profile_events
              (tenant_id,staff_profile_id,audit_id,changed_by_user_id,reason,source_kind,source_reference,
                previous_display_name,display_name,previous_platform_user_id,platform_user_id,
                previous_status,status,occurred_at)
              VALUES ($1,$2,$3,$4,$5,'administrator',$6,$7,$7,$8,$8,'active','inactive',$9)`,
            [
              input.tenantId,
              profile.staffProfileId,
              auditId,
              input.changedByUserId,
              input.reason,
              `platform-user-deletion:${input.platformUserId}`,
              profile.displayName,
              profile.platformUserId,
              input.occurredAt,
            ],
          );
          deactivatedProfiles += 1;
        }

        await client.query(
          `INSERT INTO leaf_whatsapp_company.admin_audit_events
            (tenant_id,audit_id,action,resource_id,changed_by_user_id,reason,occurred_at)
            VALUES ($1,$2,'staff.offboard',$3,$4,$5,$6)`,
          [
            input.tenantId,
            auditId,
            profile.staffProfileId,
            input.changedByUserId,
            input.reason,
            input.occurredAt,
          ],
        );
      }

      for (const assignment of assignments) {
        const profileId = assignment.assigned_staff_profile_id;
        if (profileId === null) {
          throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
        }
        await client.query(
          `INSERT INTO leaf_whatsapp_company.line_assignment_events
            (tenant_id,line_id,sequence_number,audit_id,previous_staff_profile_id,
              assigned_staff_profile_id,changed_by_user_id,reason,occurred_at)
            VALUES ($1,$2,$3,$4,$5,NULL,$6,$7,$8)`,
          [
            input.tenantId,
            assignment.line_id,
            (BigInt(assignment.sequence_number) + 1n).toString(),
            randomUUID(),
            profileId,
            input.changedByUserId,
            input.reason,
            input.occurredAt,
          ],
        );
      }

      return {
        deactivatedProfiles,
        unassignedLines: assignments.length,
      };
    });
  }

  async listStaffProfiles(tenantId: string): Promise<StaffProfile[]> {
    requireTenantId(tenantId);
    const client = await this.pool.connect();
    try {
      const result = await client.query<StaffRow>(
        `SELECT tenant_id,staff_profile_id,display_name,platform_user_id,status
          FROM leaf_whatsapp_company.staff_profiles WHERE tenant_id=$1
          ORDER BY status,display_name,staff_profile_id`,
        [tenantId],
      );
      return result.rows.map(mapStaff);
    } finally {
      client.release();
    }
  }

  async assignLine(
    input: QueryScope &
      CompanyLineAuditInput & {
        readonly assignedStaffProfileId: string | null;
      },
  ): Promise<LineAssignmentEvent> {
    requireTenantId(input.tenantId);
    requireLineId(input.lineId);
    requireAudit(input);
    return this.transaction(async (client) => {
      await requireLineRow(client, input, true);
      const line = await currentGeneration(client, input, true);
      // Administrator ownership may be assigned before phone identity is verified so the intended
      // user can receive the first pairing QR. This relationship grants no message data access.
      const historyResult = await client.query<AssignmentRow>(
        `SELECT sequence_number::text,audit_id,previous_staff_profile_id,assigned_staff_profile_id,
          changed_by_user_id,reason,
          to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at
          FROM leaf_whatsapp_company.line_assignment_events
          WHERE tenant_id=$1 AND line_id=$2 ORDER BY sequence_number`,
        [input.tenantId, input.lineId],
      );
      const history = historyResult.rows.map((row, index) => {
        if (
          !/^[1-9]\d*$/.test(row.sequence_number) ||
          BigInt(row.sequence_number) !== BigInt(index + 1)
        ) {
          throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
        }
        return mapAssignment(input, row);
      });
      let profiles: StaffProfile[] = [];
      if (input.assignedStaffProfileId !== null) {
        if (!uuidPattern.test(input.assignedStaffProfileId)) {
          throw new WhatsAppCompanyLineError('INVALID_STAFF_PROFILE_ID');
        }
        const profileResult = await client.query<StaffRow>(
          `SELECT tenant_id,staff_profile_id,display_name,platform_user_id,status
            FROM leaf_whatsapp_company.staff_profiles
            WHERE tenant_id=$1 AND staff_profile_id=$2 FOR UPDATE`,
          [input.tenantId, input.assignedStaffProfileId],
        );
        profiles = profileResult.rows.map(mapStaff);
      }
      const { assignmentHistory } = recordWhatsAppLineAssignment(line, history, profiles, input);
      const event = assignmentHistory[assignmentHistory.length - 1];
      if (!event) throw new WhatsAppCompanyLineError('DATABASE_RECORD_INVALID');
      await client.query(
        `INSERT INTO leaf_whatsapp_company.line_assignment_events
          (tenant_id,line_id,sequence_number,audit_id,previous_staff_profile_id,
            assigned_staff_profile_id,changed_by_user_id,reason,occurred_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          input.tenantId,
          input.lineId,
          history.length + 1,
          event.auditId,
          event.previousStaffProfileId,
          event.assignedStaffProfileId,
          event.changedByUserId,
          event.reason,
          event.occurredAt,
        ],
      );
      return event;
    });
  }

  private summary(row: LineRow): WhatsAppCompanyLineSummary {
    return {
      line: mapGeneration({ tenantId: row.tenant_id, lineId: row.line_id }, row),
      ...(row.display_name === null ? {} : { displayName: row.display_name }),
      createdByUserId: row.created_by_user_id,
      createdAt: row.created_at,
    };
  }
}
