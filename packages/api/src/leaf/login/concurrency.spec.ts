import { Pool } from 'pg';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AuthContext, VerifiedIdentity } from '../foundation/types';
import { LeafFoundation, hash } from '../foundation/service';
import { AccessRightClient } from '../foundation/client';
import { accessFixture } from '../foundation/fixtures';
import { LeafLoginClient } from './client';
import { LeafLoginBridge } from './bridge';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';

/** Every identity, credential and permission below is synthetic, served only on loopback. */
const syntheticUserId = '910000001';
const syntheticGroupId = '920000001';
const deadlineMs = 8000;
type Outcome<T> = { ok: true; value: T } | { ok: false; error: Error };

async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`TIMEOUT:${label}`)), deadlineMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

class Gate {
  private enter!: () => void;
  private open!: () => void;
  readonly entered = new Promise<void>((resolve) => (this.enter = resolve));
  private readonly opened = new Promise<void>((resolve) => (this.open = resolve));
  async pause(): Promise<void> {
    this.enter();
    await bounded(this.opened, 'HTTP/provision gate');
  }

  release(): void {
    this.open();
  }
}

interface Replica {
  work: Pool;
  lease: Pool;
  applicationName: string;
  foundation: LeafFoundation;
  bridge: LeafLoginBridge;
}

class Harness {
  readonly tenantId = `synthetic-conc-${randomUUID()}`;
  readonly encryptionKey = randomBytes(32);
  readonly observer: Pool;
  readonly pools: Pool[] = [];
  readonly gates: Gate[] = [];
  readonly operations: Array<Promise<Outcome<object>>> = [];
  readonly connectionErrors: Error[] = [];
  readonly sourceErrors: Error[] = [];
  readonly releases: Array<() => Promise<void>> = [];
  readonly accessPauses = new Map<string, Gate>();
  readonly groupPauses = new Map<string, Gate>();
  readonly provisionPauses = new Map<string, Gate>();
  readonly provisioned: Array<{
    replica: string;
    riverUserId: string;
    identity: VerifiedIdentity;
  }> = [];

  readonly server = createServer((request, response) => {
    this.respond(request, response).catch((error: Error) => {
      this.sourceErrors.push(error);
      response.statusCode = 500;
      response.end(JSON.stringify({ error: 'SYNTHETIC_SOURCE_FAILED' }));
    });
  });

  membershipsPresent = true;
  tokenCount = 0;
  identityReads = 0;
  accessReads = 0;
  a!: Replica;
  b!: Replica;

  constructor(private readonly databaseURL: string) {
    this.observer = this.pool('observer', 2);
  }

  private pool(name: string, max: number): Pool {
    const pool = new Pool({
      connectionString: this.databaseURL,
      application_name: `${this.tenantId}:${name}`,
      max,
      connectionTimeoutMillis: deadlineMs,
      query_timeout: deadlineMs,
    });
    pool.on('error', (error) => this.connectionErrors.push(error));
    pool.on('connect', (client) =>
      client.on('error', (error) => this.connectionErrors.push(error)),
    );
    this.pools.push(pool);
    return pool;
  }

  async start(): Promise<void> {
    await bounded(
      new Promise<void>((resolve, reject) => {
        this.server.once('error', reject);
        this.server.listen(0, '127.0.0.1', resolve);
      }),
      'loopback listen',
    );
    const address = this.server.address() as AddressInfo;
    this.a = this.replica('a', address.port);
    this.b = this.replica('b', address.port);
    await bounded(Promise.all([this.a.bridge.bootstrap(), this.b.bridge.bootstrap()]), 'bootstrap');
  }

  private replica(name: string, port: number): Replica {
    const work = this.pool(`${name}:work`, 3);
    const lease = this.pool(`${name}:lease`, 1);
    const foundation = new LeafFoundation({
      pool: work,
      accessClient: new AccessRightClient({
        endpoint: `http://127.0.0.1:${port}/api/mcp`,
        getSecret: () => 'synthetic-access-key-not-production',
        timeoutMs: deadlineMs,
      }),
    });
    const bridge = new LeafLoginBridge({
      pool: work,
      leasePool: lease,
      foundation,
      tenantId: this.tenantId,
      encryptionKey: this.encryptionKey,
      sessionTtlMs: 3600000,
      loginClient: new LeafLoginClient({
        baseUrl: `http://127.0.0.1:${port}/api/`,
        getAppSecret: () => 'synthetic-app-secret-not-production',
        timeoutMs: deadlineMs,
      }),
      provisionUser: async (riverUserId, identity) => {
        this.provisioned.push({ replica: name, riverUserId, identity });
        const gate = this.provisionPauses.get(name);
        if (!gate) return;
        this.provisionPauses.delete(name);
        await gate.pause();
      },
    });
    return { work, lease, foundation, bridge, applicationName: `${this.tenantId}:${name}:lease` };
  }

