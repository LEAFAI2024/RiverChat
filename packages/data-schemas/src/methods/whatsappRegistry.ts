import type {
  WhatsAppCompanyPolicyClient,
  WhatsAppCompanyPolicyPool,
} from './whatsappCompanyPolicy';
import { WhatsAppCompanyPolicyRollbackError } from './whatsappCompanyPolicy';

export interface WhatsAppCompanyRecord {
  readonly companyId: string;
  readonly name: string;
  readonly revision: number;
  readonly numberIds: readonly string[];
}

export interface WhatsAppProjectCompanyLink {
  readonly groupId: string;
  readonly companyId: string;
  readonly enabled: boolean;
  readonly revision: number;
}

export interface WhatsAppCompanyNumberLink {
  readonly companyId: string;
  readonly lineId: string;
  readonly enabled: boolean;
  readonly revision: number;
}

export interface WhatsAppProjectRecord {
  readonly groupId: string;
  readonly name: string;
  readonly sourceScope: 'membership_observation' | 'authoritative_directory';
  readonly firstObservedAt: string;
  readonly lastObservedAt: string;
  readonly activeMemberCount: number;
  readonly memberUserIds: readonly string[];
}

/** A verified, tenant-scoped bridge between a RiverChat User and its LEAF identity. */
export interface WhatsAppTenantPlatformIdentity {
  readonly riverUserId: string;
  readonly leafUserId: string;
  readonly displayName: string;
}

export interface WhatsAppTenantPlatformIdentityBinding {
  readonly riverUserId: string;
  readonly leafUserId: string;
}

export interface WhatsAppNumberUserAssignment {
  readonly lineId: string;
  readonly userId: string | null;
  readonly revision: number;
}

export interface WhatsAppNumberUserAssignmentWrite {
  readonly tenantId: string;
  readonly lineId: string;
  readonly userId: string | null;
  readonly expectedRevision: number;
  readonly auditId: string;
  readonly actorUserId: string;
  readonly reason: string;
}

export type WhatsAppNumberType = 'private' | 'company';

export interface WhatsAppNumberTypeWrite {
  readonly tenantId: string;
  readonly lineId: string;
  readonly numberType: WhatsAppNumberType;
  readonly expectedRevision: number;
  readonly auditId: string;
  readonly actorUserId: string;
  readonly reason: string;
}

export interface WhatsAppCompanyLinkWrite {
  readonly tenantId: string;
  readonly companyId: string;
  readonly lineId: string;
  readonly enabled: boolean;
  readonly expectedRevision: number;
  readonly auditId: string;
  readonly actorUserId: string;
  readonly reason: string;
}

export interface WhatsAppProjectCompanyWrite {
  readonly tenantId: string;
  readonly groupId: string;
  readonly companyId: string;
  readonly enabled: boolean;
  readonly expectedRevision: number;
  readonly auditId: string;
  readonly actorUserId: string;
  readonly reason: string;
}

export interface WhatsAppCompanyWrite {
  readonly tenantId: string;
  readonly companyId: string;
  readonly name: string;
  readonly expectedRevision: number;
  readonly auditId: string;
  readonly actorUserId: string;
  readonly reason: string;
}

export interface WhatsAppCompanyCreate {
  readonly tenantId: string;
  readonly companyId: string;
  readonly name: string;
  readonly auditId: string;
  readonly actorUserId: string;
  readonly reason: string;
}

export type WhatsAppRegistryErrorCode =
  | 'WHATSAPP_REGISTRY_INVALID'
  | 'WHATSAPP_REGISTRY_NOT_FOUND'
  | 'WHATSAPP_REGISTRY_CONFLICT'
  | 'WHATSAPP_REGISTRY_RECORD_INVALID'
  | 'WHATSAPP_REGISTRY_IDENTITY_AMBIGUOUS';

export class WhatsAppRegistryError extends Error {
  constructor(readonly code: WhatsAppRegistryErrorCode) {
    super(code);
    this.name = 'WhatsAppRegistryError';
  }
}

export interface WhatsAppNumberName {
  readonly lineId: string;
  /** Null documents an existing number registered without a display name. */
  readonly displayName: string | null;
  readonly revision: number;
}

export interface WhatsAppNumberNameWrite {
  readonly tenantId: string;
  readonly lineId: string;
  readonly displayName: string;
  readonly expectedRevision: number;
  readonly auditId: string;
  readonly actorUserId: string;
  readonly reason: string;
}

export class WhatsAppNumberNameError extends Error {
  constructor(
    readonly code:
      | 'COMPANY_LINE_NOT_FOUND'
      | 'DATABASE_WRITE_CONFLICT'
      | 'NUMBER_NAME_INVALID'
      | 'NUMBER_NAME_RECORD_INVALID'
      | 'NUMBER_NAME_AUDIT_INVALID',
  ) {
    super(code);
    this.name = 'WhatsAppNumberNameError';
  }
}

function numberName(
  lineId: string,
  rows: readonly { display_name: string | null; display_name_revision: number }[],
): WhatsAppNumberName {
  if (rows.length === 0) throw new WhatsAppNumberNameError('COMPANY_LINE_NOT_FOUND');
  const row = rows[0];
  if (
    rows.length !== 1 ||
    (row.display_name !== null &&
      (!validText(row.display_name, 200) || row.display_name.includes('\0'))) ||
    !Number.isInteger(row.display_name_revision) ||
    row.display_name_revision < 1 ||
    row.display_name_revision > 2147483647
  ) {
    throw new WhatsAppNumberNameError('NUMBER_NAME_RECORD_INVALID');
  }
  return { lineId, displayName: row.display_name, revision: row.display_name_revision };
}

