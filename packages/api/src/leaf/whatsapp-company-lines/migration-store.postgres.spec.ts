import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { PostgresClient } from './postgres';
import { bootstrapWhatsAppCompanyLineSchema } from './postgres';
import { buildLegacyWhatsAppMigrationLedger } from './migration';
import {
  assertLegacyWhatsAppSourceWritable,
  persistLegacyWhatsAppMigrationLedgerSnapshot,
} from './migration-store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('WhatsApp legacy migration guard PostgreSQL integration', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 2,
    connectionTimeoutMillis: 3000,
  });
  const tenantId = `company-line-migration-guard-${randomUUID()}`;
  const riverUserId = `former-user-${randomUUID()}`;
  const accountId = randomUUID();
  let schemaReady = false;

  beforeAll(async () => {
    const probe = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (probe.rows[0]?.database !== 'leaf_foundation_test' || probe.rows[0]?.role !== 'leaf_test') {
      throw new Error('ONLY_OWNED_ISOLATED_DATABASE_ALLOWED');
    }
    await bootstrapWhatsAppCompanyLineSchema(pool);
    schemaReady = true;
  });

  afterAll(async () => {
    try {
      if (schemaReady) {
        await pool.query(
          `DELETE FROM leaf_whatsapp_company.legacy_migration_quarantine quarantine
           USING leaf_whatsapp_company.legacy_migration_ledger ledger
           WHERE quarantine.snapshot_id=ledger.snapshot_id AND ledger.source_tenant_id=$1
             AND ledger.source_river_user_id=$2 AND ledger.source_account_id=$3`,
          [tenantId, riverUserId, accountId],
        );
        await pool.query(
          `DELETE FROM leaf_whatsapp_company.legacy_migration_ledger
           WHERE source_tenant_id=$1 AND source_river_user_id=$2 AND source_account_id=$3`,
          [tenantId, riverUserId, accountId],
        );
      }
    } finally {
      await pool.end();
    }
  });

  test('a persisted quarantine blocks only its exact legacy source scope', async () => {
    const sourceScope = {
      tenantId,
      riverUserId,
      accountId,
      sourceId: 'leaf_whatsapp.postgres.v1',
    };
    const [entry] = buildLegacyWhatsAppMigrationLedger([
      {
        sourceScope,
        sourceRecordCounts: [{ recordKind: 'messages', recordCount: 3 }],
        inventoryCompleteness: 'incomplete',
        inventoryGaps: [{ source: 'provider_contacts', reason: 'external_store_not_inventoried' }],
      },
    ]);
    if (entry?.disposition !== 'quarantined')
      throw new Error('EXPECTED_SYNTHETIC_QUARANTINE_ENTRY');

    const snapshot = await persistLegacyWhatsAppMigrationLedgerSnapshot(pool, {
      entry,
      inventoriedByUserId: 'synthetic-admin',
      observedAt: '2026-10-14T00:00:00.000Z',
    });
    expect(snapshot.disposition).toBe('quarantined');

    const client = await pool.connect();
    try {
      await expect(
        assertLegacyWhatsAppSourceWritable(client as unknown as PostgresClient, sourceScope),
      ).rejects.toMatchObject({ code: 'WHATSAPP_ACCOUNT_QUARANTINED' });
      await expect(
        assertLegacyWhatsAppSourceWritable(client as unknown as PostgresClient, {
          ...sourceScope,
          riverUserId: `${riverUserId}-other`,
        }),
      ).resolves.toBeUndefined();
      await expect(
        assertLegacyWhatsAppSourceWritable(client as unknown as PostgresClient, {
          ...sourceScope,
          accountId: randomUUID(),
        }),
      ).resolves.toBeUndefined();
    } finally {
      client.release();
    }
  });
});
