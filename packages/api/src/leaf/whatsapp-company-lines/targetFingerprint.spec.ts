import type { PostgresClient, PostgresPool, PostgresQueryResult } from './postgres';
import { PostgresTransactionRollbackError } from './postgres';
import { fingerprintWhatsAppCompanyLineGeneration } from './targetFingerprint';

const scope = {
  tenantId: 'tenant-one',
  lineId: '11111111-1111-4111-8111-111111111111',
  identityGeneration: 2,
};
const tables = [
  'source_state',
  'chats',
  'messages',
  'contacts',
  'chat_preferences',
  'analysis_work_items',
  'analysis_checkpoints',
];

class FingerprintPool implements PostgresPool {
  readonly calls: Array<{ text: string; values?: unknown[] }> = [];
  readonly releases: Array<Error | boolean | undefined> = [];
  missingTable: string | undefined;
  rowDigest = 'a'.repeat(64);
  failReadOnly = false;
  failFetch = false;
  failRollback = false;
  private currentTable = '';
  private fetched = false;

  async connect(): Promise<PostgresClient> {
    return {
      query: async <Row extends object = object>(text: string, values?: unknown[]) => {
        this.calls.push({ text, values });
        if (text === 'ROLLBACK' && this.failRollback) throw new Error('rollback failed');
        if (text.includes('current_setting')) {
          return {
            rows: [{ read_only: this.failReadOnly ? 'off' : 'on' }],
            rowCount: 1,
          } as PostgresQueryResult<Row>;
        }
        if (text.includes('information_schema.columns')) {
          const rows = tables
            .filter((table_name) => table_name !== this.missingTable)
            .flatMap((table_name) =>
              ['tenant_id', 'line_id', 'identity_generation'].map((column_name) => ({
                table_name,
                column_name,
                udt_schema: 'pg_catalog',
                udt_name: 'text',
                is_nullable: 'NO',
              })),
            );
          return { rows, rowCount: rows.length } as PostgresQueryResult<Row>;
        }
        if (text.includes('SELECT c.relkind')) {
          return { rows: [{ relkind: 'r' }], rowCount: 1 } as PostgresQueryResult<Row>;
        }
        if (text.startsWith('DECLARE leaf_wa_target_fingerprint')) {
          this.currentTable = text.match(/FROM leaf_whatsapp_company\.([a-z_]+)/)?.[1] ?? '';
          this.fetched = false;
          return { rows: [], rowCount: 0 } as PostgresQueryResult<Row>;
        }
        if (text.startsWith('FETCH FORWARD')) {
          if (this.failFetch) throw new Error('fetch failed');
          if (this.fetched || this.currentTable !== 'messages') {
            return { rows: [], rowCount: 0 } as PostgresQueryResult<Row>;
          }
          this.fetched = true;
          return { rows: [{ digest: this.rowDigest }], rowCount: 1 } as PostgresQueryResult<Row>;
        }
        return { rows: [], rowCount: 0 } as PostgresQueryResult<Row>;
      },
      release: (error?: Error | boolean) => this.releases.push(error),
    };
  }
}

describe('company-line generation fingerprint', () => {
  test('scopes seven target tables in one read-only transaction and leaves migration unverified', async () => {
    const pool = new FingerprintPool();
    const receipt = await fingerprintWhatsAppCompanyLineGeneration(pool, scope);
    expect(pool.calls[0]?.text).toBe('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(pool.calls[pool.calls.length - 1]?.text).toBe('ROLLBACK');
    expect(pool.releases).toEqual([false]);
    expect(receipt.tables.map(({ table }) => table)).toEqual(tables);
    expect(receipt.tables.find(({ table }) => table === 'messages')?.count).toBe('1');
    expect(receipt.tables.find(({ table }) => table === 'chats')?.count).toBe('0');
    expect(receipt).toMatchObject({
      knownTablesComplete: true,
      inventoryComplete: false,
      migrationEquivalenceVerified: false,
      migrationWriteAuthorized: false,
    });
    expect(
      pool.calls
        .filter(({ text }) => text.startsWith('DECLARE'))
        .every(
          ({ values }) =>
            JSON.stringify(values) ===
            JSON.stringify([scope.tenantId, scope.lineId, scope.identityGeneration]),
        ),
    ).toBe(true);
  });

  test('detects a same-count row digest change', async () => {
    const before = new FingerprintPool();
    const after = new FingerprintPool();
    after.rowDigest = 'b'.repeat(64);
    const first = await fingerprintWhatsAppCompanyLineGeneration(before, scope);
    const second = await fingerprintWhatsAppCompanyLineGeneration(after, scope);
    expect(first.tables.find(({ table }) => table === 'messages')?.count).toBe('1');
    expect(second.tables.find(({ table }) => table === 'messages')?.count).toBe('1');
    expect(first.tables.find(({ table }) => table === 'messages')?.sha256).not.toBe(
      second.tables.find(({ table }) => table === 'messages')?.sha256,
    );
  });

  test('represents a missing table as a gap rather than zero', async () => {
    const pool = new FingerprintPool();
    pool.missingTable = 'contacts';
    const receipt = await fingerprintWhatsAppCompanyLineGeneration(pool, scope);
    expect(receipt.tables.find(({ table }) => table === 'contacts')).toEqual({
      table: 'contacts',
      status: 'schema_gap',
      count: null,
      sha256: null,
    });
    expect(receipt.knownTablesComplete).toBe(false);
  });

  test('rejects an invalid scope before connecting', async () => {
    const pool = new FingerprintPool();
    await expect(
      fingerprintWhatsAppCompanyLineGeneration(pool, { ...scope, identityGeneration: 0 }),
    ).rejects.toThrow('COMPANY_LINE_FINGERPRINT_SCOPE_INVALID');
    expect(pool.calls).toEqual([]);
  });

  test('fails closed and discards a client when rollback also fails', async () => {
    const pool = new FingerprintPool();
    pool.failFetch = true;
    pool.failRollback = true;
    await expect(fingerprintWhatsAppCompanyLineGeneration(pool, scope)).rejects.toBeInstanceOf(
      PostgresTransactionRollbackError,
    );
    expect(pool.releases).toEqual([true]);
  });
});
