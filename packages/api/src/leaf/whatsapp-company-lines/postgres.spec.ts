import type { Pool } from 'pg';
import {
  bootstrapWhatsAppCompanyLineSchema,
  COMPANY_LINE_SCHEMA_BOOTSTRAP,
  type PostgresPool,
  type PostgresQueryResult,
} from './postgres';

const acceptsApplicationPool: (pool: Pool) => Promise<void> = bootstrapWhatsAppCompanyLineSchema;
void acceptsApplicationPool;

interface QueryCall {
  readonly queryText: string;
  readonly values?: unknown[];
}

class TestPostgresPool implements PostgresPool {
  readonly calls: QueryCall[] = [];
  released = false;
  failureQuery: string | undefined;
  failure: Error | undefined;
  rollbackFailure: Error | undefined;
  connectFailure: Error | undefined;
  readonly releaseErrors: Array<Error | boolean | undefined> = [];

  async connect() {
    if (this.connectFailure) {
      throw this.connectFailure;
    }
    return {
      query: async <Row extends object = object>(
        queryText: string,
        values?: unknown[],
      ): Promise<PostgresQueryResult<Row>> => {
        this.calls.push({ queryText, values });
        if (queryText === this.failureQuery && this.failure) {
          throw this.failure;
        }
        if (queryText === 'ROLLBACK' && this.rollbackFailure) {
          throw this.rollbackFailure;
        }
        return { rows: [], rowCount: 0 };
      },
      release: (error?: Error | boolean) => {
        this.released = true;
        this.releaseErrors.push(error);
      },
    };
  }
}

