import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { fingerprintWhatsAppLegacyScope } from './fingerprints';

const integration =
  process.env.LEAF_WHATSAPP_FINGERPRINT_PG_TEST === '1' ? describe : describe.skip;

integration('legacy PostgreSQL fingerprint receipts', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55449,
    database: 'wa_fingerprint_test',
    user: 'wa_fingerprint_test',
    password: 'isolated_fingerprint_only',
    max: 2,
    connectionTimeoutMillis: 3000,
  });
  const scope = { tenantId: randomUUID(), riverUserId: randomUUID(), accountId: randomUUID() };
  let schemaCreated = false;
  beforeAll(async () => {
    const probe = await pool.query('SELECT current_database() AS database,current_user AS role');
    if (
      probe.rows.length !== 1 ||
      probe.rows[0].database !== 'wa_fingerprint_test' ||
      probe.rows[0].role !== 'wa_fingerprint_test'
    )
      throw new Error('FINGERPRINT_TEST_DATABASE_MISMATCH');
    await pool.query('CREATE SCHEMA leaf_whatsapp');
    schemaCreated = true;
    await pool.query(`CREATE TABLE leaf_whatsapp.messages (tenant_id text,river_user_id text,account_id text,id text,payload text);
      CREATE TABLE leaf_whatsapp.accounts (tenant_id text,river_user_id text,account_id text);
      CREATE TABLE leaf_whatsapp.chats (id text)`);
    await pool.query('INSERT INTO leaf_whatsapp.messages VALUES ($1,$2,$3,$4,$5)', [
      scope.tenantId,
      scope.riverUserId,
      scope.accountId,
      'source-message',
      'private-payload',
    ]);
  });
  afterAll(async () => {
    try {
      if (schemaCreated) await pool.query('DROP SCHEMA leaf_whatsapp CASCADE');
    } finally {
      await pool.end();
    }
  });

  test('separates verified empty tables from schema gaps and excludes private values', async () => {
    const receipt = await fingerprintWhatsAppLegacyScope(pool, scope);
    expect(receipt.knownTablesComplete).toBe(false);
    expect(receipt.inventoryComplete).toBe(false);
    expect(receipt.migrationWriteAuthorized).toBe(false);
    expect(receipt.tables.find((table) => table.table === 'accounts')).toMatchObject({
      status: 'counted',
      count: '0',
    });
    expect(receipt.tables.find((table) => table.table === 'messages')).toMatchObject({
      status: 'counted',
      count: '1',
    });
    expect(receipt.tables.find((table) => table.table === 'chats')).toEqual({
      table: 'chats',
      status: 'schema_gap',
      count: null,
      sha256: null,
    });
    expect(JSON.stringify(receipt)).not.toContain('private-payload');
    expect(JSON.stringify(receipt)).not.toContain(scope.tenantId);
  });

  test('detects payload changes at identical counts and proves restoration of original source', async () => {
    const before = await fingerprintWhatsAppLegacyScope(pool, scope);
    await pool.query('UPDATE leaf_whatsapp.messages SET payload=$1 WHERE tenant_id=$2', [
      'changed',
      scope.tenantId,
    ]);
    const changed = await fingerprintWhatsAppLegacyScope(pool, scope);
    expect(changed.tables.find((table) => table.table === 'messages')?.count).toBe('1');
    expect(changed).not.toEqual(before);
    await pool.query('UPDATE leaf_whatsapp.messages SET payload=$1 WHERE tenant_id=$2', [
      'private-payload',
      scope.tenantId,
    ]);
    expect(await fingerprintWhatsAppLegacyScope(pool, scope)).toEqual(before);
  });

  test('ignores colliding identifiers in another tenant and retains duplicate multiplicity', async () => {
    const before = await fingerprintWhatsAppLegacyScope(pool, scope);
    await pool.query('INSERT INTO leaf_whatsapp.messages VALUES ($1,$2,$3,$4,$5)', [
      'other-tenant',
      scope.riverUserId,
      scope.accountId,
      'source-message',
      'private-payload',
    ]);
    expect(await fingerprintWhatsAppLegacyScope(pool, scope)).toEqual(before);
    await pool.query(
      'INSERT INTO leaf_whatsapp.messages SELECT * FROM leaf_whatsapp.messages WHERE tenant_id=$1',
      [scope.tenantId],
    );
    const after = await fingerprintWhatsAppLegacyScope(pool, scope);
    expect(after.tables.find((table) => table.table === 'messages')?.count).toBe('2');
    expect(after).not.toEqual(before);
  });

  test('detects column-type changes even in an empty source table', async () => {
    const before = await fingerprintWhatsAppLegacyScope(pool, scope);
    await pool.query('ALTER TABLE leaf_whatsapp.accounts ALTER COLUMN river_user_id TYPE varchar');
    const after = await fingerprintWhatsAppLegacyScope(pool, scope);
    expect(after.tables.find((table) => table.table === 'accounts')?.count).toBe('0');
    expect(after).not.toEqual(before);
  });

  test('normalizes serialization settings locally without changing session time zones', async () => {
    await pool.query(
      "ALTER TABLE leaf_whatsapp.messages ADD COLUMN observed_at timestamptz DEFAULT '2026-10-16T00:00:00Z'",
    );
    await pool.query("SET TIME ZONE 'Pacific/Honolulu'");
    const before = await fingerprintWhatsAppLegacyScope(pool, scope);
    expect((await pool.query('SHOW TIME ZONE')).rows[0].TimeZone).toBe('Pacific/Honolulu');
    await pool.query("SET TIME ZONE 'Asia/Singapore'");
    expect(await fingerprintWhatsAppLegacyScope(pool, scope)).toEqual(before);
    expect((await pool.query('SHOW TIME ZONE')).rows[0].TimeZone).toBe('Asia/Singapore');
  });
});
