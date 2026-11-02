import type {
  WhatsAppCompanyPolicyClient,
  WhatsAppCompanyPolicyPool,
} from './whatsappCompanyPolicy';
import { WhatsAppCompanyPolicyRollbackError } from './whatsappCompanyPolicy';

export interface WhatsAppProjectLine {
  readonly groupId: string;
  readonly lineId: string;
  readonly enabled: boolean;
  readonly isDefault: boolean;
  readonly revision: number;
}

export interface WhatsAppProjectLineWrite extends Omit<WhatsAppProjectLine, 'revision'> {
  readonly expectedRevision: number;
  readonly tenantId: string;
  readonly auditId: string;
  readonly actorUserId: string;
  readonly reason: string;
}

export interface WhatsAppProjectMembers {
  readonly groupId: string;
  readonly name: string;
  readonly members: readonly { userId: string; name: string }[];
}

export class WhatsAppAccessError extends Error {
  constructor(
    readonly code:
      | 'WHATSAPP_ACCESS_INVALID'
      | 'WHATSAPP_ACCESS_CONFLICT'
      | 'WHATSAPP_ACCESS_DENIED'
      | 'WHATSAPP_ACCESS_RECORD_INVALID',
  ) {
    super(code);
    this.name = 'WhatsAppAccessError';
  }
}

export const WHATSAPP_COMPANY_ACCESS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.project_lines (
    tenant_id text NOT NULL,
    group_id text NOT NULL CHECK (length(btrim(group_id)) > 0),
    line_id uuid NOT NULL,
    enabled boolean NOT NULL,
    is_default boolean NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    PRIMARY KEY (tenant_id,group_id,line_id),
    FOREIGN KEY (tenant_id,line_id) REFERENCES leaf_whatsapp_company.lines ON DELETE RESTRICT,
    CHECK (enabled OR NOT is_default)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_company_project_default
    ON leaf_whatsapp_company.project_lines (tenant_id,group_id)
    WHERE enabled AND is_default`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.project_line_events (
    tenant_id text NOT NULL,
    audit_id uuid NOT NULL,
    group_id text NOT NULL,
    line_id uuid NOT NULL,
    previous_grants jsonb NOT NULL DEFAULT '[]'::jsonb,
    grants jsonb NOT NULL DEFAULT '[]'::jsonb,
    enabled boolean NOT NULL,
    is_default boolean NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    PRIMARY KEY (tenant_id,audit_id),
    FOREIGN KEY (tenant_id,audit_id) REFERENCES leaf_whatsapp_company.admin_audit_events ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id,group_id,line_id) REFERENCES leaf_whatsapp_company.project_lines ON DELETE RESTRICT
  )`,
  `ALTER TABLE leaf_whatsapp_company.project_line_events
    ALTER COLUMN previous_grants SET DEFAULT '[]'::jsonb,
    ALTER COLUMN grants SET DEFAULT '[]'::jsonb`,
] as const;

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const groupIdPattern = /^[1-9][0-9]*$/;
const validText = (value: string) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  value.trim() === value &&
  !value.includes('\0');

/** Only code-owned aliases and positional parameters are accepted; request values remain bound parameters. */
export function companyLineAccessSql(
  lineAlias: string,
  userParameter: string,
  adminParameter: string,
): string {
  if (
    !/^[a-z][a-z0-9_]*$/.test(lineAlias) ||
    !/^\$[1-9]\d*$/.test(userParameter) ||
    !/^\$[1-9]\d*$/.test(adminParameter)
  )
    throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
  return `EXISTS (
    SELECT 1 FROM leaf_whatsapp_company.lines registered
    WHERE registered.tenant_id=${lineAlias}.tenant_id AND registered.line_id=${lineAlias}.line_id
      AND (
        (registered.number_type='private' AND EXISTS (
          SELECT 1 FROM leaf_whatsapp_company.number_user_assignments holder
          WHERE holder.tenant_id=registered.tenant_id AND holder.line_id=registered.line_id
            AND holder.user_id=${userParameter}
            AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users offboard
              WHERE offboard.tenant_id=holder.tenant_id AND offboard.platform_user_id=holder.user_id)
        ))
        OR (registered.number_type='company' AND (
          ${adminParameter}::boolean OR EXISTS (
            SELECT 1 FROM leaf_whatsapp_company.project_lines project
            JOIN leaf_foundation.memberships member ON member.tenant_id=project.tenant_id
              AND member.group_id=project.group_id AND member.revoked_at IS NULL
            WHERE project.tenant_id=registered.tenant_id AND project.line_id=registered.line_id
              AND project.enabled AND member.river_user_id=${userParameter}
              AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users offboard
                WHERE offboard.tenant_id=project.tenant_id AND offboard.platform_user_id=${userParameter})
          )
        ))
      )
  )`;
}

