import { z } from 'zod';
import type { LeafProjectDirectoryClient, LeafProjectDirectoryPool } from './leafProjectDirectory';

/** Preserve the existing bootstrap key so organization and channel startup serialize together. */
export const organizationSchemaLockKey: string = 'leaf-whatsapp-company-lines:schema-bootstrap:v1';

/** The existing company ID remains the organization ID; no channel enrollment is required. */
export const organizationCompanyTableSql: string = `CREATE TABLE IF NOT EXISTS leaf_whatsapp_company.companies (
  tenant_id text NOT NULL CHECK (length(btrim(tenant_id)) > 0),
  company_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) > 0),
  revision integer NOT NULL CHECK (revision > 0),
  created_by_user_id text NOT NULL CHECK (length(btrim(created_by_user_id)) > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id, company_id)
)`;

export interface OrganizationProfile {
  kind: 'commercial' | 'nonprofit' | 'public_body' | 'other';
  legalName: string | null;
  registrationNumber: string | null;
  address: string | null;
  contactNumber: string | null;
  contactEmail: string | null;
  latitude: number | null;
  longitude: number | null;
  chairpersonName: string | null;
}
const text = z
  .string()
  .min(1)
  .max(500)
  .refine((value) => value.trim() === value && !value.includes('\0'));
const name = text.refine((value) => value.length <= 200);
export const organizationProfileSchema: z.ZodType<OrganizationProfile> = z
  .object({
    kind: z.enum(['commercial', 'nonprofit', 'public_body', 'other']),
    legalName: text.nullable(),
    registrationNumber: text.nullable(),
    address: text.nullable(),
    contactNumber: text.nullable(),
    contactEmail: z.string().email().max(320).nullable(),
    latitude: z.number().min(-90).max(90).nullable(),
    longitude: z.number().min(-180).max(180).nullable(),
    chairpersonName: text.nullable(),
  })
  .strict()
  .refine((profile) => (profile.latitude === null) === (profile.longitude === null));

export interface OrganizationRecord {
  companyId: string;
  name: string;
  revision: number;
  profile: OrganizationProfile | null;
}
export interface OrganizationWrite {
  tenantId: string;
  companyId: string;
  name: string;
  expectedRevision: number;
  profile: OrganizationProfile;
  actorUserId: string;
  authorizationRevision: number;
  operationId: string;
  reason: string;
}

const profileColumns = `kind text CHECK (kind IN ('commercial','nonprofit','public_body','other')),
  legal_name text, registration_number text, address text, contact_number text, contact_email text,
  latitude double precision CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision CHECK (longitude BETWEEN -180 AND 180), chairperson_name text,
  CHECK ((latitude IS NULL) = (longitude IS NULL))`;
export const organizationDirectorySchema: readonly string[] = [
  'CREATE SCHEMA IF NOT EXISTS leaf_whatsapp_company',
  organizationCompanyTableSql,
  'CREATE SCHEMA IF NOT EXISTS leaf_directory',
  `CREATE TABLE IF NOT EXISTS leaf_directory.organization_profiles (
    tenant_id text NOT NULL, company_id uuid NOT NULL, ${profileColumns},
    CHECK (kind IS NOT NULL),
    PRIMARY KEY (tenant_id, company_id),
    FOREIGN KEY (tenant_id,company_id) REFERENCES leaf_whatsapp_company.companies (tenant_id,company_id) ON DELETE RESTRICT
  )`,
  `CREATE TABLE IF NOT EXISTS leaf_directory.organization_events (
    tenant_id text NOT NULL, operation_id uuid NOT NULL, phase text NOT NULL CHECK (phase IN ('before','after')),
    company_id uuid NOT NULL, name text, revision integer NOT NULL CHECK (revision >= 0),
    actor_user_id text NOT NULL, authorization_revision bigint NOT NULL CHECK (authorization_revision > 0),
    reason text NOT NULL CHECK (length(btrim(reason)) > 0), recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    ${profileColumns}, PRIMARY KEY (tenant_id, operation_id, phase),
    FOREIGN KEY (tenant_id,company_id) REFERENCES leaf_whatsapp_company.companies (tenant_id,company_id) ON DELETE RESTRICT
  )`,
];

