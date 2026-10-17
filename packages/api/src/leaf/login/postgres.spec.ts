import { Pool } from 'pg';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { VerifiedIdentity } from '../foundation/types';
import { LeafFoundation, hash } from '../foundation/service';
import { FoundationError } from '../foundation/types';
import { LeafLoginClient } from './client';
import { LeafLoginBridge } from './bridge';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';

const testDatabaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = testDatabaseURL ? describe : describe.skip;
integration('Login Bridge with real PostgreSQL and local HTTP source', () => {
  const pool = new Pool({ connectionString: testDatabaseURL });
  const key = Buffer.alloc(32, 7);
  const tenantId = `bridge-test-${Date.now()}`;
  let sourceId = String(Date.now());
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
              user_email: 'bridge@example.org',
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
    } finally {
      await pool.end();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('keeps stable native identity on concurrent logins and strips token at provisioning', async () => {
    const [a, b] = await Promise.all([
      bridge.login('bridge@example.org', 'password'),
      bridge.login('bridge@example.org', 'password'),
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

  it('rejects another native owner and tampered context without revoking valid session', async () => {
    const session = await bridge.login('bridge@example.org', 'password');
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
    const alice = await bridge.login('bridge@example.org', 'password');
    sourceName = 'manager18';
    sourceFullName = 'Manager';
    const manager = await bridge.login('bridge@example.org', 'password');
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
    const session = await bridge.login('bridge@example.org', 'password');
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
    const unnamed = await bridge.login('bridge@example.org', 'password');
    const session = await bridge.sessionContext(unnamed.riverUserId, unnamed.sessionId);
    expect(session.verifiedName).toBeUndefined();
  });

  it('does not expose a revoked or expired session identity', async () => {
    sourceName = 'Alice';
    const revoked = await bridge.login('bridge@example.org', 'password');
    await bridge.logout(await bridge.context(revoked.riverUserId, revoked.sessionId));
    await expect(bridge.sessionContext(revoked.riverUserId, revoked.sessionId)).rejects.toThrow(
      'SESSION_INVALID',
    );

    const expired = await bridge.login('bridge@example.org', 'password');
    await pool.query(
      `UPDATE leaf_foundation.bridge_sessions SET expires_at=clock_timestamp()-interval '1 second'
       WHERE tenant_id=$1 AND session_hash=$2`,
      [tenantId, hash(expired.sessionId)],
    );
    await expect(bridge.sessionContext(expired.riverUserId, expired.sessionId)).rejects.toThrow(
      'SESSION_INVALID',
    );

    const foundationRevoked = await bridge.login('bridge@example.org', 'password');
    await pool.query(
      `UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp()
       WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
      [tenantId, foundationRevoked.riverUserId, hash(foundationRevoked.sessionId)],
    );
    await expect(
      bridge.sessionContext(foundationRevoked.riverUserId, foundationRevoked.sessionId),
    ).rejects.toThrow('SESSION_INVALID');

    const foundationExpired = await bridge.login('bridge@example.org', 'password');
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
    const login = await bridge.login('bridge@example.org', 'password');
    const owner = await bridge.context(login.riverUserId, login.sessionId);
    const failed = await bridge.refresh(owner, 'login', randomUUID());
    expect(failed.success).toBe(false);
    expect(failed.groups[0]?.errorCode).toBe('ACCESS_SERVICE_AUTH_FAILED');
    await expect(bridge.context(login.riverUserId, login.sessionId)).resolves.toEqual(owner);
    const denied = await foundation.createScope(owner, {
      type: 'single',
      groupIds: ['764'],
      permission: { moduleCode: 'task', capability: 'read' },
    });
    expect(denied).toHaveProperty('error');

    accessFailure = false;
    const retry = await bridge.refresh(owner, 'manual', randomUUID());
    expect(retry.success).toBe(true);
    expect(nativeInputs[nativeInputs.length - 1]?.id).toBe(login.riverUserId);
  });

  it('does not turn missing current LEAF identity into a successful login', async () => {
    loginStatus = 0;
    await expect(bridge.login('bridge@example.org', 'password')).rejects.toThrow(
      'LEAF_AUTHORIZATION_FAILED',
    );
  });

  it('atomically revokes both session records and accepts repeated logout', async () => {
    const session = await bridge.login('bridge@example.org', 'password');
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
      const session = await bridge.login('bridge@example.org', 'password');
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
    const first = await bridge.login('bridge@example.org', 'password');
    const firstContext = await bridge.context(first.riverUserId, first.sessionId);
    const cacheKey = bridge.cacheKey(firstContext);
    await bridge.logout(firstContext);
    const second = await bridge.login('bridge@example.org', 'password');
    expect(bridge.cacheKey(await bridge.context(second.riverUserId, second.sessionId))).toBe(
      cacheKey,
    );
    sourceId = String(Number(sourceId) + 1);
    const other = await bridge.login('bridge@example.org', 'password');
    expect(bridge.cacheKey(await bridge.context(other.riverUserId, other.sessionId))).not.toBe(
      cacheKey,
    );
  });

  it('runs daily refresh without a browser across independent PG-backed replicas and releases its lease', async () => {
    const session = await bridge.login('bridge@example.org', 'password');
    sourceGroups = [];
    const replicaPool = new Pool({ connectionString: testDatabaseURL });
    const replicaFoundation = new LeafFoundation({
      pool: replicaPool,
      accessClient: {
        getUserAccess: async () => {
          throw new Error('NO_GROUP_FIXTURE_MUST_NOT_READ_ACCESS');
        },
      },
    });
    const address = server.address() as AddressInfo;
    const replica = new LeafLoginBridge({
      pool: replicaPool,
      foundation: replicaFoundation,
      tenantId,
      encryptionKey: key,
      sessionTtlMs: 7 * 86400000,
      loginClient: new LeafLoginClient({
        baseUrl: `http://127.0.0.1:${address.port}/api/`,
        getAppSecret: () => 'isolated-test-secret',
      }),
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
      const results = await Promise.all([bridge.daily(), replica.daily()]);
      expect(results.reduce((count, result) => count + result.attempted, 0)).toBe(1);
      expect(results.flatMap((result) => result.failures)).toEqual([]);
      const loserIndex = results.findIndex((result) => result.attempted === 0);
      expect(loserIndex).toBeGreaterThanOrEqual(0);
      const nextLeader = [bridge, replica][loserIndex];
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
