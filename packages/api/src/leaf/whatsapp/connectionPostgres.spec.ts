import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Pool, Client } from 'pg';
import crypto, { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { WhatsAppBinding } from './types';
import { WhatsAppConnectionRegistry, connectionAuthorizationTimeoutMs } from './connectionRegistry';
import { FoundationError } from '../foundation/types';
import { WhatsAppConnections } from './connection';

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 10000; attempt++) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error('Synthetic lifecycle did not reach expected state');
}

/** SQL boundary only; real PostgreSQL acceptance remains explicitly opt-in below. */
describe('managed allocation before external PostgreSQL writes', () => {
  test('bootstrap adds recovery_state to existing connection tables idempotently', async () => {
    const pool = new Pool();
    const receiverPool = new Pool();
    const query = jest.spyOn(pool, 'query').mockResolvedValue({
      command: 'ALTER',
      rowCount: null,
      oid: 0,
      fields: [],
      rows: [],
    });
    try {
      const registry = new WhatsAppConnectionRegistry(pool, tmpdir(), receiverPool);
      await registry.bootstrap();
      expect(query).toHaveBeenCalledTimes(1);
      expect(query.mock.calls[0][0]).toContain('recovery_state jsonb');
      expect(query.mock.calls[0][0]).toContain('ADD COLUMN IF NOT EXISTS recovery_state jsonb');
      expect(query.mock.calls[0][0]).toContain(
        'CREATE TABLE IF NOT EXISTS leaf_whatsapp.connections',
      );
    } finally {
      jest.restoreAllMocks();
      await Promise.all([pool.end(), receiverPool.end()]);
    }
  });

  test('recovery status writes are lease-scoped and persist bounded JSON state', async () => {
    const pool = new Pool();
    const receiverPool = new Pool();
    const client = Object.assign(new Client(), { release: jest.fn() });
    const query = jest.spyOn(client, 'query').mockResolvedValue({
      command: 'UPDATE',
      rowCount: 1,
      oid: 0,
      fields: [],
      rows: [],
    });
    const binding: WhatsAppBinding = {
      tenantId: 'synthetic-recovery-tenant',
      riverUserId: 'synthetic-owner',
      accountId: 'a712083f-03b4-46fd-b98e-8c0bdd468a91',
      label: 'Personal',
      storePath: join(tmpdir(), 'a712083f-03b4-46fd-b98e-8c0bdd468a91'),
      timeZone: 'Asia/Singapore',
    };
    try {
      const registry = new WhatsAppConnectionRegistry(pool, tmpdir(), receiverPool);
      await registry.updateRecovery(binding, 'synthetic-lease-token', client, {
        type: 'gap_detected',
        at: '2026-11-23T00:00:00.000Z',
      });
      expect(query).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE leaf_whatsapp.connections'),
        [
          binding.tenantId,
          binding.accountId,
          'synthetic-lease-token',
          true,
          JSON.stringify({
            status: 'gap_detected',
            coverage: 'unverified',
            disconnectedAt: '2026-11-23T00:00:00.000Z',
          }),
          false,
        ],
      );
      expect(query.mock.calls[0][0]).toContain('lease_token=$3');
      expect(query.mock.calls[0][0]).toContain('desired_running=true');
    } finally {
      jest.restoreAllMocks();
      await Promise.all([pool.end(), receiverPool.end()]);
    }
  });

  test('resume enables only an already authenticated registered row', async () => {
    const pool = new Pool();
    const receiverPool = new Pool();
    const client = Object.assign(new Client(), { release: jest.fn() });
    const binding: WhatsAppBinding = {
      tenantId: 'synthetic-resume-tenant',
      riverUserId: 'synthetic-owner',
      accountId: 'a712083f-03b4-46fd-b98e-8c0bdd468a91',
      label: 'Personal',
      storePath: join(tmpdir(), 'a712083f-03b4-46fd-b98e-8c0bdd468a91'),
      timeZone: 'Asia/Singapore',
    };
    jest.spyOn(pool, 'connect').mockImplementation(async () => client);
    let row:
      | {
          tenant_id: string;
          river_user_id: string;
          account_id: string;
          label: string;
          store_path: string;
          time_zone: string;
          registered: boolean;
          authenticated: boolean;
          desired_running: boolean;
          phase: string;
          lease_active: boolean;
          last_connected_at: Date;
          capture_phase: string;
          capture_source_cursor: null;
        }
      | undefined;
    const query = jest.spyOn(client, 'query').mockImplementation(async (sql) => ({
      command: 'UPDATE',
      rowCount: 1,
      oid: 0,
      fields: [],
      rows:
        String(sql).includes('UPDATE leaf_whatsapp.connections SET desired_running=true') && row
          ? [row]
          : [],
    }));
    const authorize = jest.fn(async (_client: PoolClient) => {});
    try {
      const registry = new WhatsAppConnectionRegistry(pool, tmpdir(), receiverPool);
      await expect(registry.enableAuthenticated(binding, authorize)).rejects.toMatchObject({
        code: 'WHATSAPP_CONNECTION_AUTH_REQUIRED',
      });
      row = {
        tenant_id: binding.tenantId,
        river_user_id: binding.riverUserId,
        account_id: binding.accountId,
        label: binding.label,
        store_path: binding.storePath,
        time_zone: binding.timeZone,
        registered: true,
        authenticated: true,
        desired_running: true,
        phase: 'stopped',
        lease_active: false,
        last_connected_at: new Date(),
        capture_phase: 'idle',
        capture_source_cursor: null,
      };
      await expect(registry.enableAuthenticated(binding, authorize)).resolves.toMatchObject({
        registered: true,
        authenticated: true,
        state: { desiredRunning: true },
      });
      const resume = query.mock.calls.find(([sql]) =>
        String(sql).includes('UPDATE leaf_whatsapp.connections SET desired_running=true'),
      );
      expect(resume?.[0]).toEqual(expect.stringMatching(/registered=true AND authenticated=true/));
      expect(resume?.[1]).toEqual([binding.tenantId, binding.accountId]);
      expect(authorize).toHaveBeenCalledTimes(3);
    } finally {
      jest.restoreAllMocks();
      await Promise.all([pool.end(), receiverPool.end()]);
    }
  });

  test('claim binds the lease token at the third PostgreSQL parameter', async () => {
    const pool = new Pool();
    const receiverPool = new Pool();
    const client = Object.assign(new Client(), { release: jest.fn() });
    const binding: WhatsAppBinding = {
      tenantId: 'synthetic-claim-tenant',
      riverUserId: 'synthetic-owner',
      accountId: 'a712083f-03b4-46fd-b98e-8c0bdd468a91',
      label: 'Personal',
      storePath: join(tmpdir(), 'a712083f-03b4-46fd-b98e-8c0bdd468a91'),
      timeZone: 'Asia/Singapore',
    };
    jest.spyOn(pool, 'connect').mockImplementation(async () => client);
    jest.spyOn(receiverPool, 'connect').mockImplementation(async () => client);
    const query = jest.spyOn(client, 'query').mockImplementation(async (sql) => ({
      command: 'UPDATE',
      rowCount: 1,
      oid: 0,
      fields: [],
      rows: String(sql).includes('pg_try_advisory_lock') ? [{ locked: true }] : [],
    }));
    const persistFinish = jest.spyOn(pool, 'query').mockImplementation(async () => ({
      command: 'UPDATE',
      rowCount: 1,
      oid: 0,
      fields: [],
      rows: [],
    }));
    const authorize = jest.fn(async (_client: PoolClient) => {});
    try {
      const registry = new WhatsAppConnectionRegistry(pool, tmpdir(), receiverPool);
      const lease = await registry.claim(binding, authorize);
      const update = query.mock.calls.find(([sql]) =>
        String(sql).includes('UPDATE leaf_whatsapp.connections SET lease_token='),
      );
      expect(update?.[0]).toContain('lease_token=$3');
      expect(update?.[1]).toEqual([binding.tenantId, binding.accountId, lease.token]);
      expect(authorize).toHaveBeenCalledTimes(2);
      await registry.finish(binding, lease.token, lease.client, 'failed', 'synthetic-failure');
      expect(client.release).toHaveBeenLastCalledWith(true);
      expect(persistFinish).toHaveBeenCalledWith(
        expect.stringContaining('UPDATE leaf_whatsapp.connections SET phase=$4'),
        [binding.tenantId, binding.accountId, lease.token, 'failed', 'synthetic-failure'],
      );
    } finally {
      jest.restoreAllMocks();
      await Promise.all([pool.end(), receiverPool.end()]);
    }
  });

  test.each([1, 2])(
    'claim releases the session lock when authorization check %i stalls',
    async (blockedCheck) => {
      const pool = new Pool();
      const receiverPool = new Pool();
      const leaseClient = Object.assign(new Client(), { release: jest.fn() });
      const authClient = Object.assign(new Client(), { release: jest.fn() });
      const binding: WhatsAppBinding = {
        tenantId: 'synthetic-claim-tenant',
        riverUserId: 'synthetic-owner',
        accountId: 'a712083f-03b4-46fd-b98e-8c0bdd468a91',
        label: 'Personal',
        storePath: join(tmpdir(), 'a712083f-03b4-46fd-b98e-8c0bdd468a91'),
        timeZone: 'Asia/Singapore',
      };
      let releaseGate!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      let checks = 0;
      jest.useFakeTimers({ doNotFake: ['setImmediate'] });
      jest.spyOn(receiverPool, 'connect').mockImplementation(async () => leaseClient);
      jest.spyOn(pool, 'connect').mockImplementation(async () => authClient);
      jest.spyOn(leaseClient, 'query').mockImplementation(async (sql) => ({
        command: 'UPDATE',
        rowCount: 1,
        oid: 0,
        fields: [],
        rows: String(sql).includes('pg_try_advisory_lock') ? [{ locked: true }] : [],
      }));
      const authorize = jest.fn(async (_client: PoolClient) => {
        checks++;
        if (checks === blockedCheck) await gate;
      });

      try {
        const registry = new WhatsAppConnectionRegistry(pool, tmpdir(), receiverPool);
        const claiming = registry.claim(binding, authorize);
        const outcome = claiming.then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        );
        await waitFor(() => checks === blockedCheck);
        await jest.advanceTimersByTimeAsync(connectionAuthorizationTimeoutMs);
        await expect(outcome).resolves.toMatchObject({
          ok: false,
          error: { code: 'WHATSAPP_CONNECTION_AUTHORIZATION_TIMEOUT' },
        });
        expect(leaseClient.release).toHaveBeenLastCalledWith(true);
        expect(authClient.release).toHaveBeenLastCalledWith(true);
      } finally {
        releaseGate();
        jest.useRealTimers();
        jest.restoreAllMocks();
        await Promise.all([pool.end(), receiverPool.end()]);
      }
    },
  );

  test('create inserts root/UUID with exact tenant/user scope and returns that binding', async () => {
    const pool = new Pool();
    const receiverPool = new Pool();
    const client = Object.assign(new Client(), { release: jest.fn() });
    const id = 'a712083f-03b4-46fd-b98e-8c0bdd468a91';
    const owner = { tenantId: 'synthetic-allocation-tenant', riverUserId: 'synthetic-owner' };
    const root = tmpdir();
    const path = join(root, id);
    jest.spyOn(crypto, 'randomUUID').mockReturnValue(id);
    jest.spyOn(pool, 'connect').mockImplementation(async () => client);
    const query = jest.spyOn(client, 'query').mockImplementation(async () => ({
      command: 'INSERT',
      rowCount: 1,
      oid: 0,
      fields: [],
      rows: [
        {
          tenant_id: owner.tenantId,
          river_user_id: owner.riverUserId,
          account_id: id,
          label: 'Personal',
          store_path: path,
          time_zone: 'Asia/Singapore',
          registered: true,
          authenticated: false,
          desired_running: false,
          phase: 'idle',
          lease_active: false,
          capture_phase: 'idle',
          capture_source_cursor: null,
        },
      ],
    }));
    const authorize = jest.fn(async (_client: PoolClient) => {});
    try {
      const registry = new WhatsAppConnectionRegistry(pool, root, receiverPool);
      const created = await registry.create(
        owner,
        { label: 'Personal', timeZone: 'Asia/Singapore' },
        authorize,
      );
      expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO'), [
        owner.tenantId,
        owner.riverUserId,
        id,
        'Personal',
        path,
        'Asia/Singapore',
      ]);
      expect(created.binding).toEqual({
        ...owner,
        accountId: id,
        label: 'Personal',
        storePath: path,
        timeZone: 'Asia/Singapore',
      });
      expect(authorize).toHaveBeenCalledTimes(2);
      expect(authorize).toHaveBeenCalledWith(client);
      expect(query).toHaveBeenLastCalledWith('COMMIT');
      expect(client.release).toHaveBeenCalledWith(false);
    } finally {
      jest.restoreAllMocks();
      await Promise.all([pool.end(), receiverPool.end()]);
    }
  });

  test('enable fails closed when an account conflict has a different owner', async () => {
    const pool = new Pool();
    const receiverPool = new Pool();
    const client = Object.assign(new Client(), { release: jest.fn() });
    jest.spyOn(pool, 'connect').mockImplementation(async () => client);
    const query = jest.spyOn(client, 'query').mockImplementation(async () => ({
      command: 'INSERT',
      rowCount: 0,
      oid: 0,
      fields: [],
      rows: [],
    }));
    const authorize = jest.fn(async (_client: PoolClient) => {});
    const root = tmpdir();
    const binding: WhatsAppBinding = {
      tenantId: 'synthetic-conflict-tenant',
      riverUserId: 'different-owner',
      accountId: 'a712083f-03b4-46fd-b98e-8c0bdd468a91',
      label: 'Personal',
      storePath: join(root, 'a712083f-03b4-46fd-b98e-8c0bdd468a91'),
      timeZone: 'Asia/Singapore',
    };

    try {
      const registry = new WhatsAppConnectionRegistry(pool, root, receiverPool);
      await expect(registry.enable(binding, authorize)).rejects.toMatchObject({
        code: 'WHATSAPP_BINDING_CONFLICT',
      });

      const upsert = query.mock.calls.find(
        ([statement]) =>
          typeof statement === 'string' && statement.includes('ON CONFLICT(account_id)'),
      );
      expect(upsert?.[0]).toEqual(
        expect.stringMatching(
          /WHERE connections\.tenant_id=EXCLUDED\.tenant_id\s+AND \(connections\.river_user_id=EXCLUDED\.river_user_id OR \$7::boolean\)\s+AND connections\.store_path=EXCLUDED\.store_path/,
        ),
      );
      expect(upsert?.[1]).toEqual([
        binding.tenantId,
        binding.riverUserId,
        binding.accountId,
        binding.label,
        binding.storePath,
        binding.timeZone,
        false,
      ]);
      expect(query).toHaveBeenCalledWith('ROLLBACK');
      expect(client.release).toHaveBeenCalledWith(false);
    } finally {
      jest.restoreAllMocks();
      await Promise.all([pool.end(), receiverPool.end()]);
    }
  });

  test('company assignment may restart a line from its current owner without changing registry ownership', async () => {
    const pool = new Pool();
    const receiverPool = new Pool();
    const client = Object.assign(new Client(), { release: jest.fn() });
    const root = tmpdir();
    const binding: WhatsAppBinding = {
      tenantId: 'synthetic-handover-tenant',
      riverUserId: 'new-assignee',
      accountId: 'a712083f-03b4-46fd-b98e-8c0bdd468a91',
      label: 'Hillcrest office',
      storePath: join(root, 'a712083f-03b4-46fd-b98e-8c0bdd468a91'),
      timeZone: 'Asia/Singapore',
      companyLine: true,
    };
    const row = {
      tenant_id: binding.tenantId,
      river_user_id: 'former-assignee',
      account_id: binding.accountId,
      label: binding.label,
      store_path: binding.storePath,
      time_zone: binding.timeZone,
      registered: true,
      authenticated: false,
      desired_running: true,
      phase: 'idle',
      lease_active: false,
      capture_phase: 'idle',
      capture_source_cursor: null,
    };
    jest.spyOn(pool, 'connect').mockImplementation(async () => client);
    const query = jest.spyOn(client, 'query').mockImplementation(async () => ({
      command: 'INSERT',
      rowCount: 1,
      oid: 0,
      fields: [],
      rows: [row],
    }));
    const authorize = jest.fn(async (_client: PoolClient) => {});

    try {
      const registry = new WhatsAppConnectionRegistry(pool, root, receiverPool);
      await expect(registry.enable(binding, authorize, true)).resolves.toMatchObject({
        binding: {
          tenantId: binding.tenantId,
          riverUserId: 'former-assignee',
          accountId: binding.accountId,
          storePath: binding.storePath,
        },
        state: { desiredRunning: true },
      });
      expect(query).toHaveBeenCalledWith(expect.stringContaining('ON CONFLICT(account_id)'), [
        binding.tenantId,
        binding.riverUserId,
        binding.accountId,
        binding.label,
        binding.storePath,
        binding.timeZone,
        true,
      ]);
      const upsert = query.mock.calls.find(
        ([statement]) =>
          typeof statement === 'string' && statement.includes('ON CONFLICT(account_id)'),
      );
      expect(upsert?.[0]).toEqual(
        expect.stringMatching(
          /WHERE connections\.tenant_id=EXCLUDED\.tenant_id\s+AND \(connections\.river_user_id=EXCLUDED\.river_user_id OR \$7::boolean\)\s+AND connections\.store_path=EXCLUDED\.store_path/,
        ),
      );
      expect(upsert?.[0]).toEqual(expect.stringContaining('DO UPDATE SET desired_running=true'));
    } finally {
      jest.restoreAllMocks();
      await Promise.all([pool.end(), receiverPool.end()]);
    }
  });
});

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;