interface ProjectRow {
  group_id: string;
  line_id: string;
  enabled: boolean;
  is_default: boolean;
  revision: number;
}

/** Current Group membership is checked at reads as well as administrator writes. */
export class WhatsAppAccessStore {
  constructor(private readonly pool: WhatsAppCompanyPolicyPool) {}

  async listProjectLines(tenantId: string): Promise<WhatsAppProjectLine[]> {
    if (!validText(tenantId)) throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<ProjectRow>(
        `SELECT p.* FROM leaf_whatsapp_company.project_lines p WHERE tenant_id=$1 ORDER BY group_id,line_id`,
        [tenantId],
      );
      return result.rows.map((row) => ({
        groupId: row.group_id,
        lineId: row.line_id,
        enabled: row.enabled,
        isDefault: row.is_default,
        revision: row.revision,
      }));
    } finally {
      client.release();
    }
  }

  async projectMemberLineIds(
    tenantId: string,
    userId: string,
    suppliedClient?: WhatsAppCompanyPolicyClient,
  ): Promise<string[]> {
    if (!validText(tenantId) || !validText(userId))
      throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const result = await client.query<{ line_id: string }>(
        `SELECT DISTINCT p.line_id::text AS line_id
         FROM leaf_whatsapp_company.project_lines p
         JOIN leaf_whatsapp_company.lines registered
           ON registered.tenant_id=p.tenant_id AND registered.line_id=p.line_id
         JOIN leaf_foundation.memberships m ON m.tenant_id=p.tenant_id AND m.group_id=p.group_id
           AND m.river_user_id=$2 AND m.revoked_at IS NULL
         WHERE p.tenant_id=$1 AND p.enabled AND registered.number_type='company'
           AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users o
             WHERE o.tenant_id=m.tenant_id AND o.platform_user_id=m.river_user_id)
         ORDER BY p.line_id::text`,
        [tenantId, userId],
      );
      if (result.rows.some((row) => !uuid.test(row.line_id))) {
        throw new WhatsAppAccessError('WHATSAPP_ACCESS_RECORD_INVALID');
      }
      return result.rows.map((row) => row.line_id);
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  async projectMemberLineIdsForGroup(
    tenantId: string,
    userId: string,
    groupId: string,
    suppliedClient?: WhatsAppCompanyPolicyClient,
  ): Promise<string[]> {
    if (
      !validText(tenantId) ||
      !validText(userId) ||
      !validText(groupId) ||
      !groupIdPattern.test(groupId)
    ) {
      throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
    }
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const result = await client.query<{ line_id: string }>(
        `SELECT DISTINCT p.line_id::text AS line_id
         FROM leaf_whatsapp_company.project_lines p
         JOIN leaf_whatsapp_company.lines registered
           ON registered.tenant_id=p.tenant_id AND registered.line_id=p.line_id
         JOIN leaf_foundation.memberships m ON m.tenant_id=p.tenant_id AND m.group_id=p.group_id
           AND m.river_user_id=$2 AND m.revoked_at IS NULL
         WHERE p.tenant_id=$1 AND p.group_id=$3 AND p.enabled AND registered.number_type='company'
           AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users o
             WHERE o.tenant_id=m.tenant_id AND o.platform_user_id=m.river_user_id)
         ORDER BY p.line_id::text`,
        [tenantId, userId, groupId],
      );
      if (result.rows.some((row) => !uuid.test(row.line_id))) {
        throw new WhatsAppAccessError('WHATSAPP_ACCESS_RECORD_INVALID');
      }
      return result.rows.map((row) => row.line_id);
    } finally {
      if (!suppliedClient) client.release();
    }
  }

  async configure(input: WhatsAppProjectLineWrite): Promise<WhatsAppProjectLine> {
    if (
      !validText(input.tenantId) ||
      !validText(input.groupId) ||
      !uuid.test(input.lineId) ||
      !uuid.test(input.auditId) ||
      !validText(input.actorUserId) ||
      typeof input.reason !== 'string' ||
      !input.reason.trim() ||
      input.reason.length > 2000 ||
      input.reason.trim() !== input.reason ||
      typeof input.enabled !== 'boolean' ||
      typeof input.isDefault !== 'boolean' ||
      (!input.enabled && input.isDefault) ||
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision < 0 ||
      input.expectedRevision >= 2147483647
    ) {
      throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
    }
    const client = await this.pool.connect();
    let active = false;
    let discard = false;
    try {
      await client.query('BEGIN');
      active = true;
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext($1),hashtext('leaf.whatsapp-company.staff-profiles'))`,
        [input.tenantId],
      );
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`, [
        JSON.stringify(['whatsapp-project', input.tenantId, input.groupId]),
      ]);
      const line = await client.query<{ line_id: string; number_type: string }>(
        `SELECT line_id,number_type FROM leaf_whatsapp_company.lines
         WHERE tenant_id=$1 AND line_id=$2 FOR UPDATE`,
        [input.tenantId, input.lineId],
      );
      if (line.rows.length !== 1 || line.rows[0].number_type !== 'company')
        throw new WhatsAppAccessError('WHATSAPP_ACCESS_DENIED');
      const members = await client.query<{ river_user_id: string }>(
        `SELECT river_user_id FROM leaf_foundation.memberships m WHERE tenant_id=$1 AND group_id=$2 AND revoked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users o
           WHERE o.tenant_id=m.tenant_id AND o.platform_user_id=m.river_user_id)`,
        [input.tenantId, input.groupId],
      );
      const allowed = new Set(members.rows.map((member) => member.river_user_id));
      const current = await client.query<{ revision: number }>(
        `SELECT revision FROM leaf_whatsapp_company.project_lines WHERE tenant_id=$1 AND group_id=$2 AND line_id=$3 FOR UPDATE`,
        [input.tenantId, input.groupId, input.lineId],
      );
      const disablingExisting = !input.enabled && current.rows.length === 1;
      if (!allowed.size && !disablingExisting)
        throw new WhatsAppAccessError('WHATSAPP_ACCESS_DENIED');
      if ((current.rows[0]?.revision ?? 0) !== input.expectedRevision)
        throw new WhatsAppAccessError('WHATSAPP_ACCESS_CONFLICT');
      if (input.isDefault)
        await client.query(
          `UPDATE leaf_whatsapp_company.project_lines SET is_default=false,revision=revision+1 WHERE tenant_id=$1 AND group_id=$2 AND line_id<>$3 AND is_default`,
          [input.tenantId, input.groupId, input.lineId],
        );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.project_lines (tenant_id,group_id,line_id,enabled,is_default,revision)
        VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (tenant_id,group_id,line_id) DO UPDATE
        SET enabled=EXCLUDED.enabled,is_default=EXCLUDED.is_default,revision=EXCLUDED.revision`,
        [
          input.tenantId,
          input.groupId,
          input.lineId,
          input.enabled,
          input.isDefault,
          input.expectedRevision + 1,
        ],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.admin_audit_events (tenant_id,audit_id,action,resource_id,changed_by_user_id,reason,occurred_at)
        VALUES ($1,$2,'line.project_update',$3,$4,$5,clock_timestamp())`,
        [
          input.tenantId,
          input.auditId,
          JSON.stringify([input.groupId, input.lineId]),
          input.actorUserId,
          input.reason,
        ],
      );
      await client.query(
        `INSERT INTO leaf_whatsapp_company.project_line_events (tenant_id,audit_id,group_id,line_id,enabled,is_default,revision)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          input.tenantId,
          input.auditId,
          input.groupId,
          input.lineId,
          input.enabled,
          input.isDefault,
          input.expectedRevision + 1,
        ],
      );
      await client.query('COMMIT');
      active = false;
      return {
        groupId: input.groupId,
        lineId: input.lineId,
        enabled: input.enabled,
        isDefault: input.isDefault,
        revision: input.expectedRevision + 1,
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