  gate(): Gate {
    const gate = new Gate();
    this.gates.push(gate);
    return gate;
  }

  track<T extends object>(promise: Promise<T>): Promise<Outcome<T>> {
    const outcome = promise.then(
      (value): Outcome<T> => ({ ok: true, value }),
      (error: Error): Outcome<T> => ({ ok: false, error }),
    );
    this.operations.push(outcome);
    return outcome;
  }

  private async respond(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await bounded(
      new Promise<string>((resolve, reject) => {
        let text = '';
        request.setEncoding('utf8');
        request.on('data', (chunk: string) => (text += chunk));
        request.once('end', () => resolve(text));
        request.once('error', reject);
      }),
      'loopback request body',
    );
    response.setHeader('Content-Type', 'application/json');
    if (request.url === '/api/mcp') {
      const rpc = JSON.parse(body) as {
        id: string;
        params: { arguments: { user_id: string; group_id: string } };
      };
      this.accessReads += 1;
      const groupId = rpc.params.arguments.group_id;
      const gate = this.accessPauses.get(groupId);
      if (gate) {
        this.accessPauses.delete(groupId);
        await gate.pause();
      }
      response.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  accessFixture(rpc.params.arguments.user_id, rpc.params.arguments.group_id),
                ),
              },
            ],
          },
        }),
      );
      return;
    }
    const token = new URLSearchParams(body).get('session_token');
    const present = this.membershipsPresent;
    if (request.url === '/api/user/group') {
      const gate = token ? this.groupPauses.get(token) : undefined;
      if (gate && token) {
        this.groupPauses.delete(token);
        await gate.pause();
      }
      response.end(
        JSON.stringify({
          status_code: 1,
          group: present ? [{ id_group: syntheticGroupId, group_name: 'Synthetic Group' }] : [],
        }),
      );
      return;
    }
    if (!['/api/user/view', '/api/user/login'].includes(request.url ?? '')) {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: 'SYNTHETIC_ROUTE_MISSING' }));
      return;
    }
    if (request.url === '/api/user/view') this.identityReads += 1;
    response.end(
      JSON.stringify({
        status_code: 1,
        id_user: syntheticUserId,
        user_email: 'synthetic-concurrency@example.org',
        user_name: 'Synthetic User',
        user_fullname: 'Synthetic User',
        user_role_codes: present ? { [syntheticGroupId]: ['ROLE_COMMUNITY_MANAGER'] } : [],
        ...(request.url === '/api/user/login'
          ? { session_token: `synthetic-token-${++this.tokenCount}` }
          : {}),
      }),
    );
  }

  async observeLock(replica: Replica, granted: boolean): Promise<number> {
    const until = Date.now() + deadlineMs;
    while (Date.now() < until) {
      const rows = await this.observer.query<{ pid: number }>(
        `SELECT a.pid FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid
        WHERE a.application_name=$1 AND l.locktype='advisory' AND l.granted=$2`,
        [replica.applicationName, granted],
      );
      if (rows.rows.length === 1) return rows.rows[0].pid;
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`LOCK_OBSERVATION_TIMEOUT:${granted}`);
  }

  async holdIdentityLease(replica: Replica): Promise<() => Promise<void>> {
    const connection = await replica.lease.connect();
    const name = JSON.stringify(['leaf-bridge-identity-sync', this.tenantId, syntheticUserId]);
    await connection.query('SELECT pg_advisory_lock(hashtextextended($1,0))', [name]);
    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      try {
        await connection.query('SELECT pg_advisory_unlock(hashtextextended($1,0))', [name]);
      } finally {
        connection.release();
      }
    };
    this.releases.push(release);
    return release;
  }

  async assertRevokedRights(context: AuthContext): Promise<void> {
    const rows = await this.observer.query<{ revoked: boolean; payload: object | null }>(
      `SELECT m.revoked_at IS NOT NULL AS revoked,s.payload FROM leaf_foundation.memberships m
      JOIN leaf_foundation.snapshots s USING(tenant_id,river_user_id,group_id)
      WHERE m.tenant_id=$1 AND m.river_user_id=$2 AND m.group_id=$3`,
      [this.tenantId, context.riverUserId, syntheticGroupId],
    );
    if (rows.rows.length !== 1 || !rows.rows[0].revoked || rows.rows[0].payload !== null)
      throw new Error('REMOVED_SOURCE_RIGHTS_NOT_REVOKED');
    await this.b.foundation.createScope(context, {
      type: 'single',
      groupIds: [syntheticGroupId],
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    });
    throw new Error('REMOVED_SOURCE_RIGHTS_WERE_ALLOWED');
  }

  async close(): Promise<void> {
    try {
      this.gates.forEach((gate) => gate.release());
      await Promise.all(this.releases.map((release) => release()));
      await bounded(Promise.all(this.operations), 'pending operations cleanup');
    } finally {
      try {
        this.server.closeAllConnections();
        await bounded(
          new Promise<void>((resolve, reject) =>
            this.server.close((error) => (error ? reject(error) : resolve())),
          ),
          'loopback server close',
        );
      } finally {
        await bounded(Promise.all(this.pools.map((pool) => pool.end())), 'all pools close');
      }
    }
  }
}

const testDatabaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = testDatabaseURL ? describe : describe.skip;

integration('synthetic identity leases across real PG replicas and loopback HTTP', () => {
  let harness: Harness;
  beforeEach(async () => {
    if (!testDatabaseURL) throw new Error('LEAF_TEST_DATABASE_URL_REQUIRED');
    harness = new Harness(testDatabaseURL);
    await harness.start();
  });
  afterEach(async () => {
    if (!harness) return;
    await harness.close();
    if (
      harness.server.listening ||
      harness.pools.some((pool) => pool.totalCount !== 0 || pool.idleCount !== 0)
    )
      throw new Error('OWNED_SERVER_OR_POOL_NOT_CLOSED');
  });

  it('login completes while an Access Right refresh holds the foundation transaction lock', async () => {
    const h = harness;
    const initial = await h.a.bridge.login(
      'synthetic-concurrency@example.org',
      'synthetic-password',
    );
    const oldContext = await h.a.bridge.context(initial.riverUserId, initial.sessionId);
    expect((await h.a.bridge.refresh(oldContext, 'login', randomUUID())).success).toBe(true);
    await expect(
      h.a.foundation.createScope(oldContext, {
        type: 'single',
        groupIds: [syntheticGroupId],
        permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
      }),
    ).resolves.toMatchObject({ groupIds: [syntheticGroupId] });
    const gate = h.gate();
    h.accessPauses.set(syntheticGroupId, gate);
    const oldRefresh = h.track(h.a.bridge.refresh(oldContext, 'manual', randomUUID()));
    await bounded(gate.entered, 'Access Right request entered');
    await h.observeLock(h.a, true);
    h.membershipsPresent = false;
    const reads = { identity: h.identityReads, access: h.accessReads };
    const newLogin = await bounded(
      h.b.bridge.login('synthetic-concurrency@example.org', 'synthetic-password'),
      'login while an Access Right refresh holds the foundation transaction lock',
    );
    expect(h.identityReads).toBe(reads.identity);
    expect(h.accessReads).toBe(reads.access);
    gate.release();
    const old = await bounded(oldRefresh, 'membership refresh completion');
    expect(old.ok).toBe(true);
    if (!old.ok) throw old.error;
    expect(old.value.success).toBe(true);
    expect(newLogin.riverUserId).toBe(initial.riverUserId);
    const newContext = await h.b.bridge.context(newLogin.riverUserId, newLogin.sessionId);
    await expect(
      h.b.foundation.createScope(newContext, {
        type: 'single',
        groupIds: [syntheticGroupId],
        permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
      }),
    ).resolves.toMatchObject({ groupIds: [syntheticGroupId] });
    await expect(
      h.a.foundation.createScope(oldContext, {
        type: 'single',
        groupIds: [syntheticGroupId],
        permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
      }),
    ).resolves.toMatchObject({ groupIds: [syntheticGroupId] });
    expect(await h.b.bridge.refresh(newContext, 'manual', randomUUID())).toMatchObject({
      success: true,
      groups: [],
    });
    await expect(h.assertRevokedRights(oldContext)).rejects.toThrow('GROUP_NOT_AUTHORIZED');
    await expect(h.assertRevokedRights(newContext)).rejects.toThrow('GROUP_NOT_AUTHORIZED');
    expect(h.sourceErrors).toEqual([]);
    expect(h.connectionErrors).toEqual([]);
  }, 30000);

  it('login does not call profile or membership endpoints and leaves group revocation to refresh', async () => {
    const h = harness;
    const initial = await h.a.bridge.login(
      'synthetic-concurrency@example.org',
      'synthetic-password',
    );
    const initialContext = await h.a.bridge.context(initial.riverUserId, initial.sessionId);
    await h.a.bridge.refresh(initialContext, 'login', randomUUID());
    h.membershipsPresent = false;
    const reads = { identity: h.identityReads, access: h.accessReads };
    const newer = await h.b.bridge.login('synthetic-concurrency@example.org', 'synthetic-password');
    const newerContext = await h.b.bridge.context(newer.riverUserId, newer.sessionId);
    expect(newer.riverUserId).toBe(initial.riverUserId);
    expect(h.identityReads).toBe(reads.identity);
    expect(h.accessReads).toBe(reads.access);
    await expect(
      h.b.foundation.createScope(newerContext, {
        type: 'single',
        groupIds: [syntheticGroupId],
        permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
      }),
    ).resolves.toMatchObject({ groupIds: [syntheticGroupId] });
    await h.b.bridge.refresh(newerContext, 'manual', randomUUID());
    await expect(h.assertRevokedRights(newerContext)).rejects.toThrow('GROUP_NOT_AUTHORIZED');
    expect(h.sourceErrors).toEqual([]);
    expect(h.connectionErrors).toEqual([]);
  }, 30000);

  it('queued refresh rechecks session after identity lease and rejects logout before source reread or bind', async () => {
    const h = harness;
    const session = await h.a.bridge.login(
      'synthetic-concurrency@example.org',
      'synthetic-password',
    );
    const context = await h.a.bridge.context(session.riverUserId, session.sessionId);
    const release = await h.holdIdentityLease(h.b);
    const bind = jest.spyOn(h.a.foundation, 'bindSession');
    const reads = { identity: h.identityReads, access: h.accessReads };
    const queued = h.track(h.a.bridge.refresh(context, 'reconnect', randomUUID()));
    await h.observeLock(h.a, false);
    await h.b.bridge.logout(context);
    await release();
    const result = await bounded(queued, 'queued refresh after logout');
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('REVOKED_REFRESH_UNEXPECTEDLY_SUCCEEDED');
    expect(result.error.message).toBe('SESSION_INVALID');
    expect(h.identityReads).toBe(reads.identity);
    expect(h.accessReads).toBe(reads.access);
    expect(bind).not.toHaveBeenCalled();
    const rows = await h.observer.query<{ revoked: boolean; protected_session: string }>(
      `SELECT b.revoked_at IS NOT NULL AND s.revoked_at IS NOT NULL AS revoked,b.protected_session
      FROM leaf_foundation.bridge_sessions b JOIN leaf_foundation.sessions s
      USING(tenant_id,river_user_id,session_hash) WHERE b.tenant_id=$1 AND b.session_hash=$2`,
      [h.tenantId, hash(session.sessionId)],
    );
    expect(rows.rows).toEqual([{ revoked: true, protected_session: '' }]);
    await expect(h.a.foundation.listGroups(context)).rejects.toThrow('SESSION_INVALID');
    expect(h.sourceErrors).toEqual([]);
    expect(h.connectionErrors).toEqual([]);
  }, 30000);

  it('delayed login after membership revocation cannot restore group access', async () => {
    const h = harness;
    const initial = await h.a.bridge.login(
      'synthetic-concurrency@example.org',
      'synthetic-password',
    );
    const initialContext = await h.a.bridge.context(initial.riverUserId, initial.sessionId);
    await h.a.bridge.refresh(initialContext, 'login', randomUUID());
    await expect(
      h.a.foundation.createScope(initialContext, {
        type: 'single',
        groupIds: [syntheticGroupId],
        permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
      }),
    ).resolves.toMatchObject({ groupIds: [syntheticGroupId] });
    const gate = h.gate();
    h.provisionPauses.set('a', gate);
    const stale = h.track(
      h.a.bridge.login('synthetic-concurrency@example.org', 'synthetic-password'),
    );
    await bounded(gate.entered, 'old membership verified before provision pause');
    expect(h.provisioned[h.provisioned.length - 1]).toMatchObject({
      replica: 'a',
      riverUserId: initial.riverUserId,
      identity: {
        leafUserId: syntheticUserId,
      },
    });
    expect(h.provisioned[h.provisioned.length - 1].identity.memberships).toBeUndefined();
    h.membershipsPresent = false;
    const newer = await bounded(
      h.b.bridge.login('synthetic-concurrency@example.org', 'synthetic-password'),
      'new login completes before the delayed provision operation releases',
    );
    expect(newer.riverUserId).toBe(initial.riverUserId);
    const newerContext = await h.b.bridge.context(newer.riverUserId, newer.sessionId);
    await h.b.bridge.refresh(newerContext, 'manual', randomUUID());
    await expect(h.assertRevokedRights(newerContext)).rejects.toThrow('GROUP_NOT_AUTHORIZED');
    const accessReadsBeforeRelease = h.accessReads;
    gate.release();
    const old = await bounded(stale, 'delayed login completion after membership revocation');
    expect(old.ok).toBe(true);
    if (!old.ok) throw old.error;
    const staleContext = await h.a.bridge.context(old.value.riverUserId, old.value.sessionId);
    await expect(h.assertRevokedRights(staleContext)).rejects.toThrow('GROUP_NOT_AUTHORIZED');
    await expect(h.assertRevokedRights(newerContext)).rejects.toThrow('GROUP_NOT_AUTHORIZED');
    await expect(h.assertRevokedRights(initialContext)).rejects.toThrow('GROUP_NOT_AUTHORIZED');
    expect(h.accessReads).toBe(accessReadsBeforeRelease);
    const active = await h.observer.query<{ source: string; session_hash: string }>(
      `SELECT 'bridge' AS source,session_hash FROM leaf_foundation.bridge_sessions
      WHERE tenant_id=$1 AND river_user_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp()
      UNION ALL
      SELECT 'foundation' AS source,session_hash FROM leaf_foundation.sessions
      WHERE tenant_id=$1 AND river_user_id=$2 AND revoked_at IS NULL AND expires_at>clock_timestamp()`,
      [h.tenantId, initial.riverUserId],
    );
    const expectedHashes = [
      hash(initial.sessionId),
      hash(newer.sessionId),
      hash(old.value.sessionId),
    ].sort();
    expect(
      active.rows
        .filter((row) => row.source === 'bridge')
        .map((row) => row.session_hash)
        .sort(),
    ).toEqual(expectedHashes);
    expect(
      active.rows
        .filter((row) => row.source === 'foundation')
        .map((row) => row.session_hash)
        .sort(),
    ).toEqual(expectedHashes);
    expect(h.connectionErrors).toEqual([]);
    expect(h.sourceErrors).toEqual([]);
  }, 30000);

  it('terminated owned lease connection fails unlock, then a separate instance acquires the identity lease', async () => {
    const h = harness;
    h.membershipsPresent = false;
    const gate = h.gate();
    h.provisionPauses.set('a', gate);
    const old = h.track(
      h.a.bridge.login('synthetic-concurrency@example.org', 'synthetic-password'),
    );
    await bounded(gate.entered, 'owned provision boundary');
    const pid = await h.observeLock(h.a, true);
    const killed = await h.observer.query<{ terminated: boolean }>(
      `SELECT pg_terminate_backend(pid) AS terminated FROM pg_stat_activity
      WHERE pid=$1 AND application_name=$2 AND datname='leaf_foundation_test'`,
      [pid, h.a.applicationName],
    );
    expect(killed.rows).toEqual([{ terminated: true }]);
    gate.release();
    const result = await bounded(old, 'failed unlock observed');
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('TERMINATED_LEASE_UNEXPECTEDLY_SUCCEEDED');
    expect(result.error.message).toMatch(/connection|terminat/i);
    const current = await bounded(
      h.b.bridge.login('synthetic-concurrency@example.org', 'synthetic-password'),
      'separate instance reacquires released lease',
    );
    await expect(h.b.bridge.context(current.riverUserId, current.sessionId)).resolves.toMatchObject(
      {
        tenantId: h.tenantId,
        leafUserId: syntheticUserId,
      },
    );
    expect(h.connectionErrors.length).toBeGreaterThan(0);
    expect(h.sourceErrors).toEqual([]);
    const locks = await h.observer.query(
      `SELECT a.pid FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid
      WHERE a.application_name=ANY($1::text[]) AND l.locktype='advisory'`,
      [[h.a.applicationName, h.b.applicationName]],
    );
    expect(locks.rows).toEqual([]);
  }, 30000);
});