describe('WhatsApp company-line PostgreSQL schema bootstrap', () => {
  test('creates only isolated company-line metadata in one locked transaction', async () => {
    const pool = new TestPostgresPool();

    await bootstrapWhatsAppCompanyLineSchema(pool);

    expect(pool.calls[0].queryText).toBe('BEGIN');
    expect(pool.calls[1]).toEqual({
      queryText: 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      values: ['leaf-whatsapp-company-lines:schema-bootstrap:v1'],
    });
    expect(pool.calls.slice(2, -1).map(({ queryText }) => queryText)).toEqual([
      ...COMPANY_LINE_SCHEMA_BOOTSTRAP,
    ]);
    expect(pool.calls[pool.calls.length - 1].queryText).toBe('COMMIT');
    expect(pool.calls.some(({ queryText }) => queryText === 'ROLLBACK')).toBe(false);
    const identityConfirmationConstraint = pool.calls.find(({ queryText }) =>
      queryText.includes('ADD CONSTRAINT company_line_identity_confirmation_required'),
    );
    expect(identityConfirmationConstraint?.queryText).toContain('NOT VALID');
    expect(
      pool.calls.filter(({ queryText }) =>
        /\bVALIDATE\s+CONSTRAINT\s+company_line_identity_confirmation_required\b/i.test(queryText),
      ),
    ).toEqual([]);
    const executedStatements = pool.calls.map(({ queryText }) => queryText).join('\n');
    expect(executedStatements).not.toMatch(
      /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO)\s+leaf_whatsapp_company\.identity_generations\b/i,
    );
    expect(
      pool.calls.filter(({ queryText }) => /^\s*(?:INSERT|UPDATE|DELETE|MERGE)\b/i.test(queryText)),
    ).toEqual([]);
    expect(pool.released).toBe(true);
    expect(pool.releaseErrors).toEqual([undefined]);
  });

  test('keeps the schema tenant-owned, unassigned-capable, and separate from legacy WhatsApp data', () => {
    const statements = COMPANY_LINE_SCHEMA_BOOTSTRAP.join('\n');

    expect(statements).toContain('PRIMARY KEY (tenant_id, line_id)');
    expect(statements).toContain('PRIMARY KEY (tenant_id, staff_profile_id)');
    expect(statements).toContain('PRIMARY KEY (tenant_id, platform_user_id)');
    expect(statements).toContain('offboarded_platform_users');
    expect(statements).toContain('PRIMARY KEY (tenant_id, line_id, generation)');
    expect(statements).toContain('identity_generation_events');
    expect(statements).toContain('e164_phone_number IS NOT NULL');
    expect(statements).toContain('verified_by_user_id');
    expect(statements).toContain('verification_reference');
    expect(statements).toContain('ADD COLUMN IF NOT EXISTS observed_name_at timestamptz');
    expect(statements).toContain(
      'ADD COLUMN IF NOT EXISTS observed_name_message_id text COLLATE "C"',
    );
    expect(statements).toContain('previous_staff_profile_id uuid');
    expect(statements).toContain('assigned_staff_profile_id uuid');
    expect(statements).toContain('platform_user_id text');
    expect(statements).toContain('ON DELETE RESTRICT');
    expect(statements).not.toContain('ON DELETE CASCADE');
    const ownershipTables = COMPANY_LINE_SCHEMA_BOOTSTRAP.filter((statement) =>
      /CREATE TABLE IF NOT EXISTS leaf_whatsapp_company\.(?:lines|identity_generations|staff_profiles|offboarded_platform_users|staff_profile_events|line_assignment_events|source_state|source_scan_state|chats|messages|contacts|chat_preferences|analysis_work_items|analysis_checkpoints)/.test(
        statement,
      ),
    ).join('\n');
    expect(ownershipTables).not.toContain('river_user_id');
    // The append-only legacy ledger must retain the old source scope for review, but this
    // identifier is never an ownership key on the company-line tables.
    expect(statements).toContain('source_river_user_id');
    expect(statements).toContain('verified_identity_evidence jsonb');
    expect(statements).toContain('inventory_gaps jsonb NOT NULL DEFAULT');
    const verifiedEvidenceConstraint = COMPANY_LINE_SCHEMA_BOOTSTRAP.find((statement) =>
      statement.includes('company_line_migration_verified_quarantine_evidence'),
    );
    expect(verifiedEvidenceConstraint).toContain("identity_evidence_status = 'verified'");
    expect(statements).toContain(
      'migration_write_authorized boolean NOT NULL DEFAULT false CHECK (NOT migration_write_authorized)',
    );
    expect(statements).not.toMatch(/(?:ALTER|DROP)\s+TABLE\s+leaf_whatsapp\./i);
    expect(statements).not.toMatch(
      /(?:CREATE|ALTER|DROP)\s+TABLE\s+leaf_whatsapp\.(?:accounts|chats|messages)/i,
    );
  });

  test('does not update existing contact rows during schema bootstrap', async () => {
    const pool = new TestPostgresPool();

    await bootstrapWhatsAppCompanyLineSchema(pool);

    const executedStatements = pool.calls.map(({ queryText }) => queryText).join('\n');
    expect(executedStatements).not.toMatch(/\bUPDATE\s+leaf_whatsapp_company\.contacts\b/i);
    expect(
      pool.calls.filter(({ queryText }) => /^\s*(?:INSERT|UPDATE|DELETE|MERGE)\b/i.test(queryText)),
    ).toEqual([]);
  });

  test('rolls back and rethrows the original database error when schema creation fails', async () => {
    const pool = new TestPostgresPool();
    const databaseError = new Error('schema permission denied');
    pool.failureQuery = COMPANY_LINE_SCHEMA_BOOTSTRAP[2];
    pool.failure = databaseError;

    await expect(bootstrapWhatsAppCompanyLineSchema(pool)).rejects.toBe(databaseError);

    expect(pool.calls[pool.calls.length - 1].queryText).toBe('ROLLBACK');
    expect(pool.calls.some(({ queryText }) => queryText === 'COMMIT')).toBe(false);
    expect(pool.released).toBe(true);
    expect(pool.releaseErrors).toEqual([undefined]);
  });

  test('reports both schema and rollback failures instead of hiding either one', async () => {
    const pool = new TestPostgresPool();
    const databaseError = new Error('schema creation failed');
    const rollbackError = new Error('rollback failed');
    pool.failureQuery = COMPANY_LINE_SCHEMA_BOOTSTRAP[2];
    pool.failure = databaseError;
    pool.rollbackFailure = rollbackError;

    await expect(bootstrapWhatsAppCompanyLineSchema(pool)).rejects.toMatchObject({
      transactionError: databaseError,
      rollbackError,
      name: 'PostgresTransactionRollbackError',
    });

    expect(pool.released).toBe(true);
    expect(pool.releaseErrors).toEqual([rollbackError]);
  });

  test('propagates connection failure without claiming a transaction started', async () => {
    const pool = new TestPostgresPool();
    const connectionError = new Error('database connection failed');
    pool.connectFailure = connectionError;

    await expect(bootstrapWhatsAppCompanyLineSchema(pool)).rejects.toBe(connectionError);
    expect(pool.calls).toHaveLength(0);
    expect(pool.released).toBe(false);
  });
});
