import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { WhatsAppRegistryStore } from '@librechat/data-schemas';
import { bootstrapWhatsAppCompanyLineSchema, COMPANY_LINE_SCHEMA_BOOTSTRAP } from './postgres';

const url = process.env.TEST_POSTGRES_URL;
const integration = url ? describe : describe.skip;

integration('Number name persistence in synthetic PostgreSQL', () => {
  const parent = new Pool({ connectionString: url });
  let pool: Pool;
  let store: WhatsAppRegistryStore;
  const tenantId = 'synthetic-name';
  const lineId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const input = () => ({
    tenantId,
    lineId,
    displayName: 'Operations mobile',
    expectedRevision: 1,
    auditId: randomUUID(),
    actorUserId: 'synthetic-admin',
    reason: 'Synthetic rename verification',
  });

  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      parsed.hostname !== '127.0.0.1' ||
      parsed.port !== '55452' ||
      parsed.pathname !== '/wa_number_test'
    )
      throw new Error('SYNTHETIC_DATABASE_REQUIRED');
    await parent.query('DROP DATABASE IF EXISTS wa_name_test WITH (FORCE)');
    await parent.query('CREATE DATABASE wa_name_test');
    parsed.pathname = '/wa_name_test';
    pool = new Pool({ connectionString: parsed.toString() });
    store = new WhatsAppRegistryStore(pool);
    await pool.query('CREATE SCHEMA leaf_whatsapp_company');
    await pool.query(COMPANY_LINE_SCHEMA_BOOTSTRAP[1]);
    await pool.query(
      `INSERT INTO leaf_whatsapp_company.lines (tenant_id,line_id,display_name,created_by_user_id) VALUES ($1,$2,'Original phone','synthetic-admin')`,
      [tenantId, lineId],
    );
    await bootstrapWhatsAppCompanyLineSchema(pool);
    await bootstrapWhatsAppCompanyLineSchema(pool);
  });
  afterAll(async () => {
    if (pool) await pool.end();
    await parent.end();
  });

  test('migrates a preexisting line without changing its name or identity', async () => {
    expect(await store.getNumberName(tenantId, lineId)).toEqual({
      lineId,
      displayName: 'Original phone',
      revision: 1,
    });
    expect(
      (
        await pool.query(
          'SELECT count(*)::int AS count FROM leaf_whatsapp_company.identity_generations',
        )
      ).rows[0].count,
    ).toBe(0);
  });

  test('serializes concurrent edits and writes exactly one durable name audit', async () => {
    const results = await Promise.allSettled([
      store.updateNumberName(input()),
      store.updateNumberName({ ...input(), displayName: 'Second edit' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected).toMatchObject({
      status: 'rejected',
      reason: { code: 'DATABASE_WRITE_CONFLICT' },
    });
    const after = await store.getNumberName(tenantId, lineId);
    expect(after.revision).toBe(2);
    const events = await pool.query(
      'SELECT previous_display_name,display_name,revision FROM leaf_whatsapp_company.line_display_name_events',
    );
    expect(events.rows).toEqual([
      { previous_display_name: 'Original phone', display_name: after.displayName, revision: 2 },
    ]);
    expect(
      (
        await pool.query(
          `SELECT action,changed_by_user_id,reason FROM leaf_whatsapp_company.admin_audit_events`,
        )
      ).rows,
    ).toEqual([
      {
        action: 'line.display_name.rename',
        changed_by_user_id: 'synthetic-admin',
        reason: 'Synthetic rename verification',
      },
    ]);
  });

  test('tenant mismatch cannot read or mutate the number', async () => {
    await expect(store.getNumberName('other-tenant', lineId)).rejects.toMatchObject({
      code: 'COMPANY_LINE_NOT_FOUND',
    });
    await expect(
      store.updateNumberName({ ...input(), tenantId: 'other-tenant', expectedRevision: 2 }),
    ).rejects.toMatchObject({ code: 'COMPANY_LINE_NOT_FOUND' });
    expect((await store.getNumberName(tenantId, lineId)).revision).toBe(2);
  });

  test('failed audit insertion rolls back name and revision without hiding database failure', async () => {
    const audit = (
      await pool.query<{ audit_id: string }>(
        'SELECT audit_id FROM leaf_whatsapp_company.admin_audit_events',
      )
    ).rows[0].audit_id;
    const before = await store.getNumberName(tenantId, lineId);
    await expect(
      store.updateNumberName({ ...input(), expectedRevision: 2, auditId: audit }),
    ).rejects.toMatchObject({ code: '23505' });
    expect(await store.getNumberName(tenantId, lineId)).toEqual(before);
    expect(
      (
        await pool.query(
          'SELECT count(*)::int AS count FROM leaf_whatsapp_company.line_display_name_events',
        )
      ).rows[0].count,
    ).toBe(1);
  });

  test.each(['', '   ', 'a'.repeat(201), 'bad\0name'])(
    'rejects invalid name before any persistence: %j',
    async (displayName) => {
      await expect(
        store.updateNumberName({ ...input(), displayName, expectedRevision: 2 }),
      ).rejects.toMatchObject({ code: 'NUMBER_NAME_INVALID' });
      expect((await store.getNumberName(tenantId, lineId)).revision).toBe(2);
    },
  );
});
