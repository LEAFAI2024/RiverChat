import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import {
  authorizeWhatsAppBackground,
  authorizeWhatsAppCompanyLineBackground,
  createWhatsAppRuntime,
} from './runtime';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

describe('explicit attachment runtime configuration', () => {
  const pool = new Pool({ host: '127.0.0.1', port: 1, connectionTimeoutMillis: 100 });
  const options = {
    pool,
    env: { LEAF_WHATSAPP_CONNECTIONS_ENABLED: 'true' },
    publicOrigin: 'http://localhost:33090',
    findNativeUser: async () => null,
    requireAuth: (_req: express.Request, _res: express.Response, next: express.NextFunction) =>
      next(),
    context: async () => ({ tenantId: 'configuration', riverUserId: 'configuration' }),
    authorizeWrite: async () => {
      throw new Error('UNEXPECTED_RUNTIME_WRITE');
    },
    reportFailure: () => undefined,
  };
  afterAll(() => pool.end());
  test('missing byte detector blocks configuration before any receiver is allocated', () => {
    expect(() => createWhatsAppRuntime(options)).toThrow('WHATSAPP_UPLOAD_CONFIG_INVALID');
  });
  test('missing upload root is not replaced by phone store or arbitrary working directory', () => {
    expect(() =>
      createWhatsAppRuntime({
        ...options,
        detectUploadType: async () => {
          throw new Error('UNEXPECTED_FILE_READ');
        },
      }),
    ).toThrow('MISSING_LEAF_WHATSAPP_UPLOAD_ROOT');
  });
  test.each([
    ['LEAF_WHATSAPP_VOICE_ENCODER_PATH', 'LEAF_WHATSAPP_VOICE_ENCODER_SHA256'],
    ['LEAF_WHATSAPP_VOICE_ENCODER_SHA256', 'LEAF_WHATSAPP_VOICE_ENCODER_PATH'],
  ])(
    'partial encoder configuration %s cannot allocate receivers or use PATH',
    (present, missing) => {
      expect(() =>
        createWhatsAppRuntime({
          ...options,
          env: { ...options.env, [present]: 'explicit-incomplete-pin' },
          detectUploadType: async () => {
            throw new Error('UNEXPECTED_FILE_READ');
          },
        }),
      ).toThrow(`MISSING_${missing}`);
    },
  );
});

describe('company phone receiving authorization', () => {
  const binding = {
    tenantId: 'company-phone-tenant',
    riverUserId: 'pairing-user',
    accountId: 'provider-account-uuid',
    label: 'Personal WhatsApp Live',
    storePath: 'C:\\synthetic\\wacli',
    timeZone: 'Asia/Taipei',
  };

  function clientWith(rows: object[]) {
    const query = jest.fn(async (_sql: string, _values?: unknown[]) => ({
      rows,
      rowCount: rows.length,
    }));
    return { client: { query } as unknown as import('pg').PoolClient, query };
  }

  test('first pairing remains tied to authenticated employee until provider identity is verified', async () => {
    const { client, query } = clientWith([]);
    const initialPairing = jest.fn(async () => undefined);

    await authorizeWhatsAppCompanyLineBackground(client, binding, initialPairing);

    expect(initialPairing).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1]).toEqual([binding.tenantId, binding.accountId]);
  });

  test('verified company line keeps receiving authority independent of employee assignment', async () => {
    const { client } = clientWith([
      {
        line_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        generation: 1,
        lifecycle: 'active',
        verified_at: '2026-10-12T00:00:00.000Z',
        verified_by_user_id: 'admin-user',
        verification_reference: 'verified-observation',
      },
    ]);
    const initialPairing = jest.fn(async () => undefined);

    await expect(
      authorizeWhatsAppCompanyLineBackground(client, binding, initialPairing),
    ).resolves.toBeUndefined();
    expect(initialPairing).not.toHaveBeenCalled();
  });

  test('retired or ambiguous provider mappings never fall back to the original employee', async () => {
    const { client } = clientWith([
      {
        line_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        generation: 1,
        lifecycle: 'retired',
        verified_at: '2026-10-12T00:00:00.000Z',
        verified_by_user_id: 'admin-user',
        verification_reference: 'previous-phone',
      },
    ]);
    const initialPairing = jest.fn(async () => undefined);

    await expect(
      authorizeWhatsAppCompanyLineBackground(client, binding, initialPairing),
    ).rejects.toMatchObject({ code: 'WHATSAPP_COMPANY_LINE_UNVERIFIED' });
    expect(initialPairing).not.toHaveBeenCalled();
  });
});

integration('WhatsApp background ownership and configured capabilities', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 2,
    connectionTimeoutMillis: 3000,
  });
  const owner = { tenantId: `whatsapp-runtime-${randomUUID()}`, riverUserId: randomUUID() };
  afterAll(() => pool.end());

  test('durable receiving authority is exact native identity, not an expired login or PMS group', async () => {
    const client = await pool.connect();
    try {
      expect((await client.query('SELECT current_database() AS db')).rows[0].db).toBe(
        'leaf_foundation_test',
      );
      await client.query('BEGIN');
      await client.query(
        'INSERT INTO leaf_foundation.identities VALUES($1,$2,$3,$4,$5,clock_timestamp())',
        [
          owner.tenantId,
          owner.riverUserId,
          'synthetic-leaf-owner',
          'test@example.invalid',
          'Synthetic',
        ],
      );
      await client.query('INSERT INTO leaf_foundation.login_bindings VALUES($1,$2,$3)', [
        owner.tenantId,
        'synthetic-leaf-owner',
        owner.riverUserId,
      ]);
      const native = async () => ({ provider: 'leaf', idOnTheSource: 'synthetic-leaf-owner' });
      await expect(authorizeWhatsAppBackground(client, owner, native)).resolves.toBeUndefined();
      await expect(
        authorizeWhatsAppBackground(client, owner, async () => null),
      ).rejects.toMatchObject({ code: 'WHATSAPP_OWNER_UNAVAILABLE' });
      await expect(
        authorizeWhatsAppBackground(client, owner, async () => ({
          provider: 'local',
          idOnTheSource: 'synthetic-leaf-owner',
        })),
      ).rejects.toMatchObject({ code: 'WHATSAPP_OWNER_UNAVAILABLE' });
      await expect(
        authorizeWhatsAppBackground(client, owner, async () => ({
          provider: 'leaf',
          idOnTheSource: 'other-owner',
        })),
      ).rejects.toMatchObject({ code: 'WHATSAPP_OWNER_UNAVAILABLE' });
      await expect(
        authorizeWhatsAppBackground(client, { ...owner, tenantId: 'another-tenant' }, native),
      ).rejects.toMatchObject({ code: 'WHATSAPP_OWNER_UNAVAILABLE' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  test('feature reads do not start a receiver and never assert archive connectivity', async () => {
    const reported: string[] = [];
    const runtime = createWhatsAppRuntime({
      pool,
      env: {},
      publicOrigin: 'http://localhost:33090',
      findNativeUser: async () => null,
      requireAuth: (_req, _res, next) => next(),
      context: async () => owner,
      authorizeWrite: async () => {
        throw new Error('UNEXPECTED_FEATURE_WRITE');
      },
      reportFailure: (code) => reported.push(code),
    });
    const app = express();
    app.use(runtime.router);
    const result = await request(app).get('/features').expect(200);
    expect(result.body).toEqual({ connections: false, dailySummary: true, manualSend: false });
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body).not.toHaveProperty('connected');
    expect(reported).toEqual([]);
    await runtime.stop();
  });
});