interface OrganizationRow {
  company_id: string;
  name: string;
  revision: number;
  kind: OrganizationProfile['kind'] | null;
  legal_name: string | null;
  registration_number: string | null;
  address: string | null;
  contact_number: string | null;
  contact_email: string | null;
  latitude: number | null;
  longitude: number | null;
  chairperson_name: string | null;
}
const columns =
  'kind,legal_name,registration_number,address,contact_number,contact_email,latitude,longitude,chairperson_name';
const qualifiedColumns = columns
  .split(',')
  .map((column) => `p.${column}`)
  .join(',');
const tenant = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value && !value.includes('\0'));
const writeSchema = z
  .object({
    tenantId: tenant,
    companyId: z
      .string()
      .uuid()
      .transform((value) => value.toLowerCase()),
    name,
    expectedRevision: z.number().int().min(0).max(2147483646),
    profile: organizationProfileSchema,
    actorUserId: z.string().regex(/^[a-f\d]{24}$/i),
    authorizationRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    operationId: z.string().uuid(),
    reason: text,
  })
  .strict();

export class OrganizationDirectoryError extends Error {
  constructor(
    readonly code:
      | 'ORGANIZATION_CONFLICT'
      | 'ORGANIZATION_NOT_FOUND'
      | 'ORGANIZATION_RECORD_INVALID',
  ) {
    super(code);
  }
}

function record(row: OrganizationRow): OrganizationRecord {
  const profile =
    row.kind === null
      ? null
      : organizationProfileSchema.parse({
          kind: row.kind,
          legalName: row.legal_name,
          registrationNumber: row.registration_number,
          address: row.address,
          contactNumber: row.contact_number,
          contactEmail: row.contact_email,
          latitude: row.latitude,
          longitude: row.longitude,
          chairpersonName: row.chairperson_name,
        });
  return {
    companyId: z.string().uuid().parse(row.company_id),
    name: name.parse(row.name),
    revision: z.number().int().positive().parse(row.revision),
    profile,
  };
}
function values(profile: OrganizationProfile | null): Array<string | number | null> {
  return profile === null
    ? Array.from({ length: 9 }, () => null)
    : [
        profile.kind,
        profile.legalName,
        profile.registrationNumber,
        profile.address,
        profile.contactNumber,
        profile.contactEmail,
        profile.latitude,
        profile.longitude,
        profile.chairpersonName,
      ];
}

/** Administrative business profiles only. Relationships never grant native resource access. */
export class OrganizationDirectoryStore {
  constructor(private readonly pool: LeafProjectDirectoryPool) {}

