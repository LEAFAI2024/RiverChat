import { z } from 'zod';
import type { LeafProjectDirectoryClient, LeafProjectDirectoryPool } from './leafProjectDirectory';
import { organizationSchemaLockKey } from './organizationDirectory';

const tenant = z.string().trim().min(1).max(256);
const user = z.string().regex(/^[a-f\d]{24}$/);
const company = z.string().uuid().transform((value) => value.toLowerCase());
const submitSchema = z.object({ tenantId: tenant, companyId: company, userId: user, requestId: z.string().uuid() }).strict();
const decideSchema = submitSchema.extend({
  actorUserId: user, policyRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  decision: z.enum(['approved', 'rejected']), operationId: z.string().uuid(),
}).strict();

export interface OrganizationJoinRequest {
  requestId: string;
  companyId: string;
  userId: string;
  status: 'pending' | 'approved' | 'rejected';
}
export interface OrganizationJoinSubmission { tenantId: string; companyId: string; userId: string; requestId: string; }
export interface OrganizationJoinDecision extends OrganizationJoinSubmission { actorUserId: string; policyRevision: number; decision: 'approved' | 'rejected'; operationId: string; }
interface RequestRow { request_id: string; company_id: string; user_id: string; status: OrganizationJoinRequest['status']; }
const fromRow = (row: RequestRow): OrganizationJoinRequest => ({ requestId: row.request_id, companyId: row.company_id, userId: row.user_id, status: row.status });
export class OrganizationJoinRequestError extends Error {
  constructor(readonly code: 'JOIN_REQUEST_CONFLICT' | 'JOIN_REQUEST_NOT_FOUND' | 'ORGANIZATION_NOT_FOUND') { super(code); }
}

