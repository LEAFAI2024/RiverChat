import type {
  WhatsAppCompanyPolicyClient,
  WhatsAppCompanyPolicyPool,
} from './whatsappCompanyPolicy';
import { WhatsAppCompanyPolicyRollbackError } from './whatsappCompanyPolicy';

export interface WhatsAppProjectGrant {
  readonly userId: string;
  readonly canPair: boolean;
}

export interface WhatsAppProjectLine {
  readonly groupId: string;
  readonly lineId: string;
  readonly enabled: boolean;
  readonly isDefault: boolean;
  readonly revision: number;
  readonly grants: readonly WhatsAppProjectGrant[];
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
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.line_grants (
    tenant_id text NOT NULL,
    group_id text NOT NULL,
    line_id uuid NOT NULL,
    river_user_id text NOT NULL CHECK (length(btrim(river_user_id)) > 0),
    can_pair boolean NOT NULL,
    PRIMARY KEY (tenant_id,group_id,line_id,river_user_id),
    FOREIGN KEY (tenant_id,group_id,line_id)
      REFERENCES leaf_whatsapp_company.project_lines ON DELETE RESTRICT
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.project_line_events (
    tenant_id text NOT NULL,
    audit_id uuid NOT NULL,
    group_id text NOT NULL,
    line_id uuid NOT NULL,
    previous_grants jsonb NOT NULL,
    grants jsonb NOT NULL,
    enabled boolean NOT NULL,
    is_default boolean NOT NULL,
    revision integer NOT NULL CHECK (revision > 0),
    PRIMARY KEY (tenant_id,audit_id),
    FOREIGN KEY (tenant_id,audit_id) REFERENCES leaf_whatsapp_company.admin_audit_events ON DELETE RESTRICT,
    FOREIGN KEY (tenant_id,group_id,line_id) REFERENCES leaf_whatsapp_company.project_lines ON DELETE RESTRICT
  )`,
] as const;

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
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
  return `(${adminParameter}::boolean OR EXISTS (
    SELECT 1 FROM leaf_whatsapp_company.project_lines project
    JOIN leaf_whatsapp_company.line_grants grant_row USING (tenant_id,group_id,line_id)
    JOIN leaf_foundation.memberships member ON member.tenant_id=grant_row.tenant_id
      AND member.group_id=grant_row.group_id AND member.river_user_id=grant_row.river_user_id
      AND member.revoked_at IS NULL
    WHERE project.tenant_id=${lineAlias}.tenant_id AND project.line_id=${lineAlias}.line_id
      AND project.enabled AND grant_row.river_user_id=${userParameter}
      AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users offboard
        WHERE offboard.tenant_id=project.tenant_id AND offboard.platform_user_id=${userParameter})
  ))`;
}

interface ProjectRow {
  group_id: string;
  line_id: string;
  enabled: boolean;
  is_default: boolean;
  revision: number;
}

interface GrantRow {
  group_id: string;
  line_id: string;
  river_user_id: string;
  can_pair: boolean;
}

/** Current Group membership is checked at reads as well as administrator writes. */
export class WhatsAppAccessStore {
  constructor(private readonly pool: WhatsAppCompanyPolicyPool) {}

  async listGroups(tenantId: string): Promise<WhatsAppProjectMembers[]> {
    if (!validText(tenantId)) throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        group_id: string;
        group_name: string;
        river_user_id: string;
        user_name: string;
      }>(
        `SELECT m.group_id,m.name AS group_name,m.river_user_id,i.name AS user_name
         FROM leaf_foundation.memberships m
         JOIN leaf_foundation.identities i USING (tenant_id,river_user_id)
         WHERE m.tenant_id=$1 AND m.revoked_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users o
             WHERE o.tenant_id=m.tenant_id AND o.platform_user_id=m.river_user_id)
         ORDER BY m.group_id,m.river_user_id`,
        [tenantId],
      );
      const groups = new Map<
        string,
        { groupId: string; name: string; members: { userId: string; name: string }[] }
      >();
      for (const row of result.rows) {
        const group = groups.get(row.group_id) ?? {
          groupId: row.group_id,
          name: row.group_name,
          members: [],
        };
        group.members.push({ userId: row.river_user_id, name: row.user_name });
        groups.set(row.group_id, group);
      }
      return [...groups.values()];
    } finally {
      client.release();
    }
  }

  async listProjectLines(tenantId: string): Promise<WhatsAppProjectLine[]> {
    if (!validText(tenantId)) throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
    const client = await this.pool.connect();
    try {
      const result = await client.query<ProjectRow & { grants: WhatsAppProjectGrant[] }>(
        `SELECT p.*,coalesce((SELECT json_agg(json_build_object('userId',g.river_user_id,'canPair',g.can_pair)
           ORDER BY g.river_user_id) FROM leaf_whatsapp_company.line_grants g
           WHERE g.tenant_id=p.tenant_id AND g.group_id=p.group_id AND g.line_id=p.line_id),'[]'::json) AS grants
         FROM leaf_whatsapp_company.project_lines p WHERE tenant_id=$1 ORDER BY group_id,line_id`,
        [tenantId],
      );
      return result.rows.map((row) => ({
        groupId: row.group_id,
        lineId: row.line_id,
        enabled: row.enabled,
        isDefault: row.is_default,
        revision: row.revision,
        grants: row.grants,
      }));
    } finally {
      client.release();
    }
  }

  async grantedLineIds(
    tenantId: string,
    userId: string,
    canPair = false,
    suppliedClient?: WhatsAppCompanyPolicyClient,
  ): Promise<string[]> {
    if (!validText(tenantId) || !validText(userId))
      throw new WhatsAppAccessError('WHATSAPP_ACCESS_INVALID');
    const client = suppliedClient ?? (await this.pool.connect());
    try {
      const result = await client.query<{ line_id: string }>(
        `SELECT DISTINCT p.line_id FROM leaf_whatsapp_company.project_lines p
         JOIN leaf_whatsapp_company.line_grants g USING (tenant_id,group_id,line_id)
         JOIN leaf_foundation.memberships m ON m.tenant_id=g.tenant_id
           AND m.group_id=g.group_id AND m.river_user_id=g.river_user_id AND m.revoked_at IS NULL
         WHERE p.tenant_id=$1 AND g.river_user_id=$2 AND p.enabled
           AND (NOT $3::boolean OR g.can_pair)
           AND NOT EXISTS (SELECT 1 FROM leaf_whatsapp_company.offboarded_platform_users o
             WHERE o.tenant_id=g.tenant_id AND o.platform_user_id=g.river_user_id)
         ORDER BY p.line_id`,
        [tenantId, userId, canPair],
      );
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
      !Array.isArray(input.grants) ||
      input.grants.length > 100 ||
      (!input.enabled && (input.isDefault || input.grants.length > 0)) ||
      !Number.isSafeInteger(input.expectedRevision) ||
      input.expectedRevision < 0 ||
      input.expectedRevision >= 2147483647 ||
      input.grants.some(
        (grant) => !validText(grant.userId) || typeof grant.canPair !== 'boolean',
      ) ||
      new Set(input.grants.map((grant) => grant.userId)).size !== input.grants.length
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
      const line = await client.query<{ line_id: string }>(
        `SELECT line_id FROM leaf_whatsapp_company.lines WHERE tenant_id=$1 AND line_id=$2 FOR UPDATE`,
        [input.tenantId, input.lineId],
      );
      if (line.rows.length !== 1) throw new WhatsAppAccessError('WHATSAPP_ACCESS_DENIED');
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
      const disablingExisting =
        !input.enabled && input.grants.length === 0 && current.rows.length === 1;
      if (
        (!allowed.size && !disablingExisting) ||
        input.grants.some((grant) => !allowed.has(grant.userId))
      )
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
      const before = await client.query<GrantRow>(
        `SELECT group_id,line_id,river_user_id,can_pair FROM leaf_whatsapp_company.line_grants WHERE tenant_id=$1 AND group_id=$2 AND line_id=$3`,
        [input.tenantId, input.groupId, input.lineId],
      );
      await client.query(
        `DELETE FROM leaf_whatsapp_company.line_grants WHERE tenant_id=$1 AND group_id=$2 AND line_id=$3`,
        [input.tenantId, input.groupId, input.lineId],
      );
      for (const grant of input.grants)
        await client.query(
          `INSERT INTO leaf_whatsapp_company.line_grants (tenant_id,group_id,line_id,river_user_id,can_pair) VALUES ($1,$2,$3,$4,$5)`,
          [input.tenantId, input.groupId, input.lineId, grant.userId, grant.canPair],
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
        `INSERT INTO leaf_whatsapp_company.project_line_events (tenant_id,audit_id,group_id,line_id,previous_grants,grants,enabled,is_default,revision)
        VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9)`,
        [
          input.tenantId,
          input.auditId,
          input.groupId,
          input.lineId,
          JSON.stringify(
            before.rows.map((row) => ({ userId: row.river_user_id, canPair: row.can_pair })),
          ),
          JSON.stringify(input.grants),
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
        grants: input.grants,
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
