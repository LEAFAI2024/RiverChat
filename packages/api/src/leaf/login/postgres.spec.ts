import { Pool } from 'pg';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { VerifiedIdentity } from '../foundation/types';
import type { LeafLoginAuthorityPort } from './authority-client';
import { LeafFoundation, hash } from '../foundation/service';
import { FoundationError } from '../foundation/types';
import { LeafNativeScopeStore } from '../foundation/nativeScope';
import { LeafLoginClient } from './client';
import { LeafLoginBridge } from './bridge';
import { createLeafNativeUserProvisioner } from './provision';
import { createLeafScopeProvisioning } from './scopeProvision';
import type { NativeLeafUser } from './provision';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';

const testDatabaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = testDatabaseURL ? describe : describe.skip;
integration('Login Bridge with real PostgreSQL and local HTTP source', () => {
  const pool = new Pool({ connectionString: testDatabaseURL });
  const key = Buffer.alloc(32, 7);
  const tenantId = `bridge-test-${randomUUID()}`;
  let sourceId = String(Date.now());
  let sourceEmail = '';
  let sourceName = '';
  let sourceFullName = '';
  let loginStatus = 1;
  let profileStatus = 1;
  let groupStatus = 1;
  let unavailablePaths = new Set<string>();
  let sourceGroups: Array<{ id_group: string; group_name: string }> = [];
  let accessFailure = false;
  const nativeInputs: Array<{ id: string; identity: VerifiedIdentity }> = [];
  const server = createServer((request, response) => {
    request.resume();
    response.setHeader('Content-Type', 'application/json');
    if (unavailablePaths.has(request.url ?? '')) {
      response.statusCode = 503;
      response.end(JSON.stringify({ status_code: 0 }));
      return;
    }
    response.end(
      JSON.stringify(
        request.url === '/api/user/group'
          ? { status_code: groupStatus, group: sourceGroups }
          : {
              status_code: request.url === '/api/user/login' ? loginStatus : profileStatus,
              id_user: sourceId,
              user_email: sourceEmail,
              user_name: sourceName,
              user_fullname: sourceFullName,
              user_role_codes: [],
              session_token: 'opaque-test-token',
            },
      ),
    );
  });
  let bridge: LeafLoginBridge;
  const foundation = new LeafFoundation({
    pool,
    accessClient: {
      getUserAccess: async (userId, groupId) => {
        if (accessFailure) throw new FoundationError('ACCESS_SERVICE_AUTH_FAILED');
        return {
          user_id: userId,
          group_id: groupId,
          packages: [
            {
              package_id: 'test-package',
              package_code: 'test-package',
              package_name: 'Test package',
              roles: [{ id: 'test-role', role_code: 'reader', role_name: 'Reader' }],
              modules: [],
            },
          ],
        };
      },
    },
  });
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as AddressInfo;
    bridge = new LeafLoginBridge({
      pool,
      foundation,
      tenantId,
      encryptionKey: key,
      sessionTtlMs: 7 * 86400000,
      loginClient: new LeafLoginClient({
        baseUrl: `http://127.0.0.1:${address.port}/api/`,
        getAppSecret: () => 'isolated-test-secret',
      }),
      provisionUser: async (id, identity) => {
        nativeInputs.push({ id, identity });
      },
    });
    await Promise.all([bridge.bootstrap(), bridge.bootstrap()]);
  });
  beforeEach(() => {
    sourceId = String(Number(sourceId) + 1);
    sourceEmail = `bridge-${randomUUID()}@example.org`;
    loginStatus = 1;
    profileStatus = 1;
    groupStatus = 1;
    unavailablePaths = new Set();
    sourceName = '';
    sourceFullName = '';
    sourceGroups = [{ id_group: '764', group_name: 'Synthetic test Group' }];
    accessFailure = false;
  });
  afterAll(async () => {
    try {
      await pool.query(
        `UPDATE leaf_foundation.bridge_sessions SET revoked_at=clock_timestamp(),protected_session=''
        WHERE tenant_id=$1 AND revoked_at IS NULL`,
        [tenantId],
      );
      await pool.query(
        `UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp()
        WHERE tenant_id=$1 AND revoked_at IS NULL`,
        [tenantId],
      );
      for (const table of [
        'bridge_sessions', 'sessions', 'rooms', 'scopes', 'jobs', 'snapshots', 'memberships',
        'audits', 'social_room_revocations', 'project_services', 'projects', 'identities',
        'upstream_credentials', 'login_bindings', 'identity_leases', 'authority_login_attempts',
        'login_policy',
      ]) {
        await pool.query(`DELETE FROM leaf_foundation.${table} WHERE tenant_id=$1`, [tenantId]);
      }
    } finally {
      await pool.end();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('keeps stable native identity on concurrent logins and strips token at provisioning', async () => {
    const [a, b] = await Promise.all([
      bridge.login(sourceEmail, 'password'),
      bridge.login(sourceEmail, 'password'),
    ]);
    expect(a.riverUserId).toBe(b.riverUserId);
    expect(a.sessionId).not.toBe(b.sessionId);
    expect(nativeInputs.slice(-2).every(({ identity }) => !('sessionToken' in identity))).toBe(
      true,
    );
    const refreshed = await bridge.refresh(
      await bridge.context(a.riverUserId, a.sessionId),
      'login',
      randomUUID(),
    );
    expect(refreshed.success).toBe(true);
    const stored = await pool.query<{ protected_session: string }>(
      'SELECT protected_session FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND river_user_id=$2',
      [tenantId, a.riverUserId],
    );
    expect(stored.rows.every((row) => !row.protected_session.includes('opaque-test-token'))).toBe(
      true,
    );
    expect(stored.rows[0].protected_session).not.toBe(stored.rows[1].protected_session);
  });

  it('completes verified concurrent login and scope registration with one main pool connection', async () => {
    sourceGroups = [];
    const mainPool = new Pool({ connectionString: testDatabaseURL, max: 1, connectionTimeoutMillis: 1000 });
    const leasePool = new Pool({ connectionString: testDatabaseURL, max: 2, connectionTimeoutMillis: 1000 });
    const localTenant = `${tenantId}-single-${randomUUID()}`;
    const localFoundation = new LeafFoundation({
      pool: mainPool,
      accessClient: { getUserAccess: async () => { throw new Error('UNEXPECTED_ACCESS'); } },
    });
    const scopes = new LeafNativeScopeStore(mainPool);
    const nativeUsers = new Map<string, NativeLeafUser>();
    const provision = createLeafNativeUserProvisioner({
      tenantId: localTenant,
      findNativeUser: async (id) => nativeUsers.get(id) ?? null,
      createNativeUser: async (id, verified) => {
        nativeUsers.set(id, {
          _id: { toString: () => id }, provider: 'leaf', idOnTheSource: verified.leafUserId,
          createdAt: new Date('2026-01-01T00:00:00.000Z'), tenantId: localTenant,
        });
      },
      updateNativeUser: async () => {},
      invalidateNativeUser: async () => {},
      registerNativeNamespace: createLeafScopeProvisioning(scopes, {
        businessTenantId: localTenant, identityTenantId: localTenant,
      }),
      reportFailure: () => {},
    });
    const address = server.address() as AddressInfo;
    let failAfterProvision = true;
    const localBridge = new LeafLoginBridge({
      pool: mainPool,
      leasePool,
      foundation: localFoundation,
      tenantId: localTenant,
      encryptionKey: key,
      sessionTtlMs: 7 * 86400000,
      loginClient: new LeafLoginClient({
        baseUrl: `http://127.0.0.1:${address.port}/api/`,
        getAppSecret: () => 'isolated-test-secret',
      }),
      provisionUser: async (id, verified, client) => {
        await provision(id, verified, client);
        if (failAfterProvision) {
          failAfterProvision = false;
          throw new Error('SYNTHETIC_FAILURE_AFTER_PROVISION');
        }
      },
    });
    let bootstrapped = false;
    try {
      await localBridge.bootstrap();
      bootstrapped = true;
      await expect(localBridge.login(sourceEmail, 'password')).rejects.toThrow(
        'SYNTHETIC_FAILURE_AFTER_PROVISION',
      );
      const beforeRetry = await mainPool.query<{ bindings: string; events: string }>(
        `SELECT
          (SELECT count(*)::text FROM leaf_foundation.native_scope_bindings WHERE business_tenant_id=$1) AS bindings,
          (SELECT count(*)::text FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1) AS events`,
        [localTenant],
      );
      expect(beforeRetry.rows[0]).toEqual({ bindings: '0', events: '0' });
      const [first, second] = await Promise.all([
        localBridge.login(sourceEmail, 'password'),
        localBridge.login(sourceEmail, 'password'),
      ]);
      expect(first.riverUserId).toBe(second.riverUserId);
      const native = nativeUsers.get(first.riverUserId);
      if (!native) throw new Error('SYNTHETIC_USER_MISSING');
      await expect(scopes.resolveRegisteredNamespace({
        businessTenantId: localTenant,
        nativeUserId: first.riverUserId,
        provider: native.provider,
        idOnTheSource: native.idOnTheSource,
        createdAt: native.createdAt,
        tenantId: native.tenantId,
      })).resolves.toEqual({ kind: 'tenant', tenantId: localTenant });
      const counts = await mainPool.query<{ bindings: string; events: string }>(
        `SELECT
          (SELECT count(*)::text FROM leaf_foundation.native_scope_bindings WHERE business_tenant_id=$1) AS bindings,
          (SELECT count(*)::text FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1) AS events`,
        [localTenant],
      );
      expect(counts.rows[0]).toEqual({ bindings: '1', events: '1' });
    } finally {
      try {
        if (bootstrapped) {
          await mainPool.query('DELETE FROM leaf_foundation.native_scope_events WHERE business_tenant_id=$1', [localTenant]);
          await mainPool.query('DELETE FROM leaf_foundation.native_scope_bindings WHERE business_tenant_id=$1', [localTenant]);
          for (const table of ['bridge_sessions', 'sessions', 'snapshots', 'memberships', 'audits', 'identities', 'login_bindings', 'identity_leases']) {
            await mainPool.query(`DELETE FROM leaf_foundation.${table} WHERE tenant_id=$1`, [localTenant]);
          }
        }
      } finally {
        await mainPool.end();
        await leasePool.end();
      }
    }
  });

  it('rejects another native owner and tampered context without revoking valid session', async () => {
    const session = await bridge.login(sourceEmail, 'password');
    const context = await bridge.context(session.riverUserId, session.sessionId);
    await expect(bridge.context('other-native-user', session.sessionId)).rejects.toThrow(
      'SESSION_INVALID',
    );
    await expect(
      bridge.refresh({ ...context, leafUserId: '999999999' }, 'manual', 'mismatch-test'),
    ).rejects.toThrow('INVALID_CONTEXT');
    await expect(bridge.logout({ ...context, leafUserId: '999999999' })).rejects.toThrow(
      'INVALID_CONTEXT',
    );
    await expect(bridge.context(session.riverUserId, session.sessionId)).resolves.toEqual(context);
  });

  it('keeps the verified name on its exact session, not the mutable shared identity row', async () => {
    sourceName = 'alice17';
    sourceFullName = 'Alice';
    const alice = await bridge.login(sourceEmail, 'password');
    sourceName = 'manager18';
    sourceFullName = 'Manager';
    const manager = await bridge.login(sourceEmail, 'password');
    expect(alice.riverUserId).toBe(manager.riverUserId);
    expect(await bridge.sessionContext(alice.riverUserId, alice.sessionId)).toMatchObject({
      context: { leafUserId: sourceId },
      verifiedName: 'Alice',
    });
    expect(await bridge.sessionContext(manager.riverUserId, manager.sessionId)).toMatchObject({
      verifiedName: 'Manager',
    });
    await expect(bridge.sessionContext('other-native-user', alice.sessionId)).rejects.toThrow(
      'SESSION_INVALID',
    );
  });

  it('refreshes the verified display name from the same authenticated session', async () => {
    sourceName = 'alice17';
    sourceFullName = 'Alice';
    const session = await bridge.login(sourceEmail, 'password');
    sourceFullName = 'Alice Updated';
    await bridge.refresh(
      await bridge.context(session.riverUserId, session.sessionId),
      'manual',
      randomUUID(),
    );

    await expect(
      bridge.sessionContext(session.riverUserId, session.sessionId),
    ).resolves.toMatchObject({
      verifiedName: 'Alice Updated',
    });
  });

  it('does not invent a name for a session without a verified source name', async () => {
    const unnamed = await bridge.login(sourceEmail, 'password');
    const session = await bridge.sessionContext(unnamed.riverUserId, unnamed.sessionId);
    expect(session.verifiedName).toBeUndefined();
  });

  it('does not expose a revoked or expired session identity', async () => {
    sourceName = 'Alice';
    const revoked = await bridge.login(sourceEmail, 'password');
    await bridge.logout(await bridge.context(revoked.riverUserId, revoked.sessionId));
    await expect(bridge.sessionContext(revoked.riverUserId, revoked.sessionId)).rejects.toThrow(
      'SESSION_INVALID',
    );

    const expired = await bridge.login(sourceEmail, 'password');
    await pool.query(
      `UPDATE leaf_foundation.bridge_sessions SET expires_at=clock_timestamp()-interval '1 second'
       WHERE tenant_id=$1 AND session_hash=$2`,
      [tenantId, hash(expired.sessionId)],
    );
    await expect(bridge.sessionContext(expired.riverUserId, expired.sessionId)).rejects.toThrow(
      'SESSION_INVALID',
    );

    const foundationRevoked = await bridge.login(sourceEmail, 'password');
    await pool.query(
      `UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp()
       WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
      [tenantId, foundationRevoked.riverUserId, hash(foundationRevoked.sessionId)],
    );
    await expect(
      bridge.sessionContext(foundationRevoked.riverUserId, foundationRevoked.sessionId),
    ).rejects.toThrow('SESSION_INVALID');

    const foundationExpired = await bridge.login(sourceEmail, 'password');
    await pool.query(
      `UPDATE leaf_foundation.sessions SET expires_at=clock_timestamp()-interval '1 second'
       WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
      [tenantId, foundationExpired.riverUserId, hash(foundationExpired.sessionId)],
    );
    await expect(
      bridge.sessionContext(foundationExpired.riverUserId, foundationExpired.sessionId),
    ).rejects.toThrow('SESSION_INVALID');
  });

  it('keeps verified login available when Access Right refresh fails without granting a new scope', async () => {
    sourceGroups = [{ id_group: '764', group_name: 'Hillcrest' }];
    accessFailure = true;
    const login = await bridge.login(sourceEmail, 'password');
    const owner = await bridge.context(login.riverUserId, login.sessionId);
    const failed = await bridge.refresh(owner, 'login', randomUUID());
    expect(failed.success).toBe(false);
    expect(failed.groups[0]?.errorCode).toBe('ACCESS_SERVICE_AUTH_FAILED');
    await expect(bridge.context(login.riverUserId, login.sessionId)).resolves.toEqual(owner);
    await expect(
      foundation.createScope(owner, {
        type: 'single',
        groupIds: ['764'],
        permission: { moduleCode: 'task', capability: 'read' },
      }),
    ).rejects.toMatchObject({ code: 'SNAPSHOT_NOT_USABLE' });

    accessFailure = false;
    const retry = await bridge.refresh(owner, 'manual', randomUUID());
    expect(retry.success).toBe(true);
    expect(nativeInputs[nativeInputs.length - 1]?.id).toBe(login.riverUserId);
  });

  it('does not turn missing current LEAF identity into a successful login', async () => {
    loginStatus = 0;
    await expect(bridge.login(sourceEmail, 'password')).rejects.toThrow(
      'LEAF_AUTHORIZATION_FAILED',
    );
  });

  it('serializes a room write against bridge logout without revoking another session', async () => {
    const first = await bridge.login(sourceEmail, 'password');
    const second = await bridge.login(sourceEmail, 'password');
    const owner = await bridge.context(first.riverUserId, first.sessionId);
    await bridge.refresh(owner, 'manual', randomUUID());
    let entered!: () => void;
    let release!: () => void;
    const writing = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gated = new LeafFoundation({
      pool: {
        connect: async () => {
          const connection = await pool.connect();
          return {
            query: async (sql: string, values?: unknown[]) => {
              if (sql.includes('INSERT INTO leaf_foundation.rooms')) {
                entered();
                await gate;
              }
              return connection.query(sql, values);
            },
            release: () => connection.release(),
          };
        },
      } as never,
      accessClient: { getUserAccess: jest.fn() },
    });
    const selection = gated.selectRoom(owner, { type: 'single', groupIds: ['764'] });
    let logout: Promise<void> | undefined;
    try {
      await writing;
      await expect(
        pool.query(
          `SELECT session_hash FROM leaf_foundation.sessions
           WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3 FOR UPDATE NOWAIT`,
          [owner.tenantId, owner.riverUserId, hash(owner.sessionId)],
        ),
      ).rejects.toMatchObject({ code: '55P03' });
      logout = bridge.logout(owner);
      let logoutWaiting = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const blocked = await pool.query<{ waiting: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM pg_stat_activity
             WHERE datname=current_database() AND wait_event_type='Lock'
               AND query LIKE 'UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp()%'
           ) AS waiting`,
        );
        if (blocked.rows[0]?.waiting) {
          logoutWaiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(logoutWaiting).toBe(true);
    } finally {
      release();
    }
    await selection;
    await logout;
    await expect(
      foundation.selectRoom(owner, { type: 'single', groupIds: ['764'] }),
    ).rejects.toThrow('SESSION_INVALID');
    await expect(bridge.context(second.riverUserId, second.sessionId)).resolves.toBeDefined();
  });

  it('rejects a room selection waiting behind bridge logout without writing a room', async () => {
    const first = await bridge.login(sourceEmail, 'password');
    const second = await bridge.login(sourceEmail, 'password');
    const owner = await bridge.context(first.riverUserId, first.sessionId);
    await bridge.refresh(owner, 'manual', randomUUID());
    let entered!: () => void;
    let release!: () => void;
    const holding = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const logoutPool = {
      connect: async () => {
        const client = await pool.connect();
        return {
          query: async (sql: string, values?: unknown[]) => {
            const result = await client.query(sql, values);
            if (sql.includes('INSERT INTO leaf_foundation.audits') && values?.[3] === 'logout') {
              entered();
              await gate;
            }
            return result;
          },
          release: () => client.release(),
        };
      },
    };
    const delayedLogout = new LeafLoginBridge({
      pool: logoutPool as unknown as Pool,
      foundation,
      tenantId,
      encryptionKey: key,
      sessionTtlMs: 7 * 86400000,
      loginClient: {} as LeafLoginClient,
      provisionUser: async () => undefined,
    });
    const logout = delayedLogout.logout(owner);
    let selection: Promise<unknown> | undefined;
    try {
      await holding;
      selection = foundation.selectRoom(owner, { type: 'single', groupIds: ['764'] });
      void selection.catch(() => undefined);
      let selectionWaiting = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        const blocked = await pool.query<{ waiting: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM pg_stat_activity
             WHERE datname=current_database() AND wait_event_type='Lock'
               AND query LIKE '%SELECT i.leaf_user_id FROM leaf_foundation.identities i%'
           ) AS waiting`,
        );
        if (blocked.rows[0]?.waiting) {
          selectionWaiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(selectionWaiting).toBe(true);
    } finally {
      release();
    }
    await logout;
    await expect(selection).rejects.toThrow('SESSION_INVALID');
    const rooms = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM leaf_foundation.rooms WHERE tenant_id=$1 AND river_user_id=$2',
      [tenantId, owner.riverUserId],
    );
    expect(rooms.rows[0].count).toBe('0');
    await expect(bridge.context(second.riverUserId, second.sessionId)).resolves.toBeDefined();
  });

  it('atomically revokes both session records and accepts repeated logout', async () => {
    const session = await bridge.login(sourceEmail, 'password');
    const context = await bridge.context(session.riverUserId, session.sessionId);
    await bridge.logout(context);
    await bridge.logout(context);
    await expect(bridge.context(session.riverUserId, session.sessionId)).rejects.toThrow(
      'SESSION_INVALID',
    );
    await expect(foundation.listGroups(context)).rejects.toThrow('SESSION_INVALID');
    const rows = await pool.query<{ protected_session: string }>(
      'SELECT protected_session FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND river_user_id=$2',
      [tenantId, session.riverUserId],
    );
    expect(rows.rows[0].protected_session).toBe('');
  });

  it.each([
    ['profile', 'denied', 'LEAF_PROFILE_REFRESH_DENIED'],
    ['group', 'denied', 'LEAF_GROUP_REFRESH_DENIED'],
    ['profile', 'unavailable', 'LOGIN_HTTP_FAILED'],
    ['group', 'unavailable', 'LOGIN_HTTP_FAILED'],
  ])(
    'preserves verified memberships and session when %s refresh is %s',
    async (endpoint, outcome, code) => {
      const session = await bridge.login(sourceEmail, 'password');
      const context = await bridge.context(session.riverUserId, session.sessionId);
      await bridge.refresh(context, 'manual', randomUUID());
      const before = await foundation.readWorkspaceContext(context);
      const path = endpoint === 'profile' ? '/api/user/view' : '/api/user/group';
      if (outcome === 'denied') {
        if (endpoint === 'profile') profileStatus = 0;
        else groupStatus = 0;
      } else {
        unavailablePaths.add(path);
      }

      await expect(bridge.refresh(context, 'reconnect', randomUUID())).rejects.toThrow(code);

      await expect(bridge.context(session.riverUserId, session.sessionId)).resolves.toEqual(
        context,
      );
      await expect(foundation.readWorkspaceContext(context)).resolves.toEqual(before);
    },
  );

  it('restores the same account cache key after logout and denies key sharing across users', async () => {
    const first = await bridge.login(sourceEmail, 'password');
    const firstContext = await bridge.context(first.riverUserId, first.sessionId);
    const cacheKey = bridge.cacheKey(firstContext);
    await bridge.logout(firstContext);
    const second = await bridge.login(sourceEmail, 'password');
    expect(bridge.cacheKey(await bridge.context(second.riverUserId, second.sessionId))).toBe(
      cacheKey,
    );
    sourceId = String(Number(sourceId) + 1);
    sourceEmail = `bridge-${randomUUID()}@example.org`;
    const other = await bridge.login(sourceEmail, 'password');
    expect(bridge.cacheKey(await bridge.context(other.riverUserId, other.sessionId))).not.toBe(
      cacheKey,
    );
  });

  it('does not count a direct-login legacy credential as a daily authority refresh', async () => {
    const session = await bridge.login(sourceEmail, 'password');
    await pool.query(
      `UPDATE leaf_foundation.bridge_sessions SET last_attempt_at=clock_timestamp()-interval '25 hours'
       WHERE tenant_id=$1 AND river_user_id=$2`,
      [tenantId, session.riverUserId],
    );
    await expect(bridge.daily()).resolves.toEqual({ attempted: 0, failures: [] });
  });

  it('runs daily refresh without a browser across independent PG-backed replicas and releases its lease', async () => {
    sourceGroups = [];
    const expiresAt = new Date(Date.now() + 3600000).toISOString();
    const authorityIdentity = () => ({
      leafUserId: sourceId,
      email: sourceEmail,
      name: 'Synthetic Authority User',
      memberships: [],
    });
    const unsupported = async (): Promise<never> => { throw new Error('UNEXPECTED_AUTHORITY_CALL'); };
    const authority: LeafLoginAuthorityPort = {
      authenticate: async () => ({ identity: authorityIdentity(), proof: 'a'.repeat(64), expiresAt }),
      verify: async () => authorityIdentity(),
      check: async () => ({ leafUserId: sourceId, expiresAt }),
      logout: unsupported,
      getPolicy: unsupported,
      setPolicy: unsupported,
      listSessions: unsupported,
      revoke: unsupported,
      migrate: unsupported,
    };
    const primary = new LeafLoginBridge({
      pool,
      foundation,
      tenantId,
      encryptionKey: key,
      sessionTtlMs: 7 * 86400000,
      authority,
      provisionUser: async () => {},
    });
    const session = await primary.login(sourceEmail, 'password');
    const replicaPool = new Pool({ connectionString: testDatabaseURL });
    const replicaFoundation = new LeafFoundation({
      pool: replicaPool,
      accessClient: {
        getUserAccess: async () => {
          throw new Error('NO_GROUP_FIXTURE_MUST_NOT_READ_ACCESS');
        },
      },
    });
    const replica = new LeafLoginBridge({
      pool: replicaPool,
      foundation: replicaFoundation,
      tenantId,
      encryptionKey: key,
      sessionTtlMs: 7 * 86400000,
      authority,
      provisionUser: async () => {
        throw new Error('DAILY_SYNC_MUST_NOT_PROVISION_NATIVE_USER');
      },
    });
    const makeDue = () =>
      pool.query(
        `UPDATE leaf_foundation.bridge_sessions SET last_attempt_at=clock_timestamp()-interval '25 hours'
        WHERE tenant_id=$1 AND river_user_id=$2`,
        [tenantId, session.riverUserId],
      );
    try {
      await replica.bootstrap();
      const [primaryPid, replicaPid] = await Promise.all([
        pool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'),
        replicaPool.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'),
      ]);
      expect(primaryPid.rows[0].pid).not.toBe(replicaPid.rows[0].pid);
      await makeDue();
      const results = await Promise.all([primary.daily(), replica.daily()]);
      expect(results.reduce((count, result) => count + result.attempted, 0)).toBe(1);
      expect(results.flatMap((result) => result.failures)).toEqual([]);
      const loserIndex = results.findIndex((result) => result.attempted === 0);
      expect(loserIndex).toBeGreaterThanOrEqual(0);
      const nextLeader = [primary, replica][loserIndex];
      const audits = await pool.query(
        `SELECT 1 FROM leaf_foundation.audits
        WHERE tenant_id=$1 AND river_user_id=$2 AND event='refresh:daily:no-groups'`,
        [tenantId, session.riverUserId],
      );
      expect(audits.rows).toHaveLength(1);
      await expect(nextLeader.daily()).resolves.toEqual({ attempted: 0, failures: [] });
      await makeDue();
      await expect(nextLeader.daily()).resolves.toEqual({ attempted: 1, failures: [] });
      const laterAudits = await pool.query(
        `SELECT 1 FROM leaf_foundation.audits
        WHERE tenant_id=$1 AND river_user_id=$2 AND event='refresh:daily:no-groups'`,
        [tenantId, session.riverUserId],
      );
      expect(laterAudits.rows).toHaveLength(2);
    } finally {
      await replicaPool.end();
      expect(replicaPool.totalCount).toBe(0);
      expect(replicaPool.idleCount).toBe(0);
    }
  });
});
