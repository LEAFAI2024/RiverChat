import type { Pool } from 'pg';
import {
  bootstrapWhatsAppCompanyLineSchema,
  COMPANY_LINE_SCHEMA_BOOTSTRAP,
  type PostgresPool,
} from './postgres';

const acceptsApplicationPool: (pool: Pool) => Promise<void> = bootstrapWhatsAppCompanyLineSchema;
void acceptsApplicationPool;

interface QueryCall {
  readonly queryText: string;
  readonly values?: string[];
}

class TestPostgresPool implements PostgresPool {
  readonly calls: QueryCall[] = [];
  released = false;
  failureQuery: string | undefined;
  failure: Error | undefined;
  rollbackFailure: Error | undefined;
  connectFailure: Error | undefined;

  async connect() {
    if (this.connectFailure) {
      throw this.connectFailure;
    }
    return {
      query: async (queryText: string, values?: string[]) => {
        this.calls.push({ queryText, values });
        if (queryText === this.failureQuery && this.failure) {
          throw this.failure;
        }
        if (queryText === 'ROLLBACK' && this.rollbackFailure) {
          throw this.rollbackFailure;
        }
      },
      release: () => {
        this.released = true;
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
    expect(pool.released).toBe(true);
  });

  test('keeps the schema tenant-owned, unassigned-capable, and separate from legacy WhatsApp data', () => {
    const statements = COMPANY_LINE_SCHEMA_BOOTSTRAP.join('\n');

    expect(statements).toContain('PRIMARY KEY (tenant_id, line_id)');
    expect(statements).toContain('PRIMARY KEY (tenant_id, staff_profile_id)');
    expect(statements).toContain('PRIMARY KEY (tenant_id, line_id, generation)');
    expect(statements).toContain('identity_generation_events');
    expect(statements).toContain('e164_phone_number IS NOT NULL');
    expect(statements).toContain('previous_staff_profile_id uuid');
    expect(statements).toContain('assigned_staff_profile_id uuid');
    expect(statements).toContain('platform_user_id text');
    expect(statements).toContain('ON DELETE RESTRICT');
    expect(statements).not.toContain('ON DELETE CASCADE');
    expect(statements).not.toContain('river_user_id');
    expect(statements).not.toMatch(/(?:ALTER|DROP)\s+TABLE\s+leaf_whatsapp\./i);
    expect(statements).not.toMatch(
      /(?:CREATE|ALTER|DROP)\s+TABLE\s+leaf_whatsapp\.(?:accounts|chats|messages)/i,
    );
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
  });

  test('reports both schema and rollback failures instead of hiding either one', async () => {
    const pool = new TestPostgresPool();
    const databaseError = new Error('schema creation failed');
    const rollbackError = new Error('rollback failed');
    pool.failureQuery = COMPANY_LINE_SCHEMA_BOOTSTRAP[2];
    pool.failure = databaseError;
    pool.rollbackFailure = rollbackError;

    await expect(bootstrapWhatsAppCompanyLineSchema(pool)).rejects.toMatchObject({
      errors: [databaseError, rollbackError],
    });

    expect(pool.released).toBe(true);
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
