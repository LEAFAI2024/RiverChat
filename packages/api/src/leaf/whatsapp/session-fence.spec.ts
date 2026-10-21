import { Pool } from 'pg';
import { randomBytes, randomUUID } from 'node:crypto';
import { LeafFoundation, hash } from '../foundation/service';
import { LeafLoginBridge } from '../login/bridge';
import { LeafLoginClient } from '../login/client';
import type { AuthContext } from '../foundation/types';
import { WhatsAppStore } from './store';

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;
integration('WhatsApp batch fence with real LEAF session and logout transactions', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 6,
    connectionTimeoutMillis: 3000,
  });
  const tenantId = `whatsapp-fence-${randomUUID()}`;
  const context: AuthContext = {
    tenantId,
    riverUserId: randomUUID(),
    leafUserId: '73',
    sessionId: randomBytes(32).toString('hex'),
  };
  const foundation = new LeafFoundation({
    pool,
    accessClient: {
      async getUserAccess() {
        throw new Error('NO_UPSTREAM_ACCESS_IN_SESSION_FENCE_FIXTURE');
      },
    },
  });
  const bridge = new LeafLoginBridge({
    pool,
    foundation,
    tenantId,
    encryptionKey: Buffer.alloc(32, 9),
    sessionTtlMs: 60000,
    loginClient: new LeafLoginClient({
      baseUrl: 'http://127.0.0.1:1/api/',
      getAppSecret: () => 'unused-test-secret',
    }),
    async provisionUser() {
      throw new Error('NO_NATIVE_USER_MUTATION_IN_SESSION_FENCE_FIXTURE');
    },
  });
  const store = new WhatsAppStore(pool);
  const accountId = randomUUID();
  const batch = (id: string, cursor: number) => ({
    sourceCursor: cursor,
    removals: [],
    messages: [
      {
        id,
        chatId: '60188888888@s.whatsapp.net',
        timestamp: '2026-10-06T10:00:00Z',
        fromMe: false,
        text: 'Synthetic fence message',
      },
    ],
  });
  beforeAll(async () => {
    if (
      (await pool.query('SELECT current_database() AS name')).rows[0].name !==
      'leaf_foundation_test'
    )
      throw new Error('TEST_DATABASE_MISMATCH');
    await bridge.bootstrap();
    await store.bootstrap();
    await foundation.bindSession(
      context,
      {
        leafUserId: context.leafUserId,
        email: 'fence@example.org',
        name: 'Synthetic fixture',
        memberships: [],
      },
      new Date(Date.now() + 600000),
    );
    // Explicit synthetic authenticated-source fixture; no real key/identity is read.
    await pool.query('INSERT INTO leaf_foundation.login_bindings VALUES($1,$2,$3)', [
      tenantId,
      context.leafUserId,
      context.riverUserId,
    ]);
    await pool.query(
      `INSERT INTO leaf_foundation.bridge_sessions
      (tenant_id,river_user_id,leaf_user_id,session_hash,protected_session,expires_at,last_attempt_at)
      VALUES($1,$2,$3,$4,'unused-synthetic-protected-fixture',clock_timestamp()+interval '10 minutes',clock_timestamp())`,
      [tenantId, context.riverUserId, context.leafUserId, hash(context.sessionId)],
    );
    await store.ensureAccount({
      tenantId,
      riverUserId: context.riverUserId,
      accountId,
      label: 'Synthetic fence account',
      storePath: `/synthetic-fence/${randomUUID()}`,
      timeZone: 'Asia/Singapore',
    });
  });
  afterAll(async () => {
    try {
      await pool.query('DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1', [tenantId]);
      await pool.query('DELETE FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1', [
        tenantId,
      ]);
      await pool.query('DELETE FROM leaf_foundation.login_bindings WHERE tenant_id=$1', [tenantId]);
      await pool.query('DELETE FROM leaf_foundation.audits WHERE tenant_id=$1', [tenantId]);
      await pool.query('DELETE FROM leaf_foundation.sessions WHERE tenant_id=$1', [tenantId]);
      await pool.query('DELETE FROM leaf_foundation.identities WHERE tenant_id=$1', [tenantId]);
    } finally {
      await pool.end();
    }
  });
  test('rejects mismatched session identity before committing any source content', async () => {
    await expect(
      store.capture(context, accountId, batch('forged', 1), (client) =>
        bridge.authorizeWrite({ ...context, leafUserId: '74' }, client),
      ),
    ).rejects.toMatchObject({ code: 'SESSION_INVALID' });
    expect((await store.messages(context, accountId, '60188888888@s.whatsapp.net')).items).toEqual(
      [],
    );
  });
  test('validates context on the batch client when every other pool connection is occupied', async () => {
    const occupied = await Promise.all(Array.from({ length: 5 }, () => pool.connect()));
    try {
      await store.capture(context, accountId, batch('saturated-pool', 0), async (client) => {
        const current = await bridge.context(context.riverUserId, context.sessionId, client);
        expect(current).toEqual(context);
        await bridge.authorizeWrite(current, client);
      });
    } finally {
      for (const client of occupied) client.release();
    }
    expect(
      (await store.messages(context, accountId, '60188888888@s.whatsapp.net')).items.map(
        ({ id }) => id,
      ),
    ).toEqual(['saturated-pool']);
  });
  test('reuses a caller-owned client for batches and real bridge context without releasing it', async () => {
    const occupied = await Promise.all(Array.from({ length: 5 }, () => pool.connect()));
    const client = await pool.connect();
    const releases = jest.spyOn(client, 'release');
    try {
      for (const id of ['supplied-a', 'supplied-b']) {
        await store.capture(
          context,
          accountId,
          batch(id, 0),
          async (transactionClient) => {
            expect(transactionClient).toBe(client);
            const current = await bridge.context(
              context.riverUserId,
              context.sessionId,
              transactionClient,
            );
            expect(current).toEqual(context);
            await bridge.authorizeWrite(current, transactionClient);
          },
          client,
        );
      }
      expect(await bridge.context(context.riverUserId, context.sessionId, client)).toEqual(context);
      expect(releases).not.toHaveBeenCalled();
      expect((await client.query('SELECT 1 AS alive')).rows[0].alive).toBe(1);
    } finally {
      releases.mockRestore();
      client.release();
      for (const connection of occupied) connection.release();
    }
  });
  test('serializes an in-flight batch before logout and refuses all later batches after revocation', async () => {
    let logout: Promise<void> | undefined;
    let checks = 0;
    await store.capture(context, accountId, batch('before-logout', 1), async (client) => {
      await bridge.authorizeWrite(context, client);
      checks++;
      if (checks === 1) logout = bridge.logout(context);
    });
    if (!logout) throw new Error('TEST_LOGOUT_WAS_NOT_STARTED');
    await logout;
    expect(checks).toBe(2);
    await expect(
      store.capture(context, accountId, batch('after-logout', 2), (client) =>
        bridge.authorizeWrite(context, client),
      ),
    ).rejects.toMatchObject({ code: 'SESSION_INVALID' });
    expect(
      (await store.messages(context, accountId, '60188888888@s.whatsapp.net')).items.map(
        ({ id }) => id,
      ),
    ).toEqual(['supplied-b', 'supplied-a', 'saturated-pool', 'before-logout']);
    const cursor = await pool.query(
      'SELECT source_cursor FROM leaf_whatsapp.accounts WHERE account_id=$1',
      [accountId],
    );
    expect(cursor.rows[0].source_cursor).toBe('1');
    await expect(bridge.context(context.riverUserId, context.sessionId)).rejects.toMatchObject({
      code: 'SESSION_INVALID',
    });
  });
});
