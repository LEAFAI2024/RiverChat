import type { PostgresClient, PostgresPool, PostgresQueryResult } from './postgres';
import { buildLegacyWhatsAppMigrationLedger } from './migration';
import { inventoryLegacyWhatsAppSources } from './legacyInventory';

const tenantId = 'tenant-inventory-test';
const accountId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

interface QueryCall {
  readonly text: string;
  readonly values?: unknown[];
}

class InventoryPool implements PostgresPool {
  readonly calls: QueryCall[] = [];
  released: (Error | boolean | undefined)[] = [];
  failOn: string | undefined;
  missingTable: string | undefined;
  missingScopeColumn: { table: string; column: string } | undefined;
  orphanedScope: { tenant_id: string; river_user_id: string; account_id: string } | undefined;
  noScopes = false;

  async connect(): Promise<PostgresClient> {
    const client: PostgresClient = {
      query: async <Row extends object = object>(text: string, values?: unknown[]) => {
        this.calls.push({ text, values });
        if (text === this.failOn) throw new Error('inventory query failed');
        if (text.includes('information_schema.columns')) {
          const tableNames = values?.[0] as string[];
          return {
            rows: tableNames
              .filter((table_name) => table_name !== this.missingTable)
              .flatMap((table_name) =>
                ['tenant_id', 'river_user_id', 'account_id']
                  .filter(
                    (column_name) =>
                      table_name !== this.missingScopeColumn?.table ||
                      column_name !== this.missingScopeColumn.column,
                  )
                  .map((column_name) => ({ table_name, column_name })),
              ),
            rowCount: tableNames.length * 3,
          } as PostgresQueryResult<Row>;
        }
        if (text.startsWith('SELECT DISTINCT tenant_id,river_user_id,account_id')) {
          if (this.noScopes) return { rows: [], rowCount: 0 } as PostgresQueryResult<Row>;
          const table = text.match(/FROM leaf_whatsapp\.([a-z_]+)/)?.[1];
          const rows = [{ tenant_id: tenantId, river_user_id: 'old-owner', account_id: accountId }];
          if (table === 'messages' && this.orphanedScope) rows.push(this.orphanedScope);
          return { rows, rowCount: rows.length } as PostgresQueryResult<Row>;
        }
        if (text.startsWith('SELECT count(*)::text AS record_count')) {
          const table = text.match(/FROM leaf_whatsapp\.([a-z_]+)/)?.[1];
          const scopedAccountId = values?.[2];
          const isOrphan = scopedAccountId === this.orphanedScope?.account_id;
          let recordCount = '3';
          if (isOrphan) recordCount = table === 'messages' ? '2' : '0';
          return { rows: [{ record_count: recordCount }], rowCount: 1 } as PostgresQueryResult<Row>;
        }
        return { rows: [], rowCount: 0 } as PostgresQueryResult<Row>;
      },
      release: (error?: Error | boolean) => this.released.push(error),
    };
    return client;
  }
}