export const WHATSAPP_COMPANY_REGISTRY_SCHEMA = [
  `ALTER TABLE leaf_whatsapp_company.lines
    ADD COLUMN IF NOT EXISTS number_type text`,
  `UPDATE leaf_whatsapp_company.lines SET number_type='company' WHERE number_type IS NULL`,
  `ALTER TABLE leaf_whatsapp_company.lines
    ALTER COLUMN number_type DROP DEFAULT, ALTER COLUMN number_type SET NOT NULL`,
  `DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='whatsapp_number_type_valid'
      AND conrelid='leaf_whatsapp_company.lines'::regclass) THEN
      ALTER TABLE leaf_whatsapp_company.lines ADD CONSTRAINT whatsapp_number_type_valid
        CHECK (number_type IN ('private','company'));
    END IF;
  END $$`,
  `ALTER TABLE leaf_whatsapp_company.lines
    ADD COLUMN IF NOT EXISTS number_type_revision integer NOT NULL DEFAULT 0
      CHECK (number_type_revision >= 0)`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.number_type_events (
    tenant_id text NOT NULL,
    audit_id uuid NOT NULL,
    line_id uuid NOT NULL,
    previous_number_type text CHECK (previous_number_type IN ('private','company')),
    number_type text NOT NULL CHECK (number_type IN ('private','company')),
    revision integer NOT NULL CHECK (revision > 0),
    PRIMARY KEY (tenant_id,audit_id),
    FOREIGN KEY (tenant_id,audit_id)
      REFERENCES leaf_whatsapp_company.admin_audit_events (tenant_id,audit_id) ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id,line_id)
      REFERENCES leaf_whatsapp_company.lines (tenant_id,line_id) ON DELETE RESTRICT
  )`,
  `ALTER TABLE leaf_whatsapp_company.lines
    ADD COLUMN IF NOT EXISTS display_name_revision integer NOT NULL DEFAULT 1
      CHECK (display_name_revision > 0)`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.line_display_name_events (
    tenant_id text NOT NULL,
    audit_id uuid NOT NULL,
    line_id uuid NOT NULL,
    previous_display_name text,
    display_name text NOT NULL CHECK (length(btrim(display_name)) > 0),
    revision integer NOT NULL CHECK (revision > 1),
    PRIMARY KEY (tenant_id, audit_id),
    FOREIGN KEY (tenant_id, audit_id)
      REFERENCES leaf_whatsapp_company.admin_audit_events (tenant_id, audit_id) ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id, line_id)
      REFERENCES leaf_whatsapp_company.lines (tenant_id, line_id) ON DELETE RESTRICT
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.companies (
    tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) > 0),
    company_id uuid NOT NULL,
    name text NOT NULL CHECK (length(btrim(name)) > 0),
    revision integer NOT NULL CHECK (revision > 0),
    created_by_user_id text NOT NULL CHECK (length(btrim(created_by_user_id)) > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id, company_id)
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.company_numbers (
    tenant_id text NOT NULL,
    company_id uuid NOT NULL,
    line_id uuid NOT NULL,
    enabled boolean NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    PRIMARY KEY (tenant_id, company_id, line_id),
    FOREIGN KEY (tenant_id, company_id)
      REFERENCES leaf_whatsapp_company.companies (tenant_id, company_id) ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id, line_id)
      REFERENCES leaf_whatsapp_company.lines (tenant_id, line_id) ON DELETE RESTRICT
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.project_companies (
    tenant_id text NOT NULL,
    group_id text NOT NULL CHECK (length(btrim(group_id)) > 0),
    company_id uuid NOT NULL,
    enabled boolean NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    PRIMARY KEY (tenant_id, group_id, company_id),
    FOREIGN KEY (tenant_id, company_id)
      REFERENCES leaf_whatsapp_company.companies (tenant_id, company_id) ON DELETE RESTRICT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_company_project_active_company
    ON leaf_whatsapp_company.project_companies (tenant_id, group_id) WHERE enabled`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.registry_events (
    tenant_id text NOT NULL,
    audit_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('company', 'company_number', 'project_company')),
    company_id uuid NOT NULL,
    line_id uuid,
    group_id text,
    previous_state jsonb,
    next_state jsonb NOT NULL,
    PRIMARY KEY (tenant_id, audit_id),
    FOREIGN KEY (tenant_id, audit_id)
      REFERENCES leaf_whatsapp_company.admin_audit_events (tenant_id, audit_id) ON DELETE RESTRICT,
    CHECK ((kind = 'company' AND line_id IS NULL AND group_id IS NULL)
      OR (kind = 'company_number' AND line_id IS NOT NULL AND group_id IS NULL)
      OR (kind = 'project_company' AND line_id IS NULL AND group_id IS NOT NULL))
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.number_user_assignments (
    tenant_id text NOT NULL,
    line_id uuid NOT NULL,
    user_id text CHECK (user_id IS NULL OR length(btrim(user_id)) > 0),
    revision integer NOT NULL CHECK (revision > 0),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (tenant_id,line_id),
    FOREIGN KEY (tenant_id,line_id)
      REFERENCES leaf_whatsapp_company.lines (tenant_id,line_id) ON DELETE RESTRICT
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.number_user_assignment_events (
    tenant_id text NOT NULL,
    audit_id uuid NOT NULL,
    line_id uuid NOT NULL,
    previous_user_id text,
    user_id text,
    revision integer NOT NULL CHECK (revision > 0),
    PRIMARY KEY (tenant_id,audit_id),
    FOREIGN KEY (tenant_id,audit_id)
      REFERENCES leaf_whatsapp_company.admin_audit_events (tenant_id,audit_id) ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id,line_id)
      REFERENCES leaf_whatsapp_company.lines (tenant_id,line_id) ON DELETE RESTRICT
  )`,
] as const;

const uuidPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const validText = (value: string, max = 256): boolean =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;

function validateAudit(input: {
  tenantId: string;
  auditId: string;
  actorUserId: string;
  reason: string;
}): void {
  if (
    !validText(input.tenantId) ||
    !uuidPattern.test(input.auditId) ||
    !validText(input.actorUserId) ||
    !validText(input.reason, 2000)
  ) {
    throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
  }
}

function validateRevision(revision: number): void {
  if (!Number.isSafeInteger(revision) || revision < 0 || revision >= 2147483647) {
    throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
  }
}

export class WhatsAppRegistryStore {
  constructor(private readonly pool: WhatsAppCompanyPolicyPool) {}

  /** Current classified type and active holder, read under the line row's lock. */
  async getConnectionAccess(
    tenantId: string,
    lineId: string,
    client: WhatsAppCompanyPolicyClient,
  ): Promise<{ numberType: WhatsAppNumberType; holderUserId: string | null }> {
    if (!validText(tenantId) || !uuidPattern.test(lineId))
      throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    const result = await client.query<{
      number_type: WhatsAppNumberType;
      user_id: string | null;
    }>(
      `SELECT l.number_type,
        CASE WHEN offboard.platform_user_id IS NULL THEN assignment.user_id ELSE NULL END AS user_id
       FROM leaf_whatsapp_company.lines l
       LEFT JOIN leaf_whatsapp_company.number_user_assignments assignment
         ON assignment.tenant_id=l.tenant_id AND assignment.line_id=l.line_id
       LEFT JOIN leaf_whatsapp_company.offboarded_platform_users offboard
         ON offboard.tenant_id=assignment.tenant_id AND offboard.platform_user_id=assignment.user_id
       WHERE l.tenant_id=$1 AND l.line_id=$2 FOR SHARE OF l`,
      [tenantId, lineId],
    );
    if (result.rows.length !== 1) throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_NOT_FOUND');
    const row = result.rows[0];
    if (
      !['private', 'company'].includes(row.number_type) ||
      (row.user_id !== null && !validText(row.user_id))
    )
      throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_RECORD_INVALID');
    return { numberType: row.number_type, holderUserId: row.user_id };
  }

  async listConnectionAccess(
    tenantId: string,
    lineIds: readonly string[],
    suppliedClient?: WhatsAppCompanyPolicyClient,
  ): Promise<
    Array<{ lineId: string; numberType: WhatsAppNumberType; holderUserId: string | null }>
  > {
    if (
      !validText(tenantId) ||
      !Array.isArray(lineIds) ||
      lineIds.some((lineId) => !uuidPattern.test(lineId)) ||
      new Set(lineIds).size !== lineIds.length
    )
      throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    if (lineIds.length === 0) return [];
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const result = await client.query<{
        line_id: string;
        number_type: WhatsAppNumberType;
        user_id: string | null;
      }>(
        `SELECT l.line_id::text AS line_id,l.number_type,
          CASE WHEN offboard.platform_user_id IS NULL THEN assignment.user_id ELSE NULL END AS user_id
         FROM leaf_whatsapp_company.lines l
         LEFT JOIN leaf_whatsapp_company.number_user_assignments assignment
           ON assignment.tenant_id=l.tenant_id AND assignment.line_id=l.line_id
         LEFT JOIN leaf_whatsapp_company.offboarded_platform_users offboard
           ON offboard.tenant_id=assignment.tenant_id AND offboard.platform_user_id=assignment.user_id
         WHERE l.tenant_id=$1 AND l.line_id=ANY($2::uuid[])`,
        [tenantId, [...lineIds]],
      );
      if (
        result.rows.length !== lineIds.length ||
        result.rows.some(
          (row) =>
            !uuidPattern.test(row.line_id) ||
            !['private', 'company'].includes(row.number_type) ||
            (row.user_id !== null && !validText(row.user_id)),
        )
      )
        throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_RECORD_INVALID');
      return result.rows.map((row) => ({
        lineId: row.line_id,
        numberType: row.number_type,
        holderUserId: row.user_id,
      }));
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  async getNumberType(
    tenantId: string,
    lineId: string,
    suppliedClient?: WhatsAppCompanyPolicyClient,
  ): Promise<{
    lineId: string;
    numberType: WhatsAppNumberType;
    revision: number;
    hasActiveUser: boolean;
  }> {
    if (!validText(tenantId) || !uuidPattern.test(lineId))
      throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const result = await client.query<{
        number_type: WhatsAppNumberType;
        number_type_revision: number;
        has_active_user: boolean;
      }>(
        `SELECT l.number_type,l.number_type_revision,EXISTS (
           SELECT 1 FROM leaf_whatsapp_company.number_user_assignments assignment
           WHERE assignment.tenant_id=l.tenant_id AND assignment.line_id=l.line_id
             AND assignment.user_id IS NOT NULL
             AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users offboard
               WHERE offboard.tenant_id=assignment.tenant_id
                 AND offboard.platform_user_id=assignment.user_id)
         ) AS has_active_user
         FROM leaf_whatsapp_company.lines l WHERE l.tenant_id=$1 AND l.line_id=$2`,
        [tenantId, lineId],
      );
      if (result.rows.length === 0) throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_NOT_FOUND');
      const row = result.rows[0];
      if (
        result.rows.length !== 1 ||
        !['private', 'company'].includes(row.number_type) ||
        typeof row.has_active_user !== 'boolean' ||
        !Number.isInteger(row.number_type_revision) ||
        row.number_type_revision < 0 ||
        row.number_type_revision > 2147483646
      )
        throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_RECORD_INVALID');
      return {
        lineId,
        numberType: row.number_type,
        revision: row.number_type_revision,
        hasActiveUser: row.has_active_user,
      };
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  async getNumberName(tenantId: string, lineId: string): Promise<WhatsAppNumberName> {
    if (!validText(tenantId) || !uuidPattern.test(lineId))
      throw new WhatsAppNumberNameError('NUMBER_NAME_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        display_name: string | null;
        display_name_revision: number;
      }>(
        `SELECT display_name,display_name_revision FROM leaf_whatsapp_company.lines
         WHERE tenant_id=$1 AND line_id=$2`,
        [tenantId, lineId],
      );
      return numberName(lineId, result.rows);
    } finally {
      client.release();
    }
  }

  async updateNumberName(input: WhatsAppNumberNameWrite): Promise<WhatsAppNumberName> {
    if (
      !validText(input.tenantId) ||
      !uuidPattern.test(input.lineId) ||
      !validText(input.displayName) ||
      input.displayName.length > 200 ||
      input.displayName.includes('\0') ||
      !Number.isInteger(input.expectedRevision) ||
      input.expectedRevision < 1 ||
      input.expectedRevision >= 2147483647 ||
      !uuidPattern.test(input.auditId) ||
      !validText(input.actorUserId) ||
      !validText(input.reason, 2000)
    ) {
      throw new WhatsAppNumberNameError('NUMBER_NAME_INVALID');
    }
    return this.transaction(async (client) => {
      const current = await client.query<{
        display_name: string | null;
        display_name_revision: number;
      }>(
        `SELECT display_name,display_name_revision FROM leaf_whatsapp_company.lines
         WHERE tenant_id=$1 AND line_id=$2 FOR UPDATE`,
        [input.tenantId, input.lineId],
      );
      const previous = numberName(input.lineId, current.rows);
      if (previous.revision !== input.expectedRevision)
        throw new WhatsAppNumberNameError('DATABASE_WRITE_CONFLICT');
      const revision = previous.revision + 1;
      const intent = await client.query<{
        action: string;
        resource_id: string;
        changed_by_user_id: string;
        reason: string;
      }>(
        `SELECT action,resource_id,changed_by_user_id,reason
         FROM leaf_whatsapp_company.admin_audit_events
         WHERE tenant_id=$1 AND audit_id=$2 FOR SHARE`,
        [input.tenantId, input.auditId],
      );
      const audit = intent.rows[0];
      if (
        intent.rows.length !== 1 ||
        audit.action !== 'line.display_name.rename' ||
        audit.resource_id !== input.lineId ||
        audit.changed_by_user_id !== input.actorUserId ||
        audit.reason !== input.reason
      ) {
        throw new WhatsAppNumberNameError('NUMBER_NAME_AUDIT_INVALID');
      }
      await client.query(
        `UPDATE leaf_whatsapp_company.lines SET display_name=$3,display_name_revision=$4
         WHERE tenant_id=$1 AND line_id=$2`,
        [input.tenantId, input.lineId, input.displayName, revision],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.line_display_name_events
          (tenant_id,audit_id,line_id,previous_display_name,display_name,revision)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          input.tenantId,
          input.auditId,
          input.lineId,
          previous.displayName,
          input.displayName,
          revision,
        ],
      );
      return { lineId: input.lineId, displayName: input.displayName, revision };
    });
  }

  async listTenantPlatformIdentities(tenantId: string): Promise<WhatsAppTenantPlatformIdentity[]> {
    if (!validText(tenantId)) throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        river_user_id: string;
        leaf_user_id: string;
        name: string;
      }>(
        `SELECT river_user_id,leaf_user_id,name
         FROM leaf_foundation.identities
         WHERE tenant_id=$1 AND verified_at IS NOT NULL
         ORDER BY name,river_user_id`,
        [tenantId],
      );
      return result.rows.map((row) => {
        if (
          !validText(row.river_user_id) ||
          !validText(row.leaf_user_id) ||
          !validText(row.name, 2000)
        ) {
          throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_RECORD_INVALID');
        }
        return {
          riverUserId: row.river_user_id,
          leafUserId: row.leaf_user_id,
          displayName: row.name,
        };
      });
    } finally {
      client.release();
    }
  }

  async getTenantPlatformIdentityBinding(
    tenantId: string,
    riverUserId: string,
  ): Promise<WhatsAppTenantPlatformIdentityBinding | null> {
    if (!validText(tenantId) || !validText(riverUserId))
      throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        river_user_id: string;
        leaf_user_id: string;
      }>(
        `SELECT river_user_id,leaf_user_id
         FROM leaf_foundation.identities
         WHERE tenant_id=$1 AND river_user_id=$2 AND verified_at IS NOT NULL`,
        [tenantId, riverUserId],
      );
      if (result.rows.length > 1)
        throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_IDENTITY_AMBIGUOUS');
      const row = result.rows[0];
      if (!row) return null;
      if (
        !validText(row.river_user_id) ||
        row.river_user_id !== riverUserId ||
        !validText(row.leaf_user_id)
      ) {
        throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_RECORD_INVALID');
      }
      return { riverUserId: row.river_user_id, leafUserId: row.leaf_user_id };
    } finally {
      client.release();
    }
  }

  async listProjects(tenantId: string): Promise<WhatsAppProjectRecord[]> {
    if (!validText(tenantId)) throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        group_id: string;
        source_name: string;
        source_scope: 'membership_observation' | 'authoritative_directory';
        first_observed_at: Date | string;
        last_observed_at: Date | string;
        active_member_count: number;
        active_member_user_ids: string[];
      }>(
        `SELECT p.group_id,p.source_name,p.source_scope,p.first_observed_at,p.last_observed_at,
          COUNT(DISTINCT m.river_user_id) FILTER (WHERE m.revoked_at IS NULL)::int AS active_member_count,
          COALESCE(ARRAY_AGG(DISTINCT m.river_user_id ORDER BY m.river_user_id)
            FILTER (WHERE m.revoked_at IS NULL), ARRAY[]::text[]) AS active_member_user_ids
         FROM leaf_foundation.projects p
         LEFT JOIN leaf_foundation.memberships m
           ON m.tenant_id=p.tenant_id AND m.group_id=p.group_id
         WHERE p.tenant_id=$1
         GROUP BY p.tenant_id,p.group_id
         ORDER BY p.source_name,p.group_id`,
        [tenantId],
      );
      return result.rows.map((row) => {
        const firstObservedAt =
          row.first_observed_at instanceof Date
            ? row.first_observed_at.toISOString()
            : new Date(row.first_observed_at).toISOString();
        const lastObservedAt =
          row.last_observed_at instanceof Date
            ? row.last_observed_at.toISOString()
            : new Date(row.last_observed_at).toISOString();
        if (
          !validText(row.group_id) ||
          typeof row.source_name !== 'string' ||
          row.source_name.length > 500 ||
          row.source_name.trim() !== row.source_name ||
          !['membership_observation', 'authoritative_directory'].includes(row.source_scope) ||
          !Number.isFinite(Date.parse(firstObservedAt)) ||
          !Number.isFinite(Date.parse(lastObservedAt)) ||
          !Number.isSafeInteger(row.active_member_count) ||
          row.active_member_count < 0 ||
          !Array.isArray(row.active_member_user_ids) ||
          row.active_member_count !== row.active_member_user_ids.length ||
          row.active_member_user_ids.some((userId) => !validText(userId))
        ) {
          throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_RECORD_INVALID');
        }
        return {
          groupId: row.group_id,
          name: row.source_name,
          sourceScope: row.source_scope,
          firstObservedAt,
          lastObservedAt,
          activeMemberCount: row.active_member_count,
          memberUserIds: row.active_member_user_ids,
        };
      });
    } finally {
      client.release();
    }
  }

  async listProjectCompanies(tenantId: string): Promise<WhatsAppProjectCompanyLink[]> {
    if (!validText(tenantId)) throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        group_id: string;
        company_id: string;
        enabled: boolean;
        revision: number;
      }>(
        `SELECT group_id,company_id,enabled,revision
         FROM leaf_whatsapp_company.project_companies WHERE tenant_id=$1
         ORDER BY group_id,company_id`,
        [tenantId],
      );
      return result.rows.map((row) => {
        if (
          !validText(row.group_id) ||
          !uuidPattern.test(row.company_id) ||
          typeof row.enabled !== 'boolean' ||
          !Number.isSafeInteger(row.revision) ||
          row.revision < 1
        ) {
          throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_RECORD_INVALID');
        }
        return {
          groupId: row.group_id,
          companyId: row.company_id,
          enabled: row.enabled,
          revision: row.revision,
        };
      });
    } finally {
      client.release();
    }
  }

  async listCompanyNumbers(tenantId: string): Promise<WhatsAppCompanyNumberLink[]> {
    if (!validText(tenantId)) throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        company_id: string;
        line_id: string;
        enabled: boolean;
        revision: number;
      }>(
        `SELECT company_id,line_id,enabled,revision
         FROM leaf_whatsapp_company.company_numbers WHERE tenant_id=$1
         ORDER BY company_id,line_id`,
        [tenantId],
      );
      return result.rows.map((row) => {
        if (
          !uuidPattern.test(row.company_id) ||
          !uuidPattern.test(row.line_id) ||
          typeof row.enabled !== 'boolean' ||
          !Number.isSafeInteger(row.revision) ||
          row.revision < 1
        ) {
          throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_RECORD_INVALID');
        }
        return {
          companyId: row.company_id,
          lineId: row.line_id,
          enabled: row.enabled,
          revision: row.revision,
        };
      });
    } finally {
      client.release();
    }
  }

  async listCompanies(tenantId: string): Promise<WhatsAppCompanyRecord[]> {
    if (!validText(tenantId)) throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        company_id: string;
        name: string;
        revision: number;
        number_ids: string[];
      }>(
        `SELECT c.company_id, c.name, c.revision,
          COALESCE(array_agg(n.line_id::text ORDER BY n.line_id::text)
            FILTER (WHERE n.enabled), ARRAY[]::text[]) AS number_ids
         FROM leaf_whatsapp_company.companies c
         LEFT JOIN leaf_whatsapp_company.company_numbers n
           ON n.tenant_id=c.tenant_id AND n.company_id=c.company_id
         WHERE c.tenant_id=$1
         GROUP BY c.tenant_id,c.company_id
         ORDER BY c.name,c.company_id`,
        [tenantId],
      );
      return result.rows.map((row) => {
        if (
          !uuidPattern.test(row.company_id) ||
          !validText(row.name, 200) ||
          !Number.isSafeInteger(row.revision) ||
          row.revision < 1 ||
          !Array.isArray(row.number_ids) ||
          row.number_ids.some((id) => !uuidPattern.test(id))
        ) {
          throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_RECORD_INVALID');
        }
        return {
          companyId: row.company_id,
          name: row.name,
          revision: row.revision,
          numberIds: row.number_ids,
        };
      });
    } finally {
      client.release();
    }
  }

  async listNumberUserAssignments(tenantId: string): Promise<WhatsAppNumberUserAssignment[]> {
    if (!validText(tenantId)) throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        line_id: string;
        user_id: string | null;
        revision: number;
      }>(
        `SELECT line_id::text AS line_id,user_id,revision
         FROM leaf_whatsapp_company.number_user_assignments
         WHERE tenant_id=$1 ORDER BY line_id`,
        [tenantId],
      );
      return result.rows.map((row) => {
        if (
          !uuidPattern.test(row.line_id) ||
          (row.user_id !== null && !validText(row.user_id)) ||
          !Number.isSafeInteger(row.revision) ||
          row.revision < 1
        ) {
          throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_RECORD_INVALID');
        }
        return {
          lineId: row.line_id,
          userId: row.user_id,
          revision: row.revision,
        };
      });
    } finally {
      client.release();
    }
  }

  async createCompany(input: WhatsAppCompanyCreate): Promise<WhatsAppCompanyRecord> {
    validateAudit(input);
    if (!uuidPattern.test(input.companyId) || !validText(input.name, 200)) {
      throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    }
    return this.transaction(async (client) => {
      await client.query(
        `INSERT INTO leaf_whatsapp_company.companies
          (tenant_id,company_id,name,revision,created_by_user_id)
         VALUES ($1,$2,$3,1,$4)`,
        [input.tenantId, input.companyId, input.name, input.actorUserId],
      );
      await this.recordEvent(client, input, 'company', input.companyId, null, null, {
        name: input.name,
        revision: 1,
      });
      return {
        companyId: input.companyId,
        name: input.name,
        revision: 1,
        numberIds: [],
      };
    });
  }

  async renameCompany(input: WhatsAppCompanyWrite): Promise<WhatsAppCompanyRecord> {
    validateAudit(input);
    validateRevision(input.expectedRevision);
    if (!uuidPattern.test(input.companyId) || !validText(input.name, 200)) {
      throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    }
    return this.transaction(async (client) => {
      const current = await client.query<{ name: string; revision: number }>(
        `SELECT name,revision FROM leaf_whatsapp_company.companies
         WHERE tenant_id=$1 AND company_id=$2 FOR UPDATE`,
        [input.tenantId, input.companyId],
      );
      const previous = current.rows[0];
      if (!previous) throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_NOT_FOUND');
      if (previous.revision !== input.expectedRevision)
        throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_CONFLICT');
      const revision = previous.revision + 1;
      await client.query(
        `UPDATE leaf_whatsapp_company.companies SET name=$3,revision=$4,updated_at=clock_timestamp()
         WHERE tenant_id=$1 AND company_id=$2`,
        [input.tenantId, input.companyId, input.name, revision],
      );
      await this.recordEvent(
        client,
        input,
        'company',
        input.companyId,
        null,
        { name: previous.name, revision: previous.revision },
        { name: input.name, revision },
      );
      const links = await client.query<{ line_id: string }>(
        `SELECT line_id::text FROM leaf_whatsapp_company.company_numbers
         WHERE tenant_id=$1 AND company_id=$2 AND enabled ORDER BY line_id`,
        [input.tenantId, input.companyId],
      );
      return {
        companyId: input.companyId,
        name: input.name,
        revision,
        numberIds: links.rows.map(({ line_id }) => line_id),
      };
    });
  }

  async setCompanyNumber(input: WhatsAppCompanyLinkWrite): Promise<void> {
    validateAudit(input);
    validateRevision(input.expectedRevision);
    if (!uuidPattern.test(input.companyId) || !uuidPattern.test(input.lineId)) {
      throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    }
    await this.setLink({
      ...input,
      kind: 'company_number',
      entityId: input.companyId,
      linkId: input.lineId,
      lockKey: JSON.stringify([
        'leaf.whatsapp.registry-link',
        input.tenantId,
        'company_number',
        input.companyId,
        input.lineId,
      ]),
      linkSql: `INSERT INTO leaf_whatsapp_company.company_numbers
          (tenant_id,company_id,line_id,enabled,revision) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id,company_id,line_id) DO UPDATE SET enabled=EXCLUDED.enabled,revision=EXCLUDED.revision`,
      existsSql: `SELECT 1 FROM leaf_whatsapp_company.companies WHERE tenant_id=$1 AND company_id=$2 FOR KEY SHARE`,
      existsValues: [input.tenantId, input.companyId],
      currentSql: `SELECT enabled,revision FROM leaf_whatsapp_company.company_numbers
        WHERE tenant_id=$1 AND company_id=$2 AND line_id=$3 FOR UPDATE`,
      currentValues: [input.tenantId, input.companyId, input.lineId],
      linkValues: (revision) => [
        input.tenantId,
        input.companyId,
        input.lineId,
        input.enabled,
        revision,
      ],
      lineId: input.lineId,
    });
  }

  async setProjectCompany(input: WhatsAppProjectCompanyWrite): Promise<WhatsAppProjectCompanyLink> {
    validateAudit(input);
    validateRevision(input.expectedRevision);
    if (!validText(input.groupId) || !uuidPattern.test(input.companyId)) {
      throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    }
    const revision = await this.setLink({
      ...input,
      kind: 'project_company',
      entityId: input.companyId,
      linkId: input.groupId,
      lockKey: JSON.stringify([
        'leaf.whatsapp.registry-link',
        input.tenantId,
        'project_company',
        input.groupId,
      ]),
      linkSql: `INSERT INTO leaf_whatsapp_company.project_companies
          (tenant_id,group_id,company_id,enabled,revision) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (tenant_id,group_id,company_id) DO UPDATE SET enabled=EXCLUDED.enabled,revision=EXCLUDED.revision`,
      existsSql: `SELECT 1 FROM leaf_whatsapp_company.companies WHERE tenant_id=$1 AND company_id=$2 FOR KEY SHARE`,
      existsValues: [input.tenantId, input.companyId],
      currentSql: `SELECT enabled,revision FROM leaf_whatsapp_company.project_companies
        WHERE tenant_id=$1 AND group_id=$2 AND company_id=$3 FOR UPDATE`,
      currentValues: [input.tenantId, input.groupId, input.companyId],
      linkValues: (nextRevision) => [
        input.tenantId,
        input.groupId,
        input.companyId,
        input.enabled,
        nextRevision,
      ],
      groupId: input.groupId,
    });
    return {
      groupId: input.groupId,
      companyId: input.companyId,
      enabled: input.enabled,
      revision,
    };
  }

  async assignNumberToUser(
    input: WhatsAppNumberUserAssignmentWrite,
  ): Promise<WhatsAppNumberUserAssignment> {
    validateAudit(input);
    validateRevision(input.expectedRevision);
    if (!uuidPattern.test(input.lineId) || (input.userId !== null && !validText(input.userId))) {
      throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    }
    return this.transaction(async (client) => {
      const number = await client.query<{ number_type: WhatsAppNumberType }>(
        `SELECT number_type FROM leaf_whatsapp_company.lines
         WHERE tenant_id=$1 AND line_id=$2 FOR UPDATE`,
        [input.tenantId, input.lineId],
      );
      if (number.rows.length !== 1) throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_NOT_FOUND');
      if (!['private', 'company'].includes(number.rows[0].number_type))
        throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_RECORD_INVALID');
      const current = await client.query<{
        user_id: string | null;
        revision: number;
      }>(
        `SELECT user_id,revision FROM leaf_whatsapp_company.number_user_assignments
         WHERE tenant_id=$1 AND line_id=$2 FOR UPDATE`,
        [input.tenantId, input.lineId],
      );
      const previous = current.rows[0];
      if ((previous?.revision ?? 0) !== input.expectedRevision)
        throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_CONFLICT');
      if (
        number.rows[0].number_type === 'private' &&
        (previous?.user_id ?? null) !== input.userId
      ) {
        const activity = await client.query<{ registration_activity_exists: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM leaf_whatsapp_company.line_enrollments
             WHERE tenant_id=$1 AND line_id=$2
           ) OR EXISTS (
             SELECT 1 FROM leaf_whatsapp_company.line_enrollment_attempts
             WHERE tenant_id=$1 AND line_id=$2
           ) OR EXISTS (
             SELECT 1 FROM leaf_whatsapp_company.identity_generations
             WHERE tenant_id=$1 AND line_id=$2 AND provider_account_reference IS NOT NULL
           ) AS registration_activity_exists`,
          [input.tenantId, input.lineId],
        );
        if (activity.rows.length !== 1 || activity.rows[0].registration_activity_exists)
          throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_CONFLICT');
      }
      const revision = input.expectedRevision + 1;
      await client.query(
        `INSERT INTO leaf_whatsapp_company.number_user_assignments
          (tenant_id,line_id,user_id,revision)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id,line_id) DO UPDATE
         SET user_id=EXCLUDED.user_id,revision=EXCLUDED.revision,updated_at=clock_timestamp()`,
        [input.tenantId, input.lineId, input.userId, revision],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.admin_audit_events
          (tenant_id,audit_id,action,resource_id,changed_by_user_id,reason,occurred_at)
         VALUES ($1,$2,'number.user_assignment',$3,$4,$5,clock_timestamp())`,
        [input.tenantId, input.auditId, input.lineId, input.actorUserId, input.reason],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.number_user_assignment_events
          (tenant_id,audit_id,line_id,previous_user_id,user_id,revision)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          input.tenantId,
          input.auditId,
          input.lineId,
          previous?.user_id ?? null,
          input.userId,
          revision,
        ],
      );
      if (
        number.rows[0].number_type === 'private' &&
        previous?.user_id &&
        previous.user_id !== input.userId
      ) {
        await client.query(
          `UPDATE leaf_whatsapp.accounts SET canonical_source_ref=NULL
           WHERE tenant_id=$1 AND river_user_id=$2 AND account_id IN (
             SELECT account_id FROM leaf_whatsapp_company.line_enrollments
             WHERE tenant_id=$1 AND line_id=$3
           )`,
          [input.tenantId, previous.user_id, input.lineId],
        );
      }
      await client.query(
        `UPDATE leaf_whatsapp.connections SET desired_running=false,qr_code=NULL,qr_expires_at=NULL
         WHERE tenant_id=$1 AND account_id IN (
           SELECT account_id FROM leaf_whatsapp_company.line_enrollments
           WHERE tenant_id=$1 AND line_id=$2
         )`,
        [input.tenantId, input.lineId],
      );
      return { lineId: input.lineId, userId: input.userId, revision };
    });
  }

  async setNumberType(input: WhatsAppNumberTypeWrite): Promise<{
    lineId: string;
    numberType: WhatsAppNumberType;
    revision: number;
  }> {
    validateAudit(input);
    validateRevision(input.expectedRevision);
    if (!uuidPattern.test(input.lineId) || !['private', 'company'].includes(input.numberType))
      throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    return this.transaction(async (client) => {
      const current = await client.query<{
        number_type: WhatsAppNumberType;
        number_type_revision: number;
      }>(
        `SELECT number_type,number_type_revision FROM leaf_whatsapp_company.lines
         WHERE tenant_id=$1 AND line_id=$2 FOR UPDATE`,
        [input.tenantId, input.lineId],
      );
      if (current.rows.length !== 1) throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_NOT_FOUND');
      const previous = current.rows[0];
      if (
        !['private', 'company'].includes(previous.number_type) ||
        !Number.isInteger(previous.number_type_revision) ||
        previous.number_type_revision < 0
      )
        throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_RECORD_INVALID');
      if (previous.number_type_revision !== input.expectedRevision)
        throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_CONFLICT');
      if (input.numberType === 'private' && previous.number_type !== 'private') {
        const linked = await client.query<{
          company_linked: boolean;
          project_linked: boolean;
          policy_linked: boolean;
          company_data_exists: boolean;
        }>(
          `SELECT
             EXISTS (SELECT 1 FROM leaf_whatsapp_company.company_numbers
               WHERE tenant_id=$1 AND line_id=$2) AS company_linked,
             EXISTS (SELECT 1 FROM leaf_whatsapp_company.project_lines
               WHERE tenant_id=$1 AND line_id=$2) AS project_linked,
             EXISTS (SELECT 1 FROM leaf_whatsapp_company.line_policies
               WHERE tenant_id=$1 AND line_id=$2) AS policy_linked,
             EXISTS (SELECT 1 FROM leaf_whatsapp_company.chats
               WHERE tenant_id=$1 AND line_id=$2)
             OR EXISTS (SELECT 1 FROM leaf_whatsapp_company.messages
               WHERE tenant_id=$1 AND line_id=$2) AS company_data_exists`,
          [input.tenantId, input.lineId],
        );
        if (
          linked.rows.length !== 1 ||
          linked.rows[0].company_linked ||
          linked.rows[0].project_linked ||
          linked.rows[0].policy_linked ||
          linked.rows[0].company_data_exists
        )
          throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_CONFLICT');
      }
      if (input.numberType !== previous.number_type) {
        const activity = await client.query<{ registration_activity_exists: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM leaf_whatsapp_company.line_enrollments
             WHERE tenant_id=$1 AND line_id=$2
           ) OR EXISTS (
             SELECT 1 FROM leaf_whatsapp_company.line_enrollment_attempts
             WHERE tenant_id=$1 AND line_id=$2
           ) OR EXISTS (
             SELECT 1 FROM leaf_whatsapp_company.identity_generations
             WHERE tenant_id=$1 AND line_id=$2 AND provider_account_reference IS NOT NULL
           ) AS registration_activity_exists`,
          [input.tenantId, input.lineId],
        );
        if (activity.rows.length !== 1 || activity.rows[0].registration_activity_exists)
          throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_CONFLICT');
      }
      const holder = await client.query<{ user_id: string }>(
        `SELECT assignment.user_id FROM leaf_whatsapp_company.number_user_assignments assignment
         WHERE assignment.tenant_id=$1 AND assignment.line_id=$2 AND assignment.user_id IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users offboard
             WHERE offboard.tenant_id=assignment.tenant_id
               AND offboard.platform_user_id=assignment.user_id)`,
        [input.tenantId, input.lineId],
      );
      if (holder.rows.length !== 1 || !validText(holder.rows[0].user_id))
        throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
      const revision = input.expectedRevision + 1;
      await client.query(
        `UPDATE leaf_whatsapp_company.lines SET number_type=$3,number_type_revision=$4
         WHERE tenant_id=$1 AND line_id=$2`,
        [input.tenantId, input.lineId, input.numberType, revision],
      );
      const intentResult = await client.query<{
        action: string;
        resource_id: string;
        changed_by_user_id: string;
        reason: string;
      }>(
        `SELECT action,resource_id,changed_by_user_id,reason
         FROM leaf_whatsapp_company.admin_audit_events
         WHERE tenant_id=$1 AND audit_id=$2 FOR SHARE`,
        [input.tenantId, input.auditId],
      );
      const intent = intentResult.rows[0];
      if (
        intentResult.rows.length !== 1 ||
        intent.action !== 'number.type' ||
        intent.resource_id !== input.lineId ||
        intent.changed_by_user_id !== input.actorUserId ||
        intent.reason !== input.reason
      )
        throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_CONFLICT');
      await client.query(
        `INSERT INTO leaf_whatsapp_company.number_type_events
          (tenant_id,audit_id,line_id,previous_number_type,number_type,revision)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          input.tenantId,
          input.auditId,
          input.lineId,
          previous.number_type,
          input.numberType,
          revision,
        ],
      );
      await client.query(
        `UPDATE leaf_whatsapp.connections SET desired_running=false,qr_code=NULL,qr_expires_at=NULL
         WHERE tenant_id=$1 AND account_id IN (
           SELECT account_id FROM leaf_whatsapp_company.line_enrollments
           WHERE tenant_id=$1 AND line_id=$2
         )`,
        [input.tenantId, input.lineId],
      );
      return { lineId: input.lineId, numberType: input.numberType, revision };
    });
  }

  private async setLink(input: {
    readonly tenantId: string;
    readonly companyId: string;
    readonly enabled: boolean;
    readonly expectedRevision: number;
    readonly auditId: string;
    readonly actorUserId: string;
    readonly reason: string;
    readonly kind: 'company_number' | 'project_company';
    readonly entityId: string;
    readonly linkId: string;
    readonly lockKey: string;
    readonly linkSql: string;
    readonly existsSql: string;
    readonly existsValues: readonly string[];
    readonly currentSql: string;
    readonly currentValues: readonly string[];
    readonly linkValues: (revision: number) => unknown[];
    readonly lineId?: string;
    readonly groupId?: string;
  }): Promise<number> {
    if (typeof input.enabled !== 'boolean')
      throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_INVALID');
    return this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [input.lockKey]);
      const entity = await client.query(input.existsSql, [...input.existsValues]);
      if (entity.rows.length !== 1) throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_NOT_FOUND');
      if (input.kind === 'company_number') {
        const number = await client.query<{ number_type: string }>(
          `SELECT number_type FROM leaf_whatsapp_company.lines
           WHERE tenant_id=$1 AND line_id=$2 FOR UPDATE`,
          [input.tenantId, input.lineId],
        );
        if (number.rows.length !== 1)
          throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_NOT_FOUND');
        if (number.rows[0].number_type !== 'company')
          throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_CONFLICT');
      } else {
        const project = await client.query(
          `SELECT 1 FROM leaf_foundation.projects WHERE tenant_id=$1 AND group_id=$2 LIMIT 1`,
          [input.tenantId, input.groupId],
        );
        if (project.rows.length !== 1)
          throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_NOT_FOUND');
      }
      const current = await client.query<{
        enabled: boolean;
        revision: number;
      }>(input.currentSql, [...input.currentValues]);
      const previous = current.rows[0];
      if ((previous?.revision ?? 0) !== input.expectedRevision)
        throw new WhatsAppRegistryError('WHATSAPP_REGISTRY_CONFLICT');
      const revision = input.expectedRevision + 1;
      await client.query(input.linkSql, input.linkValues(revision));
      await this.recordEvent(
        client,
        input,
        input.kind,
        input.entityId,
        input.lineId ?? input.groupId ?? null,
        previous ? { enabled: previous.enabled, revision: previous.revision } : null,
        { enabled: input.enabled, revision },
        input.lineId,
        input.groupId,
      );
      return revision;
    });
  }

  private async recordEvent(
    client: WhatsAppCompanyPolicyClient,
    input: {
      readonly tenantId: string;
      readonly auditId: string;
      readonly actorUserId: string;
      readonly reason: string;
    },
    kind: 'company' | 'company_number' | 'project_company',
    companyId: string,
    resourceId: string | null,
    previousState: object | null,
    nextState: object,
    lineId?: string,
    groupId?: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO leaf_whatsapp_company.admin_audit_events
        (tenant_id,audit_id,action,resource_id,changed_by_user_id,reason,occurred_at)
       VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp())`,
      [
        input.tenantId,
        input.auditId,
        `registry.${kind}`,
        resourceId ?? companyId,
        input.actorUserId,
        input.reason,
      ],
    );
    await client.query(
      `INSERT INTO leaf_whatsapp_company.registry_events
        (tenant_id,audit_id,kind,company_id,line_id,group_id,previous_state,next_state)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb)`,
      [
        input.tenantId,
        input.auditId,
        kind,
        companyId,
        lineId ?? null,
        groupId ?? null,
        previousState === null ? null : JSON.stringify(previousState),
        JSON.stringify(nextState),
      ],
    );
  }

  private async transaction<T>(
    run: (client: WhatsAppCompanyPolicyClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    let active = false;
    let discard = false;
    try {
      await client.query('BEGIN');
      active = true;
      const result = await run(client);
      await client.query('COMMIT');
      active = false;
      return result;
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
