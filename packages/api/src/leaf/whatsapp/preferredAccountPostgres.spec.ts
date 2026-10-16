import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { WhatsAppConnectionRegistry } from './connectionRegistry';
import { createWhatsAppRuntime } from './runtime';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('preferred WhatsApp account from actual owner-scoped pairing records', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 2,
    connectionTimeoutMillis: 3000,
  });
  const owner = { tenantId: `preferred-${randomUUID()}`, riverUserId: randomUUID() };
  const outsider = { tenantId: `preferred-${randomUUID()}`, riverUserId: randomUUID() };
  const registry = new WhatsAppConnectionRegistry(pool, tmpdir(), pool);
  const ids = Array.from({ length: 5 }, () => randomUUID());
  beforeAll(async () => {
    if ((await pool.query('SELECT current_database() AS db')).rows[0].db !== 'leaf_foundation_test')
      throw new Error('TEST_DATABASE_SCOPE_INVALID');
    await registry.bootstrap();
    for (let index = 0; index < ids.length; index++) {
      const scope = index === 4 ? outsider : owner;
      await pool.query(
        `INSERT INTO leaf_whatsapp.connections
        (account_id,tenant_id,river_user_id,label,store_path,time_zone,registered,last_connected_at)
        VALUES($1,$2,$3,$4,$5,'Asia/Singapore',$6,$7)`,
        [
          ids[index],
          scope.tenantId,
          scope.riverUserId,
          'Synthetic isolated account',
          join(tmpdir(), ids[index]),
          index !== 0,
          index === 3
            ? null
            : `2026-10-${index === 0 || index === 4 ? '09' : '07'}T0${index}:00:00Z`,
        ],
      );
    }
  });
  afterAll(async () => {
    await pool.query('DELETE FROM leaf_whatsapp.messages WHERE tenant_id=$1', [owner.tenantId]);
    await pool.query('DELETE FROM leaf_whatsapp.chats WHERE tenant_id=$1', [owner.tenantId]);
    await pool.query('DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1', [owner.tenantId]);
    await pool.query('DELETE FROM leaf_whatsapp.connections WHERE account_id=ANY($1::uuid[])', [
      ids,
    ]);
    await pool.end();
  });
  test('newest paired managed account wins; archive, never-paired and other owners cannot win', async () => {
    expect(await registry.preferredAccount(owner)).toBe(ids[2]);
    expect(
      await registry.preferredAccount({ ...owner, riverUserId: randomUUID() }),
    ).toBeUndefined();
  });
  test('equal pairing times require explicit choice rather than guessing by label or ID', async () => {
    await pool.query(
      `UPDATE leaf_whatsapp.connections SET last_connected_at='2026-10-07T02:00:00Z'
      WHERE account_id=$1`,
      [ids[1]],
    );
    expect(await registry.preferredAccount(owner)).toBeUndefined();
    await pool.query(
      `UPDATE leaf_whatsapp.connections SET last_connected_at='2026-10-07T01:00:00Z'
      WHERE account_id=$1`,
      [ids[1]],
    );
  });
  test('real runtime accounts GET exposes preferred ID without starting any receiver or sending', async () => {
    const runtime = createWhatsAppRuntime({
      pool,
      env: {
        LEAF_WHATSAPP_CONNECTIONS_ENABLED: 'true',
        LEAF_WHATSAPP_MAX_RECEIVERS: '2',
        LEAF_WHATSAPP_EXECUTABLE_PATH: join(tmpdir(), 'synthetic-unused.exe'),
        LEAF_WHATSAPP_EXECUTABLE_SHA256: 'a'.repeat(64),
        LEAF_WHATSAPP_STORE_ROOT: tmpdir(),
        LEAF_WHATSAPP_UPLOAD_ROOT: join(tmpdir(), 'unused-feature-read-uploads'),
      },
      publicOrigin: 'http://localhost:33090',
      detectUploadType: async () => {
        throw new Error('UNEXPECTED_UPLOAD_TYPE_READ');
      },
      requireAuth: (_req, _res, next) => next(),
      context: async () => owner,
      authorizeWrite: async () => {
        throw new Error('UNEXPECTED_WRITE');
      },
      findNativeUser: async () => null,
      reportFailure: () => undefined,
    });
    try {
      const app = express();
      app.use(runtime.router);
      const result = await request(app).get('/accounts').expect(200);
      expect(result.body.preferredAccountId).toBe(ids[2]);
      expect(result.body.accounts.map((item: { id: string }) => item.id).sort()).toEqual(
        ids.slice(1, 4).sort(),
      );
      const running = await pool.query(
        'SELECT desired_running FROM leaf_whatsapp.connections WHERE account_id=ANY($1::uuid[])',
        [ids],
      );
      expect(
        running.rows.every((row: { desired_running: boolean }) => row.desired_running === false),
      ).toBe(true);
    } finally {
      await runtime.stop();
    }
  });
});