integration('connection leases in real isolated PostgreSQL without provider processes', () => {
  const database = {
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 1,
    connectionTimeoutMillis: 2000,
    query_timeout: 2000,
  };
  const pool = new Pool(database);
  const receiverPool = new Pool(database);
  const replicaPool = new Pool(database);
  const tenantId = `whatsapp-connection-test-${randomUUID()}`;
  const owner = { tenantId, riverUserId: 'connection-test-owner' };
  const root = tmpdir();
  const registry = new WhatsAppConnectionRegistry(pool, root, receiverPool);
  const replica = new WhatsAppConnectionRegistry(pool, root, replicaPool);
  const held = new Set<{
    binding: WhatsAppBinding;
    token: string;
    client: PoolClient;
    registry: WhatsAppConnectionRegistry;
  }>();
  let verified = false;
  const authorize = async (client: PoolClient) => {
    const result = await client.query<{ authorized: boolean }>(
      'SELECT current_database()=$1 AND current_user=$2 AS authorized',
      [database.database, database.user],
    );
    if (result.rows[0]?.authorized !== true) throw new FoundationError('SESSION_INVALID');
  };
  const create = async () =>
    registry.create(
      owner,
      { label: 'Isolated connection test', timeZone: 'Asia/Singapore' },
      authorize,
    );
  const service = () =>
    new WhatsAppConnections({
      pool,
      receiverPool,
      config: {
        executablePath: join(root, 'not-executed'),
        executableSha256: '0'.repeat(64),
        storeRoot: root,
        maxReceivers: 1,
      },
      operatorBindings: () => [],
      authorizeBackground: async (_binding, client) => authorize(client),
      capture: async () => {
        throw new Error('PROVIDER_CAPTURE_NOT_ALLOWED_IN_READ_TEST');
      },
      reportFailure: (code) => {
        throw new Error(code);
      },
    });
  const claim = async (binding: WhatsAppBinding, selected = registry) => {
    const lease = { ...(await selected.claim(binding, authorize)), binding, registry: selected };
    held.add(lease);
    return lease;
  };
  const finish = async (
    lease: Awaited<ReturnType<typeof claim>>,
    phase: 'stopped' | 'expired' | 'failed' = 'stopped',
  ) => {
    try {
      await lease.registry.finish(lease.binding, lease.token, lease.client, phase);
    } finally {
      held.delete(lease);
    }
  };

  beforeAll(async () => {
    const target = await pool.query<{ database: string; role: string; port: number }>(
      'SELECT current_database() AS database,current_user AS role,inet_server_port() AS port',
    );
    if (
      target.rows[0]?.database !== database.database ||
      target.rows[0]?.role !== database.user ||
      target.rows[0]?.port !== 5432
    )
      throw new Error('WHATSAPP_CONNECTION_TEST_REQUIRES_ISOLATED_DATABASE');
    verified = true;
    await registry.bootstrap();
    await replica.bootstrap();
  });
  afterEach(async () => {
    for (const lease of held) await finish(lease);
  });
  afterAll(async () => {
    try {
      if (verified) {
        if (!/^whatsapp-connection-test-[0-9a-f-]{36}$/.test(tenantId))
          throw new Error('TEST_CLEANUP_SCOPE_INVALID');
        await pool.query('DELETE FROM leaf_whatsapp.connections WHERE tenant_id=$1', [tenantId]);
        const remaining = await pool.query<{ count: string }>(
          'SELECT count(*) FROM leaf_whatsapp.connections WHERE tenant_id=$1',
          [tenantId],
        );
        if (remaining.rows[0].count !== '0') throw new Error('TEST_TENANT_CLEANUP_FAILED');
      }
    } finally {
      await Promise.all([receiverPool.end(), replicaPool.end(), pool.end()]);
    }
  });

  test('bootstrap/create stores isolated UUID ownership and defaults without connecting', async () => {
    const row = await create();
    expect(row.binding).toMatchObject(owner);
    expect(row.binding.storePath).toBe(join(root, row.binding.accountId));
    expect(row.registered).toBe(true);
    expect(row.authenticated).toBe(false);
    expect(row.state).toMatchObject({
      phase: 'idle',
      desiredRunning: false,
      verifiedConnected: false,
    });
    expect(
      (await registry.get({ ...row.binding, riverUserId: 'other-owner' }))?.binding.riverUserId,
    ).toBe(owner.riverUserId);
    await expect(
      service().state({ ...owner, riverUserId: 'other-owner' }, row.binding.accountId),
    ).rejects.toThrow('ACCOUNT_NOT_FOUND');
    expect(await registry.get({ ...row.binding, tenantId: `${tenantId}-other` })).toBeUndefined();
  });
  test('revocation at post-write authorization rolls back actual create transaction', async () => {
    const before = await registry.bindings();
    let checks = 0;
    await expect(
      registry.create(
        owner,
        { label: 'Revoked test', timeZone: 'Asia/Singapore' },
        async (client) => {
          await authorize(client);
          if (++checks === 2) throw new FoundationError('SESSION_INVALID');
        },
      ),
    ).rejects.toThrow('SESSION_INVALID');
    expect((await registry.bindings()).filter((binding) => binding.tenantId === tenantId)).toEqual(
      before.filter((binding) => binding.tenantId === tenantId),
    );
  });
  test('enable cannot claim another owner account; disabled row cannot obtain a lease', async () => {
    const row = await create();
    await expect(registry.claim(row.binding, authorize)).rejects.toThrow('CONNECTION_STOPPED');
    await expect(
      registry.enable({ ...row.binding, riverUserId: 'other-owner' }, authorize),
    ).rejects.toThrow('BINDING_CONFLICT');
    expect((await registry.get(row.binding))?.state.desiredRunning).toBe(false);
    expect((await registry.enable(row.binding, authorize)).state.desiredRunning).toBe(true);
  });
  test('real QR/authenticated/connected observations and heartbeat persist provider-state transitions', async () => {
    const row = await create();
    await registry.enable(row.binding, authorize);
    const lease = await claim(row.binding);
    await registry.observe(row.binding, lease.token, lease.client, 'pairing', {
      code: 'isolated-test-event-not-provider-QR',
      expiresAt: new Date(Date.now() + 30000),
    });
    expect((await registry.get(row.binding))?.state).toMatchObject({
      phase: 'pairing',
      verifiedConnected: false,
      qrCode: 'isolated-test-event-not-provider-QR',
    });
    await registry.authenticated(row.binding, lease.token, lease.client);
    expect(await registry.get(row.binding)).toMatchObject({
      authenticated: true,
      state: { phase: 'reconnecting', verifiedConnected: false },
    });
    expect((await registry.get(row.binding))?.state.qrCode).toBeUndefined();
    await registry.observe(row.binding, lease.token, lease.client, 'connected');
    expect(await registry.get(row.binding)).toMatchObject({
      authenticated: true,
      state: { phase: 'connected', verifiedConnected: true, desiredRunning: true },
    });
    expect(await registry.heartbeat(row.binding, lease.token, lease.client)).toBe(true);
    expect(await registry.heartbeat(row.binding, randomUUID(), lease.client)).toBe(false);
    await expect(
      registry.observe(row.binding, randomUUID(), lease.client, 'connected'),
    ).rejects.toThrow('CONNECTION_STOPPED');
  });
  test('legacy operator sync-connected SQL marks authenticated and survives restart recovery', async () => {
    const binding: WhatsAppBinding = {
      ...owner,
      accountId: randomUUID(),
      label: 'Isolated operator binding',
      timeZone: 'Asia/Singapore',
      storePath: join(root, randomUUID()),
    };
    expect(await registry.get(binding)).toBeUndefined();
    expect(await registry.enable(binding, authorize)).toMatchObject({
      registered: false,
      authenticated: false,
    });
    const lease = await claim(binding);
    await registry.observe(binding, lease.token, lease.client, 'connected');
    expect(await registry.get(binding)).toMatchObject({
      registered: false,
      authenticated: true,
      state: { verifiedConnected: true },
    });
    await finish(lease);
    expect(
      (await replica.recoverable()).some((value) => value.binding.accountId === binding.accountId),
    ).toBe(true);
    const restarted = await claim(binding, replica);
    await replica.observe(binding, restarted.token, restarted.client, 'connected');
    expect((await registry.get(binding))?.state.verifiedConnected).toBe(true);
  });
  test('two actual receiver pools enforce exclusive advisory lock, then release permits takeover', async () => {
    const row = await create();
    await registry.enable(row.binding, authorize);
    const first = await claim(row.binding);
    await expect(replica.claim(row.binding, authorize)).rejects.toThrow('CONNECTION_RUNNING');
    await finish(first);
    const second = await claim(row.binding, replica);
    expect(second.token).not.toBe(first.token);
    expect(await replica.heartbeat(row.binding, second.token, second.client)).toBe(true);
  });
  test('saturated dedicated receiver pool never occupies the owner/auth query pool', async () => {
    const first = await create();
    const second = await create();
    await registry.enable(first.binding, authorize);
    await registry.enable(second.binding, authorize);
    await claim(first.binding);
    await claim(second.binding, replica);
    expect(receiverPool.idleCount).toBe(0);
    expect(replicaPool.idleCount).toBe(0);
    expect(receiverPool.totalCount).toBe(1);
    expect(replicaPool.totalCount).toBe(1);
    const count = await pool.query<{ count: string }>(
      'SELECT count(*) FROM leaf_whatsapp.connections WHERE tenant_id=$1',
      [tenantId],
    );
    expect(Number(count.rows[0].count)).toBeGreaterThanOrEqual(2);
    expect((await registry.get(first.binding))?.binding.riverUserId).toBe(owner.riverUserId);
    expect(pool.waitingCount).toBe(0);
  });
  test('cold service and registry reads reuse held max1 client and preserve transaction-local revocation', async () => {
    const row = await create();
    await registry.enable(row.binding, authorize);
    const lease = await claim(row.binding);
    await registry.observe(row.binding, lease.token, lease.client, 'connected');
    const connections = service();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      expect(pool.idleCount).toBe(0);
      expect(pool.totalCount).toBe(1);
      expect(
        (await registry.bindings(client)).some(
          (binding) => binding.accountId === row.binding.accountId,
        ),
      ).toBe(true);
      expect((await registry.get(row.binding, client))?.authenticated).toBe(true);
      expect(
        (await connections.resolveBindings(client)).some(
          (binding) => binding.accountId === row.binding.accountId,
        ),
      ).toBe(true);
      expect(await connections.isRegistered(owner, row.binding.accountId, client)).toBe(true);
      expect(
        (await connections.state(owner, row.binding.accountId, client)).verifiedConnected,
      ).toBe(true);
      await connections.assertReady(row.binding, client);
      await expect(
        connections.state({ ...owner, riverUserId: 'wrong-owner' }, row.binding.accountId, client),
      ).rejects.toThrow('ACCOUNT_NOT_FOUND');
      await client.query(
        'UPDATE leaf_whatsapp.connections SET desired_running=false WHERE tenant_id=$1 AND account_id=$2',
        [tenantId, row.binding.accountId],
      );
      expect((await connections.state(owner, row.binding.accountId, client)).phase).toBe(
        'stopping',
      );
      await expect(connections.assertReady(row.binding, client)).rejects.toThrow('NOT_READY');
      await client.query(
        'UPDATE leaf_whatsapp.connections SET river_user_id=$3 WHERE tenant_id=$1 AND account_id=$2',
        [tenantId, row.binding.accountId, 'revoked-owner'],
      );
      expect((await registry.get(row.binding, client))?.binding.riverUserId).toBe('revoked-owner');
      await expect(connections.state(owner, row.binding.accountId, client)).rejects.toThrow(
        'ACCOUNT_NOT_FOUND',
      );
      await expect(connections.isRegistered(owner, row.binding.accountId, client)).rejects.toThrow(
        'ACCOUNT_NOT_FOUND',
      );
      await expect(connections.assertReady(row.binding, client)).rejects.toThrow(
        'ACCOUNT_NOT_FOUND',
      );
      expect(pool.waitingCount).toBe(0);
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
      await connections.shutdown();
    }
    expect((await registry.get(row.binding))?.state.verifiedConnected).toBe(true);
  });
  test('actual write authorization reads its own transaction without a nested max1 pool borrow', async () => {
    const row = await create();
    const connections = service();
    const observed: boolean[] = [];
    try {
      await registry.enable(row.binding, async (client) => {
        await authorize(client);
        observed.push(
          (await connections.state(owner, row.binding.accountId, client)).desiredRunning,
        );
        expect(await connections.isRegistered(owner, row.binding.accountId, client)).toBe(true);
        expect((await registry.get(row.binding, client))?.binding.riverUserId).toBe(
          owner.riverUserId,
        );
      });
      expect(observed).toEqual([false, true]);
      expect(pool.waitingCount).toBe(0);
    } finally {
      await connections.shutdown();
    }
  });
  test('disable fences observations, exposes stopping, clears QR and prevents recovery', async () => {
    const row = await create();
    await registry.enable(row.binding, authorize);
    const lease = await claim(row.binding);
    await registry.observe(row.binding, lease.token, lease.client, 'connected');
    await registry.disable(row.binding, authorize);
    expect((await registry.get(row.binding))?.state).toMatchObject({
      phase: 'stopping',
      desiredRunning: false,
      verifiedConnected: false,
    });
    expect(await registry.heartbeat(row.binding, lease.token, lease.client)).toBe(false);
    await expect(
      registry.observe(row.binding, lease.token, lease.client, 'connected'),
    ).rejects.toThrow('CONNECTION_STOPPED');
    await finish(lease);
    expect((await registry.get(row.binding))?.state.phase).toBe('stopped');
    expect(
      (await registry.recoverable()).some(
        (value) => value.binding.accountId === row.binding.accountId,
      ),
    ).toBe(false);
  });
  test.each(['expired', 'failed'] as const)(
    '%s completion disables durable restart consent',
    async (phase) => {
      const row = await create();
      await registry.enable(row.binding, authorize);
      const lease = await claim(row.binding);
      await registry.observe(row.binding, lease.token, lease.client, 'connected');
      await finish(lease, phase);
      expect((await registry.get(row.binding))?.state).toMatchObject({
        phase,
        desiredRunning: false,
        verifiedConnected: false,
      });
      expect(
        (await registry.recoverable()).some(
          (value) => value.binding.accountId === row.binding.accountId,
        ),
      ).toBe(false);
    },
  );
});