describe('read-only legacy WhatsApp inventory', () => {
  test('counts known PostgreSQL scopes and forces quarantine while external stores are omitted', async () => {
    const pool = new InventoryPool();
    const [inventory] = await inventoryLegacyWhatsAppSources(pool, tenantId);

    expect(pool.calls[0]?.text).toBe('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(pool.calls[pool.calls.length - 1]?.text).toBe('COMMIT');
    expect(
      pool.calls.find((call) =>
        call.text.startsWith(
          'SELECT DISTINCT tenant_id,river_user_id,account_id FROM leaf_whatsapp.accounts',
        ),
      )?.values,
    ).toEqual([tenantId]);
    expect(inventory).toMatchObject({
      sourceScope: {
        tenantId,
        riverUserId: 'old-owner',
        accountId,
        sourceId: 'leaf_whatsapp.postgres.v1',
      },
      inventoryCompleteness: 'incomplete',
    });
    expect(inventory?.sourceRecordCounts).toHaveLength(9);
    expect(inventory?.sourceRecordCounts.every(({ recordCount }) => recordCount === 3)).toBe(true);
    expect(inventory?.inventoryGaps).toEqual([
      { source: 'provider_contacts', reason: 'external_store_not_inventoried' },
      { source: 'provider_media', reason: 'external_store_not_inventoried' },
      { source: 'attachment_files', reason: 'external_store_not_inventoried' },
    ]);
    expect(
      pool.calls.some((call) => /payload|store_path|push_name|full_name/.test(call.text)),
    ).toBe(false);

    const [ledger] = buildLegacyWhatsAppMigrationLedger(inventory ? [inventory] : []);
    expect(ledger?.disposition).toBe('quarantined');
    expect(ledger?.quarantineReasons).toContain('source_inventory_incomplete');
    expect(ledger?.quarantineReasons).toContain('identity_evidence_missing');
    expect(ledger).not.toHaveProperty('targetLine');
  });

  test('reports missing legacy tables and scope columns explicitly instead of as zero counts', async () => {
    const pool = new InventoryPool();
    pool.missingTable = 'manual_sends';
    pool.missingScopeColumn = { table: 'messages', column: 'account_id' };

    const [inventory] = await inventoryLegacyWhatsAppSources(pool, tenantId);

    expect(inventory?.sourceRecordCounts.map(({ recordKind }) => recordKind)).not.toContain(
      'manual_sends',
    );
    expect(inventory?.sourceRecordCounts.map(({ recordKind }) => recordKind)).not.toContain(
      'messages',
    );
    expect(inventory?.inventoryGaps).toContainEqual({
      source: 'leaf_whatsapp.manual_sends',
      reason: 'source_table_missing',
    });
    expect(inventory?.inventoryGaps).toContainEqual({
      source: 'leaf_whatsapp.messages',
      reason: 'scope_columns_missing',
      missingColumns: ['account_id'],
    });
    expect(inventory?.inventoryGaps?.length).toBeGreaterThan(3);
    expect(inventory?.sourceRecordCounts).toHaveLength(7);
    const [decision] = buildLegacyWhatsAppMigrationLedger(inventory ? [inventory] : []);
    expect(decision?.disposition).toBe('quarantined');
    expect(decision?.quarantineReasons).toContain('source_inventory_incomplete');
  });

  test('discovers scoped source rows without an accounts registry row and quarantines them', async () => {
    const pool = new InventoryPool();
    pool.orphanedScope = {
      tenant_id: tenantId,
      river_user_id: 'former-owner',
      account_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    };

    const inventory = await inventoryLegacyWhatsAppSources(pool, tenantId);
    const orphan = inventory.find(
      ({ sourceScope }) => sourceScope.accountId === pool.orphanedScope?.account_id,
    );

    expect(inventory).toHaveLength(2);
    expect(orphan?.sourceRecordCounts).toContainEqual({ recordKind: 'accounts', recordCount: 0 });
    expect(orphan?.sourceRecordCounts).toContainEqual({ recordKind: 'messages', recordCount: 2 });
    expect(orphan?.inventoryGaps).toContainEqual({
      source: 'leaf_whatsapp.accounts',
      reason: 'source_scope_unregistered',
    });
    const [decision] = buildLegacyWhatsAppMigrationLedger(orphan ? [orphan] : []);
    expect(decision?.disposition).toBe('quarantined');
    expect(decision?.quarantineReasons).toContain('source_inventory_incomplete');
  });

  test('fails closed instead of returning an empty inventory when no source scope is discoverable', async () => {
    const pool = new InventoryPool();
    pool.missingTable = 'accounts';
    pool.noScopes = true;

    await expect(inventoryLegacyWhatsAppSources(pool, tenantId)).rejects.toMatchObject({
      code: 'LEGACY_SOURCE_SCOPE_UNAVAILABLE',
    });
    expect(pool.calls[pool.calls.length - 1]?.text).toBe('ROLLBACK');
  });

  test('rolls back and releases the client when a count cannot be verified', async () => {
    const pool = new InventoryPool();
    pool.failOn =
      'SELECT count(*)::text AS record_count FROM leaf_whatsapp.chats\n            WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3';

    await expect(inventoryLegacyWhatsAppSources(pool, tenantId)).rejects.toThrow(
      'inventory query failed',
    );
    expect(pool.calls[pool.calls.length - 1]?.text).toBe('ROLLBACK');
    expect(pool.released).toEqual([undefined]);
  });

  test('rejects an invalid tenant before opening a database connection', async () => {
    const pool = new InventoryPool();

    await expect(inventoryLegacyWhatsAppSources(pool, ' ')).rejects.toMatchObject({
      code: 'INVALID_TENANT_ID',
    });
    expect(pool.calls).toEqual([]);
  });
});
