import { z } from 'zod';
import type { OrganizationMembership } from 'librechat-data-provider';
import type { LeafProjectDirectoryClient, LeafProjectDirectoryPool } from './leafProjectDirectory';
import { organizationSchemaLockKey } from './organizationDirectory';

export type { OrganizationMembership } from 'librechat-data-provider';
const membershipShape = z
  .object({
    companyId: z.string().uuid(),
    userId: z.string().regex(/^[a-f\d]{24}$/),
    relationship: z.enum([
      'affiliated',
      'employee',
      'contractor',
      'representative',
      'member',
      'other',
    ]),
    title: z.string().trim().min(1).max(200).nullable(),
    active: z.boolean(),
    revision: z.number().int().positive(),
  })
  .strict();
export const organizationMembershipSchema: z.ZodType<OrganizationMembership> = membershipShape;
export interface OrganizationMembershipWrite extends Omit<OrganizationMembership, 'revision'> {
  tenantId: string;
  expectedRevision: number;
  actorUserId: string;
  authorizationRevision: number;
  operationId: string;
  reason: string;
}
const tenantIdSchema = z.string().trim().min(1).max(256);
const writeSchema = membershipShape
  .omit({ revision: true })
  .extend({
    companyId: z.string().uuid().transform((value) => value.toLowerCase()),
    tenantId: tenantIdSchema,
    expectedRevision: z.number().int().min(0).max(2147483646),
    actorUserId: z.string().regex(/^[a-f\d]{24}$/),
    authorizationRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    operationId: z.string().uuid(),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

interface MembershipRow {
  company_id: string;
  user_id: string;
  relationship: OrganizationMembership['relationship'];
  title: string | null;
  active: boolean;
  revision: number;
}
function record(row: MembershipRow): OrganizationMembership {
  return organizationMembershipSchema.parse({
    companyId: row.company_id,
    userId: row.user_id,
    relationship: row.relationship,
    title: row.title,
    active: row.active,
    revision: row.revision,
  });
}
export class OrganizationMembershipError extends Error {
  constructor(readonly code: 'ORGANIZATION_MEMBER_CONFLICT' | 'ORGANIZATION_NOT_FOUND') {
    super(code);
  }
}

/** Business affiliation only; these records never create login or resource grants. */
export class OrganizationMembershipStore {
  constructor(private readonly pool: LeafProjectDirectoryPool) {}

  async initialize(): Promise<void> {
    await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        organizationSchemaLockKey,
      ]);
      await client.query(`CREATE TABLE IF NOT EXISTS leaf_directory.organization_memberships (
        tenant_id text NOT NULL, company_id uuid NOT NULL,
        user_id text NOT NULL CHECK (user_id ~ '^[a-f0-9]{24}$'),
        relationship text NOT NULL CHECK (relationship IN ('affiliated','employee','contractor','representative','member','other')),
        title text, active boolean NOT NULL, revision integer NOT NULL CHECK (revision > 0),
        updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (tenant_id,company_id,user_id),
        FOREIGN KEY (tenant_id,company_id) REFERENCES leaf_whatsapp_company.companies (tenant_id,company_id) ON DELETE RESTRICT
      )`);
      await client.query(`CREATE INDEX IF NOT EXISTS organization_memberships_user_active
        ON leaf_directory.organization_memberships (tenant_id,user_id,company_id) WHERE active`);
      await client.query(`CREATE TABLE IF NOT EXISTS leaf_directory.organization_membership_events (
        tenant_id text NOT NULL, operation_id uuid NOT NULL, company_id uuid NOT NULL,
        user_id text NOT NULL CHECK (user_id ~ '^[a-f0-9]{24}$'),
        actor_user_id text NOT NULL CHECK (actor_user_id ~ '^[a-f0-9]{24}$'),
        authorization_revision bigint NOT NULL CHECK (authorization_revision > 0),
        expected_revision integer NOT NULL CHECK (expected_revision >= 0),
        previous_relationship text, previous_title text, previous_active boolean,
        relationship text NOT NULL, title text, active boolean NOT NULL,
        revision integer NOT NULL CHECK (revision > 0), reason text NOT NULL CHECK (length(btrim(reason)) > 0),
        recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        PRIMARY KEY (tenant_id,operation_id),
        FOREIGN KEY (tenant_id,company_id) REFERENCES leaf_whatsapp_company.companies (tenant_id,company_id) ON DELETE RESTRICT
      )`);
    });
  }

  async list(tenantId: string, companyId: string): Promise<OrganizationMembership[]> {
    tenantIdSchema.parse(tenantId);
    z.string().uuid().parse(companyId);
    const client = await this.pool.connect();
    try {
      const result = await client.query<MembershipRow>(
        `SELECT company_id,user_id,relationship,title,active,revision
         FROM leaf_directory.organization_memberships WHERE tenant_id=$1 AND company_id=$2
         ORDER BY user_id`,
        [tenantId, companyId],
      );
      return result.rows.map(record);
    } finally {
      client.release();
    }
  }

  async listUserIds(tenantId: string, companyIds: readonly string[]): Promise<string[]> {
    tenantIdSchema.parse(tenantId);
    z.array(z.string().uuid()).min(1).parse(companyIds);
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ user_id: string }>(
        `SELECT DISTINCT user_id FROM leaf_directory.organization_memberships
         WHERE tenant_id=$1 AND company_id=ANY($2::uuid[]) AND active ORDER BY user_id`,
        [tenantId, [...new Set(companyIds)]],
      );
      return result.rows.map((row) =>
        z
          .string()
          .regex(/^[a-f\d]{24}$/)
          .parse(row.user_id),
      );
    } finally {
      client.release();
    }
  }

  async save(input: OrganizationMembershipWrite): Promise<OrganizationMembership> {
    const change = writeSchema.parse(input);
    return this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        `organization-member:${change.tenantId}:${change.companyId}:${change.userId}`,
      ]);
      const company = await client.query<{ company_id: string }>(
        'SELECT company_id FROM leaf_whatsapp_company.companies WHERE tenant_id=$1 AND company_id=$2 FOR SHARE',
        [change.tenantId, change.companyId],
      );
      if (company.rows.length !== 1)
        throw new OrganizationMembershipError('ORGANIZATION_NOT_FOUND');
      const found = await client.query<MembershipRow>(
        `SELECT company_id,user_id,relationship,title,active,revision
         FROM leaf_directory.organization_memberships WHERE tenant_id=$1 AND company_id=$2 AND user_id=$3 FOR UPDATE`,
        [change.tenantId, change.companyId, change.userId],
      );
      const previous = found.rows[0] ? record(found.rows[0]) : null;
      if ((previous?.revision ?? 0) !== change.expectedRevision)
        throw new OrganizationMembershipError('ORGANIZATION_MEMBER_CONFLICT');
      const revision = change.expectedRevision + 1;
      const parameters = [change.tenantId, change.companyId, change.userId,
        change.relationship, change.title, change.active, revision];
      const saved = previous
        ? await client.query<{ revision: number }>(
          `UPDATE leaf_directory.organization_memberships SET relationship=$4,title=$5,active=$6,
           revision=$7,updated_at=clock_timestamp()
           WHERE tenant_id=$1 AND company_id=$2 AND user_id=$3 AND revision=$8 RETURNING revision`,
          [...parameters, change.expectedRevision],
        )
        : await client.query<{ revision: number }>(
          `INSERT INTO leaf_directory.organization_memberships (tenant_id,company_id,user_id,relationship,title,active,revision)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id,company_id,user_id) DO NOTHING RETURNING revision`,
          parameters,
        );
      if (saved.rows.length !== 1) throw new OrganizationMembershipError('ORGANIZATION_MEMBER_CONFLICT');
      await client.query(
        `INSERT INTO leaf_directory.organization_membership_events
         (tenant_id,operation_id,company_id,user_id,actor_user_id,authorization_revision,expected_revision,
          previous_relationship,previous_title,previous_active,relationship,title,active,revision,reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
        [
          change.tenantId,
          change.operationId,
          change.companyId,
          change.userId,
          change.actorUserId,
          change.authorizationRevision,
          change.expectedRevision,
          previous?.relationship ?? null,
          previous?.title ?? null,
          previous?.active ?? null,
          change.relationship,
          change.title,
          change.active,
          revision,
          change.reason,
        ],
      );
      return {
        companyId: change.companyId,
        userId: change.userId,
        relationship: change.relationship,
        title: change.title,
        active: change.active,
        revision,
      };
    });
  }

  private async transaction<T>(
    action: (client: LeafProjectDirectoryClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await action(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        throw Object.assign(new Error('ORGANIZATION_MEMBER_ROLLBACK_FAILED'), {
          cause: error,
          rollbackError,
        });
      }
      if (error instanceof Error && 'code' in error && error.code === '23505')
        throw Object.assign(new OrganizationMembershipError('ORGANIZATION_MEMBER_CONFLICT'), {
          cause: error,
        });
      throw error;
    } finally {
      client.release();
    }
  }
}
