import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { LeafProjectDirectoryClient, LeafProjectDirectoryPool } from './leafProjectDirectory';
import type { OrganizationProfile } from './organizationDirectory';
import { organizationProfileSchema, organizationSchemaLockKey } from './organizationDirectory';

export interface FounderIntent {
  tenantId: string; companyId: string; userId: string; operationId: string; status: 'pending' | 'complete';
}
export interface FounderCreateInput extends Omit<FounderIntent, 'status'> {
  name: string; profile: OrganizationProfile; policyRevision: number;
}
const inputSchema = z.object({
  tenantId: z.string().trim().min(1).max(256), companyId: z.string().uuid().transform((x) => x.toLowerCase()),
  userId: z.string().regex(/^[a-f\d]{24}$/), operationId: z.string().uuid(),
  name: z.string().trim().min(1).max(200), profile: organizationProfileSchema,
  policyRevision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict();
export class FounderError extends Error {
  constructor(readonly code: 'FOUNDER_CONFLICT' | 'FOUNDER_NOT_FOUND') { super(code); }
}
interface IntentRow { tenant_id: string; company_id: string; user_id: string; operation_id: string; status: FounderIntent['status']; input_hash?: string; }
const record = (r: IntentRow): FounderIntent => ({ tenantId: r.tenant_id, companyId: r.company_id, userId: r.user_id, operationId: r.operation_id, status: r.status });

/** A founder intent can only be recorded in the transaction which creates a new company. */
export class OrganizationFounderStore {
  constructor(private readonly pool: LeafProjectDirectoryPool) {}
  async initialize(): Promise<void> {
    await this.transaction(async (db) => {
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [organizationSchemaLockKey]);
      await db.query(`CREATE TABLE IF NOT EXISTS leaf_directory.organization_founder_intents (
        tenant_id text NOT NULL, company_id uuid NOT NULL, user_id text NOT NULL CHECK(user_id ~ '^[a-f0-9]{24}$'),
        operation_id uuid NOT NULL, input_hash text NOT NULL CHECK(input_hash ~ '^[a-f0-9]{64}$'), status text NOT NULL CHECK(status IN ('pending','complete')),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(), completed_at timestamptz,
        PRIMARY KEY (tenant_id,company_id), UNIQUE (tenant_id,operation_id),
        FOREIGN KEY (tenant_id,company_id) REFERENCES leaf_whatsapp_company.companies (tenant_id,company_id) ON DELETE RESTRICT
      )`);
    });
  }
  async create(input: FounderCreateInput): Promise<FounderIntent> {
    const v = inputSchema.parse(input);
    const inputHash = createHash('sha256').update(JSON.stringify({ tenantId:v.tenantId, companyId:v.companyId, userId:v.userId, operationId:v.operationId, name:v.name, profile:v.profile })).digest('hex');
    return this.transaction(async (db) => {
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`founder-operation:${v.tenantId}:${v.operationId}`]);
      const previous = await db.query<IntentRow>('SELECT tenant_id,company_id,user_id,operation_id,status,input_hash FROM leaf_directory.organization_founder_intents WHERE tenant_id=$1 AND operation_id=$2 FOR UPDATE', [v.tenantId,v.operationId]);
      if (previous.rows[0]) {
        if (previous.rows[0].input_hash !== inputHash) throw new FounderError('FOUNDER_CONFLICT');
        return record(previous.rows[0]);
      }
      await db.query("SELECT pg_advisory_xact_lock(hashtextextended('founder-company-name:' || $1 || ':' || lower($2), 0))", [v.tenantId, v.name]);
      const existing = await db.query('SELECT company_id FROM leaf_whatsapp_company.companies WHERE tenant_id=$1 AND lower(btrim(name))=lower($2) LIMIT 1', [v.tenantId, v.name]);
      if (existing.rows.length) throw new FounderError('FOUNDER_CONFLICT');
      await db.query('INSERT INTO leaf_whatsapp_company.companies (tenant_id,company_id,name,revision,created_by_user_id) VALUES ($1,$2,$3,1,$4)', [v.tenantId, v.companyId, v.name, v.userId]);
      const p = v.profile;
      const fields = [p.kind,p.legalName,p.registrationNumber,p.address,p.contactNumber,p.contactEmail,p.latitude,p.longitude,p.chairpersonName];
      await db.query(`INSERT INTO leaf_directory.organization_profiles (tenant_id,company_id,kind,legal_name,registration_number,address,contact_number,contact_email,latitude,longitude,chairperson_name)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [v.tenantId, v.companyId, ...fields]);
      await db.query(`INSERT INTO leaf_directory.organization_memberships (tenant_id,company_id,user_id,relationship,title,active,revision)
        VALUES ($1,$2,$3,'affiliated',NULL,true,1)`, [v.tenantId,v.companyId,v.userId]);
      await db.query(`INSERT INTO leaf_directory.organization_membership_events
        (tenant_id,operation_id,company_id,user_id,actor_user_id,authorization_revision,expected_revision,relationship,title,active,revision,reason)
        VALUES ($1,$2,$3,$4,$4,$5,0,'affiliated',NULL,true,1,'New company founder registration')`,
        [v.tenantId,v.operationId,v.companyId,v.userId,v.policyRevision]);
      for (const phase of ['before', 'after'] as const) {
        await db.query(`INSERT INTO leaf_directory.organization_events (tenant_id,operation_id,phase,company_id,name,revision,actor_user_id,authorization_revision,reason,kind,legal_name,registration_number,address,contact_number,contact_email,latitude,longitude,chairperson_name)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'New company founder registration',$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
          [v.tenantId,v.operationId,phase,v.companyId,phase === 'before' ? null : v.name,phase === 'before' ? 0 : 1,v.userId,v.policyRevision,...(phase === 'before' ? Array(9).fill(null) : fields)]);
      }
      const result = await db.query<IntentRow>(`INSERT INTO leaf_directory.organization_founder_intents (tenant_id,company_id,user_id,operation_id,input_hash,status)
        VALUES ($1,$2,$3,$4,$5,'pending') RETURNING tenant_id,company_id,user_id,operation_id,status`, [v.tenantId,v.companyId,v.userId,v.operationId,inputHash]);
      return record(result.rows[0]);
    });
  }
  async read(tenantId: string, companyId: string, userId: string, operationId: string): Promise<FounderIntent | null> {
    const v = inputSchema.pick({tenantId:true,companyId:true,userId:true,operationId:true}).parse({tenantId,companyId,userId,operationId});
    const db = await this.pool.connect();
    try { const result = await db.query<IntentRow>('SELECT tenant_id,company_id,user_id,operation_id,status FROM leaf_directory.organization_founder_intents WHERE tenant_id=$1 AND company_id=$2 AND user_id=$3 AND operation_id=$4', [v.tenantId,v.companyId,v.userId,v.operationId]); return result.rows[0] ? record(result.rows[0]) : null; }
    finally { db.release(); }
  }
  async complete(tenantId: string, companyId: string, userId: string, operationId: string, verifyReceipt: () => Promise<boolean>): Promise<FounderIntent> {
    const v = inputSchema.pick({tenantId:true,companyId:true,userId:true,operationId:true}).parse({tenantId,companyId,userId,operationId});
    if (typeof verifyReceipt !== 'function') throw new FounderError('FOUNDER_CONFLICT');
    return this.transaction(async (db) => {
      const result = await db.query<IntentRow>('SELECT tenant_id,company_id,user_id,operation_id,status FROM leaf_directory.organization_founder_intents WHERE tenant_id=$1 AND company_id=$2 AND user_id=$3 AND operation_id=$4 FOR UPDATE', [v.tenantId,v.companyId,v.userId,v.operationId]);
      const intent = result.rows[0];
      if (!intent) throw new FounderError('FOUNDER_NOT_FOUND');
      if (intent.status === 'complete') return record(intent);
      if (!(await verifyReceipt())) throw new FounderError('FOUNDER_CONFLICT');
      const updated = await db.query<IntentRow>(`UPDATE leaf_directory.organization_founder_intents SET status='complete',completed_at=clock_timestamp()
        WHERE tenant_id=$1 AND company_id=$2 AND user_id=$3 AND operation_id=$4 AND status='pending'
        RETURNING tenant_id,company_id,user_id,operation_id,status`, [v.tenantId,v.companyId,v.userId,v.operationId]);
      if (updated.rows.length !== 1) throw new FounderError('FOUNDER_CONFLICT');
      return record(updated.rows[0]);
    });
  }
  private async transaction<T>(action: (db: LeafProjectDirectoryClient) => Promise<T>): Promise<T> {
    const db = await this.pool.connect();
    try { await db.query('BEGIN'); const result = await action(db); await db.query('COMMIT'); return result; }
    catch (error) { try { await db.query('ROLLBACK'); } catch (rollbackError) { throw Object.assign(new Error('FOUNDER_ROLLBACK_FAILED'), { cause: error, rollbackError }); }
      if (error instanceof Error && 'code' in error && error.code === '23505') throw new FounderError('FOUNDER_CONFLICT'); throw error;
    } finally { db.release(); }
  }
}