/** Business requests carry no login, role, or Project grants. Authorization is enforced by the caller. */
export class OrganizationJoinRequestStore {
  constructor(private readonly pool: LeafProjectDirectoryPool) {}
  async initialize(): Promise<void> {
    await this.transaction(async (db) => {
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [organizationSchemaLockKey]);
      await db.query(`CREATE TABLE IF NOT EXISTS leaf_directory.organization_join_requests (
        tenant_id text NOT NULL, request_id uuid NOT NULL, company_id uuid NOT NULL,
        user_id text NOT NULL CHECK (user_id ~ '^[a-f0-9]{24}$'),
        status text NOT NULL CHECK (status IN ('pending','approved','rejected')),
        reviewer_user_id text, authorization_revision bigint, operation_id uuid,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(), decided_at timestamptz,
        PRIMARY KEY (tenant_id,request_id),
        FOREIGN KEY (tenant_id,company_id) REFERENCES leaf_whatsapp_company.companies (tenant_id,company_id) ON DELETE RESTRICT
      )`);
      await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS organization_join_requests_pending
        ON leaf_directory.organization_join_requests (tenant_id,company_id,user_id) WHERE status='pending'`);
      await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS organization_join_requests_operation
        ON leaf_directory.organization_join_requests (tenant_id,operation_id) WHERE operation_id IS NOT NULL`);
    });
  }
  async submit(input: OrganizationJoinSubmission): Promise<OrganizationJoinRequest> {
    const value = submitSchema.parse(input);
    return this.transaction(async (db) => {
      const found = await db.query('SELECT company_id FROM leaf_whatsapp_company.companies WHERE tenant_id=$1 AND company_id=$2 FOR SHARE', [value.tenantId, value.companyId]);
      if (found.rows.length !== 1) throw new OrganizationJoinRequestError('ORGANIZATION_NOT_FOUND');
      const result = await db.query<RequestRow>(`INSERT INTO leaf_directory.organization_join_requests
        (tenant_id,request_id,company_id,user_id,status) VALUES ($1,$2,$3,$4,'pending')
        ON CONFLICT (tenant_id,request_id) DO NOTHING
        RETURNING request_id,company_id,user_id,status`, [value.tenantId, value.requestId, value.companyId, value.userId]);
      if (result.rows.length) return fromRow(result.rows[0]);
      const previous = await db.query<RequestRow>(`SELECT request_id,company_id,user_id,status FROM leaf_directory.organization_join_requests
        WHERE tenant_id=$1 AND request_id=$2 AND company_id=$3 AND user_id=$4`, [value.tenantId, value.requestId, value.companyId, value.userId]);
      if (previous.rows.length !== 1) throw new OrganizationJoinRequestError('JOIN_REQUEST_CONFLICT');
      return fromRow(previous.rows[0]);
    });
  }
  async listPending(tenantId: string, companyId: string): Promise<OrganizationJoinRequest[]> {
    const values = { tenantId: tenant.parse(tenantId), companyId: company.parse(companyId) };
    const db = await this.pool.connect();
    try {
      const rows = await db.query<RequestRow>(`SELECT request_id,company_id,user_id,status FROM leaf_directory.organization_join_requests
        WHERE tenant_id=$1 AND company_id=$2 AND status='pending' ORDER BY created_at,request_id`, [values.tenantId, values.companyId]);
      return rows.rows.map(fromRow);
    } finally { db.release(); }
  }
  async listForUser(tenantId: string, userId: string): Promise<OrganizationJoinRequest[]> {
    const validTenant = tenant.parse(tenantId);
    const validUser = user.parse(userId);
    const db = await this.pool.connect();
    try {
      const rows = await db.query<RequestRow>(`SELECT request_id,company_id,user_id,status FROM leaf_directory.organization_join_requests
        WHERE tenant_id=$1 AND user_id=$2 ORDER BY created_at DESC,request_id`, [validTenant, validUser]);
      return rows.rows.map(fromRow);
    } finally { db.release(); }
  }
  async decide(input: OrganizationJoinDecision): Promise<OrganizationJoinRequest> {
    const value = decideSchema.parse(input);
    return this.transaction(async (db) => {
      const found = await db.query<RequestRow>(`SELECT request_id,company_id,user_id,status FROM leaf_directory.organization_join_requests
        WHERE tenant_id=$1 AND request_id=$2 AND company_id=$3 AND user_id=$4 FOR UPDATE`,
        [value.tenantId, value.requestId, value.companyId, value.userId]);
      const request = found.rows[0];
      if (!request) throw new OrganizationJoinRequestError('JOIN_REQUEST_NOT_FOUND');
      if (request.status !== 'pending') throw new OrganizationJoinRequestError('JOIN_REQUEST_CONFLICT');
      if (value.decision === 'approved') {
        await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`organization-member:${value.tenantId}:${value.companyId}:${value.userId}`]);
        const current = await db.query<{ relationship: string; title: string | null; active: boolean; revision: number }>(
          `SELECT relationship,title,active,revision FROM leaf_directory.organization_memberships WHERE tenant_id=$1 AND company_id=$2 AND user_id=$3 FOR UPDATE`,
          [value.tenantId, value.companyId, value.userId]);
        const previous = current.rows[0];
        if (previous?.active) throw new OrganizationJoinRequestError('JOIN_REQUEST_CONFLICT');
        const revision = previous ? previous.revision + 1 : 1;
        const saved = previous
          ? await db.query(`UPDATE leaf_directory.organization_memberships SET active=true,revision=$4,updated_at=clock_timestamp()
              WHERE tenant_id=$1 AND company_id=$2 AND user_id=$3 AND revision=$5 AND active=false RETURNING user_id`,
              [value.tenantId, value.companyId, value.userId, revision, previous.revision])
          : await db.query(`INSERT INTO leaf_directory.organization_memberships
              (tenant_id,company_id,user_id,relationship,title,active,revision) VALUES ($1,$2,$3,'affiliated',NULL,true,1)
              ON CONFLICT (tenant_id,company_id,user_id) DO NOTHING RETURNING user_id`, [value.tenantId, value.companyId, value.userId]);
        if (saved.rows.length !== 1) throw new OrganizationJoinRequestError('JOIN_REQUEST_CONFLICT');
        await db.query(`INSERT INTO leaf_directory.organization_membership_events
          (tenant_id,operation_id,company_id,user_id,actor_user_id,authorization_revision,expected_revision,
           previous_relationship,previous_title,previous_active,relationship,title,active,revision,reason)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true,$13,'Company join request approved')`,
          [value.tenantId, value.operationId, value.companyId, value.userId, value.actorUserId, value.policyRevision,
            previous?.revision ?? 0, previous?.relationship ?? null, previous?.title ?? null, previous?.active ?? null,
            previous?.relationship ?? 'affiliated', previous?.title ?? null, revision]);
      }
      const updated = await db.query<RequestRow>(`UPDATE leaf_directory.organization_join_requests SET status=$5,
        reviewer_user_id=$6,authorization_revision=$7,operation_id=$8,decided_at=clock_timestamp()
        WHERE tenant_id=$1 AND request_id=$2 AND company_id=$3 AND user_id=$4 AND status='pending'
        RETURNING request_id,company_id,user_id,status`, [value.tenantId, value.requestId, value.companyId, value.userId, value.decision, value.actorUserId, value.policyRevision, value.operationId]);
      if (updated.rows.length !== 1) throw new OrganizationJoinRequestError('JOIN_REQUEST_CONFLICT');
      return fromRow(updated.rows[0]);
    });
  }
  private async transaction<T>(action: (db: LeafProjectDirectoryClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try { await db.query('BEGIN'); const result = await action(db); await db.query('COMMIT'); return result; }
    catch (error) {
      try { await db.query('ROLLBACK'); } catch (rollbackError) { throw Object.assign(new Error('JOIN_REQUEST_ROLLBACK_FAILED'), { cause: error, rollbackError }); }
      if (error instanceof Error && 'code' in error && error.code === '23505') throw new OrganizationJoinRequestError('JOIN_REQUEST_CONFLICT');
      throw error;
    } finally { db.release(); }
  }
}