  async searchNames(tenantId: string, query: string): Promise<Array<{ companyId: string; name: string }>> {
    tenant.parse(tenantId);
    const search = z.string().trim().min(2).max(200).parse(query);
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ company_id: string; name: string }>(
        `SELECT company_id::text, name FROM leaf_whatsapp_company.companies
         WHERE tenant_id=$1 AND position(lower($2) in lower(name)) > 0
         ORDER BY name, company_id LIMIT 50`,
        [tenantId, search],
      );
      return result.rows.map((row) => ({ companyId: z.string().uuid().parse(row.company_id), name: name.parse(row.name) }));
    } finally { client.release(); }
  }

  async initialize(): Promise<void> {
    await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        organizationSchemaLockKey,
      ]);
      for (const statement of organizationDirectorySchema) await client.query(statement);
    });
  }

  async list(tenantId: string): Promise<OrganizationRecord[]> {
    tenant.parse(tenantId);
    const client = await this.pool.connect();
    try {
      const result = await client.query<OrganizationRow>(
        `SELECT c.company_id,c.name,c.revision,${qualifiedColumns}
        FROM leaf_whatsapp_company.companies c
        LEFT JOIN leaf_directory.organization_profiles p USING (tenant_id,company_id)
        WHERE c.tenant_id=$1 ORDER BY c.name,c.company_id`,
        [tenantId],
      );
      return result.rows.map(record);
    } finally {
      client.release();
    }
  }

  async save(input: OrganizationWrite): Promise<OrganizationRecord> {
    const change = writeSchema.parse(input);
    return this.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('founder-company-name:' || $1 || ':' || lower($2), 0))", [change.tenantId, change.name]);
      const found = await client.query<OrganizationRow>(
        `SELECT c.company_id,c.name,c.revision,${qualifiedColumns}
        FROM leaf_whatsapp_company.companies c
        LEFT JOIN leaf_directory.organization_profiles p USING (tenant_id,company_id)
        WHERE c.tenant_id=$1 AND c.company_id=$2 FOR UPDATE OF c`,
        [change.tenantId, change.companyId],
      );
      const previous = found.rows[0] ? record(found.rows[0]) : null;
      if ((previous?.revision ?? 0) !== change.expectedRevision)
        throw new OrganizationDirectoryError('ORGANIZATION_CONFLICT');
      if (!previous || previous.name !== change.name) {
        const sameName = await client.query('SELECT company_id FROM leaf_whatsapp_company.companies WHERE tenant_id=$1 AND lower(btrim(name))=lower($2) AND company_id<>$3 LIMIT 1', [change.tenantId, change.name, change.companyId]);
        if (sameName.rows.length) throw new OrganizationDirectoryError('ORGANIZATION_CONFLICT');
      }
      const revision = change.expectedRevision + 1;
      if (previous) {
        await client.query(
          `UPDATE leaf_whatsapp_company.companies SET name=$3,revision=$4,updated_at=clock_timestamp()
          WHERE tenant_id=$1 AND company_id=$2`,
          [change.tenantId, change.companyId, change.name, revision],
        );
      } else {
        await client.query(
          `INSERT INTO leaf_whatsapp_company.companies (tenant_id,company_id,name,revision,created_by_user_id)
          VALUES ($1,$2,$3,1,$4)`,
          [change.tenantId, change.companyId, change.name, change.actorUserId],
        );
      }
      await client.query(
        `INSERT INTO leaf_directory.organization_profiles (tenant_id,company_id,${columns})
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        ON CONFLICT (tenant_id,company_id) DO UPDATE SET ${columns
          .split(',')
          .map((column) => `${column}=EXCLUDED.${column}`)
          .join(',')}`,
        [change.tenantId, change.companyId, ...values(change.profile)],
      );
      const next = {
        companyId: change.companyId,
        name: change.name,
        revision,
        profile: change.profile,
      };
      await this.event(client, change, 'before', previous);
      await this.event(client, change, 'after', next);
      return next;
    });
  }

  private async event(
    client: LeafProjectDirectoryClient,
    change: OrganizationWrite,
    phase: 'before' | 'after',
    state: OrganizationRecord | null,
  ): Promise<void> {
    await client.query(
      `INSERT INTO leaf_directory.organization_events
      (tenant_id,operation_id,phase,company_id,name,revision,actor_user_id,authorization_revision,reason,${columns})
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [
        change.tenantId,
        change.operationId,
        phase,
        change.companyId,
        state?.name ?? null,
        state?.revision ?? 0,
        change.actorUserId,
        change.authorizationRevision,
        change.reason,
        ...values(state?.profile ?? null),
      ],
    );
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
        throw Object.assign(new Error('ORGANIZATION_ROLLBACK_FAILED'), {
          cause: error,
          rollbackError,
        });
      }
      if (error instanceof Error && 'code' in error && error.code === '23505') {
        throw Object.assign(new OrganizationDirectoryError('ORGANIZATION_CONFLICT'), {
          cause: error,
        });
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
