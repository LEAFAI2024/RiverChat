import { Pool } from 'pg';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';
import { HttpLeafLoginAuthorityClient } from './authority-client';
import { LeafFoundation, hash } from '../foundation/service';
import { createLeafAuthorityApp } from './authority-http';
import { LeafLoginAuthority } from './authority';
import { LeafLoginBridge } from './bridge';
import { LeafLoginClient } from './client';

const databaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = databaseURL ? describe : describe.skip;
integration('authority consumer bridge, real PostgreSQL and two deployment keys', () => {
  const pool = new Pool({ connectionString: databaseURL, max: 20 });
  const leasePool = new Pool({ connectionString: databaseURL, max: 4 });
  const email = 'consumer@example.invalid';
  const profile = {
    id_user: '771223',
    user_email: email,
    user_name: 'Consumer',
    user_fullname: 'Consumer Test',
  };
  const localTenant = `consumer-local-${randomUUID()}`;
  const awsTenant = `consumer-aws-${randomUUID()}`;
  let token = '';
  let upstreamLogins = 0;
  let upstreamReads = 0;
  let transportDown = false;
  let migrationTimeout = false;
  let loginResponseLost = false;
  let failProvision = false;
  let service: Server;
  let localClient: HttpLeafLoginAuthorityClient;
  let awsClient: HttpLeafLoginAuthorityClient;
  let local: LeafLoginBridge;
  let aws: LeafLoginBridge;
  let authority: LeafLoginAuthority;
  const fixtureClient = new LeafLoginClient({
    baseUrl: 'https://example.invalid/api/',
    getAppSecret: () => 'fixture',
    fetchImpl: (async (url, init) => {
      if (String(url).endsWith('/user/login')) {
        token = `real-upstream-token-${++upstreamLogins}`;
        return Response.json({ status_code: 1, ...profile, session_token: token });
      }
      upstreamReads++;
      if (new URLSearchParams(String(init?.body)).get('session_token') !== token)
        return Response.json({ status_code: 0 });
      return Response.json(
        String(url).endsWith('/user/view')
          ? { status_code: 1, ...profile, user_role_codes: [] }
          : { status_code: 1, group: [] },
      );
    }) as typeof fetch,
  });
  const foundation = () =>
    new LeafFoundation({
      pool,
      accessClient: {
        getUserAccess: async () => {
          throw new Error('No real Access API');
        },
      },
    });
  const bridge = (
    tenantId: string,
    authorityClient?: HttpLeafLoginAuthorityClient,
    direct = false,
  ) =>
    new LeafLoginBridge({
      pool,
      leasePool,
      tenantId,
      foundation: foundation(),
      encryptionKey: Buffer.alloc(32, 4),
      sessionTtlMs: 3600000,
      ...(direct ? { loginClient: fixtureClient } : { authority: authorityClient }),
      provisionUser: async () => {
        if (failProvision) throw new Error('synthetic native failure');
      },
    });
  beforeAll(async () => {
    authority = new LeafLoginAuthority({
      pool,
      encryptionKey: randomBytes(32),
      sessionTtlMs: 3600000,
      loginClient: fixtureClient,
    });
    await authority.bootstrap();
    const app = createLeafAuthorityApp({
      authority,
      ready: Promise.resolve(),
      deployments: [
        { id: 'consumer-local', key: 'l'.repeat(40), administrative: true },
        { id: 'consumer-aws', key: 'a'.repeat(40), administrative: true },
      ],
    });
    service = await new Promise<Server>((resolve) => {
      const server = app.listen(0, '127.0.0.1', () => resolve(server));
    });
    const address = service.address();
    if (!address || typeof address === 'string') throw new Error('Missing service fixture');
    const baseUrl = `http://127.0.0.1:${address.port}/`;
    const fetchImpl = (async (input, init) => {
      if (transportDown) throw new Error('synthetic transport loss');
      const response = await fetch(input, init);
      if (loginResponseLost && String(input).endsWith('/authenticate')) {
        loginResponseLost = false;
        throw new Error('lost authority response');
      }
      if (migrationTimeout && String(input).endsWith('/migrate')) {
        migrationTimeout = false;
        throw new Error('lost response after commit');
      }
      return response;
    }) as typeof fetch;
    localClient = new HttpLeafLoginAuthorityClient({
      baseUrl,
      serviceKey: 'l'.repeat(40),
      fetchImpl,
    });
    awsClient = new HttpLeafLoginAuthorityClient({
      baseUrl,
      serviceKey: 'a'.repeat(40),
      fetchImpl,
    });
    local = bridge(localTenant, localClient);
    aws = bridge(awsTenant, awsClient);
    await local.bootstrap();
    await aws.bootstrap();
  });
  beforeEach(async () => {
    transportDown = false;
    migrationTimeout = false;
    failProvision = false;
    await pool.query(
      "DELETE FROM leaf_login_authority.requests WHERE deployment_id IN ('consumer-local','consumer-aws')",
    );
    await pool.query("DELETE FROM leaf_login_authority.sessions WHERE leaf_user_id='771223'");
    await pool.query("DELETE FROM leaf_login_authority.accounts WHERE leaf_user_id='771223'");
    for (const tenant of [localTenant, awsTenant]) {
      await pool.query(
        'UPDATE leaf_foundation.bridge_sessions SET revoked_at=clock_timestamp() WHERE tenant_id=$1',
        [tenant],
      );
      await pool.query(
        'UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp() WHERE tenant_id=$1',
        [tenant],
      );
    }
    await local.setLoginPolicy(3, 'test-admin');
  });
  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      service.close((error) => (error ? reject(error) : resolve())),
    );
    await Promise.all([pool.end(), leasePool.end()]);
  });
  it('combines three slots across deployments, keeps exact cookie renewal, and checks context without LEAF', async () => {
    const first = await local.login(email, 'password');
    const second = await aws.login(email, 'password');
    await local.login(email, 'password');
    const calls = upstreamLogins;
    await expect(aws.login(email, 'password')).rejects.toMatchObject({
      code: 'DEVICE_LIMIT_REACHED',
    });
    expect(upstreamLogins).toBe(calls);
    const reads = upstreamReads;
    await local.context(first.riverUserId, first.sessionId);
    expect(upstreamReads).toBe(reads);
    expect((await local.login(email, 'password', first.sessionId)).sessionId).toBe(first.sessionId);
    await aws.context(second.riverUserId, second.sessionId);
    expect(await local.listLoginSessions(first.riverUserId)).toHaveLength(3);
    expect(await aws.getLoginPolicy()).toEqual({ maxDevices: 3 });
  });
  it('central revoke rejects the selected remote device, preserving stored data and other devices', async () => {
    const first = await local.login(email, 'password');
    const second = await aws.login(email, 'password');
    const sessions = await local.listLoginSessions(first.riverUserId);
    const remote = sessions.find((s) => s.deploymentId === 'consumer-aws')!;
    await local.revokeLoginSession(first.riverUserId, remote.id, 'admin');
    await expect(aws.context(second.riverUserId, second.sessionId)).rejects.toMatchObject({
      code: 'AUTH_REAUTH_REQUIRED',
    });
    await local.context(first.riverUserId, first.sessionId);
    expect(
      (
        await pool.query(
          'SELECT revoked_at FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND session_hash=$2',
          [awsTenant, hash(second.sessionId)],
        )
      ).rows[0].revoked_at,
    ).toBeNull();
  });
  it('authority outage fails closed without revoking local sessions, and never stores real tokens for new logins', async () => {
    const first = await local.login(email, 'password');
    const row = (
      await pool.query(
        'SELECT protected_session FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND session_hash=$2',
        [localTenant, hash(first.sessionId)],
      )
    ).rows[0];
    const credential = (local as unknown as { unprotect: (s: string) => object }).unprotect(
      row.protected_session,
    );
    expect(credential).toHaveProperty('authorityProof');
    expect(credential).not.toHaveProperty('leafToken');
    transportDown = true;
    await expect(local.context(first.riverUserId, first.sessionId)).rejects.toMatchObject({
      code: 'AUTHORITY_UNAVAILABLE',
    });
    transportDown = false;
    await local.context(first.riverUserId, first.sessionId);
  });
  it('explicit migration preserves identities/cookies, retries a lost response idempotently, and grandfathers old sessions', async () => {
    const legacy = bridge(localTenant, undefined, true);
    await legacy.bootstrap();
    const old = [];
    await legacy.setLoginPolicy(5, 'admin');
    for (let i = 0; i < 4; i++) old.push(await legacy.login(email, 'password'));
    const reads = upstreamReads;
    await expect(local.context(old[0].riverUserId, old[0].sessionId)).rejects.toMatchObject({
      code: 'AUTH_REAUTH_REQUIRED',
    });
    expect(upstreamReads).toBe(reads);
    migrationTimeout = true;
    const first = await local.migrateAuthoritySessions();
    expect(first.migrated).toBe(3);
    expect(first.failures).toHaveLength(1);
    const retry = await local.migrateAuthoritySessions();
    expect(retry.migrated).toBe(1);
    expect(retry.failures).toHaveLength(0);
    expect(await local.listLoginSessions(old[0].riverUserId)).toHaveLength(4);
    expect((await local.migrateAuthoritySessions()).attempted).toBe(0);
    for (const session of old) await local.context(session.riverUserId, session.sessionId);
    await expect(aws.login(email, 'password')).rejects.toMatchObject({
      code: 'DEVICE_LIMIT_REACHED',
    });
  });
  it('stages legacy proofs without changing old-reader envelopes and clears the import on renewal', async () => {
    const legacy = bridge(localTenant, undefined, true);
    await legacy.bootstrap();
    const old = await legacy.login(email, 'password');
    const before = (
      await pool.query(
        'SELECT protected_session FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND session_hash=$2',
        [localTenant, hash(old.sessionId)],
      )
    ).rows[0].protected_session;
    expect((await local.migrateAuthoritySessions()).migrated).toBe(1);
    const staged = (
      await pool.query(
        'SELECT protected_session,authority_protected_session FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND session_hash=$2',
        [localTenant, hash(old.sessionId)],
      )
    ).rows[0];
    expect(staged.protected_session).toBe(before);
    expect(staged.authority_protected_session).not.toBeNull();
    const decoded = (
      legacy as unknown as {
        unprotect: (value: string) => { sessionId: string; leafToken?: string };
      }
    ).unprotect(staged.protected_session);
    expect(decoded).toEqual({ sessionId: old.sessionId, leafToken: token });
    expect(await legacy.resolveSessionReference(old.riverUserId, hash(old.sessionId))).toBe(
      old.sessionId,
    );
    await legacy.refresh(old.verifiedContext, 'manual', randomUUID());
    await local.context(old.riverUserId, old.sessionId);
    expect(await local.resolveSessionReference(old.riverUserId, hash(old.sessionId))).toBe(
      old.sessionId,
    );
    await local.refresh(old.verifiedContext, 'manual', randomUUID());
    const writer = await pool.connect();
    try {
      await writer.query('BEGIN');
      await local.authorizeWrite(old.verifiedContext, writer);
      await writer.query('COMMIT');
    } finally {
      writer.release();
    }
    expect((await local.migrateAuthoritySessions()).attempted).toBe(0);
    const renewed = await local.login(email, 'password', old.sessionId);
    expect(renewed.sessionId).toBe(old.sessionId);
    const after = (
      await pool.query(
        'SELECT protected_session,authority_protected_session FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND session_hash=$2',
        [localTenant, hash(old.sessionId)],
      )
    ).rows[0];
    expect(after.authority_protected_session).toBeNull();
    const newEnvelope = (local as unknown as { unprotect: (value: string) => object }).unprotect(
      after.protected_session,
    );
    expect(newEnvelope).toHaveProperty('authorityProof');
    expect(newEnvelope).not.toHaveProperty('leafToken');
    await local.logout(renewed.verifiedContext);
    expect(await local.listLoginSessions(old.riverUserId)).toHaveLength(0);
  });
  it('rejects a corrupt staged proof without falling back to the retained LEAF token', async () => {
    const legacy = bridge(localTenant, undefined, true);
    await legacy.bootstrap();
    const old = await legacy.login(email, 'password');
    await local.migrateAuthoritySessions();
    await pool.query(
      'UPDATE leaf_foundation.bridge_sessions SET authority_protected_session=$3 WHERE tenant_id=$1 AND session_hash=$2',
      [localTenant, hash(old.sessionId), 'corrupt-envelope'],
    );
    await expect(local.context(old.riverUserId, old.sessionId)).rejects.toMatchObject({
      code: 'BRIDGE_SESSION_INTEGRITY_FAILED',
    });
    expect((await local.migrateAuthoritySessions()).failures[0].code).toBe(
      'BRIDGE_SESSION_INTEGRITY_FAILED',
    );
    expect(await legacy.resolveSessionReference(old.riverUserId, hash(old.sessionId))).toBe(
      old.sessionId,
    );
  });
  it('retries one browser attempt after authority and app response loss without consuming new slots', async () => {
    const requestId = randomUUID();
    loginResponseLost = true;
    await expect(local.login(email, 'password', undefined, requestId)).rejects.toMatchObject({
      code: 'AUTHORITY_UNAVAILABLE',
    });
    const first = await local.login(email, 'password', undefined, requestId);
    const again = await local.login(email, 'password', undefined, requestId);
    const cookieRetry = await local.login(email, 'password', first.sessionId, requestId);
    expect(again.sessionId).toBe(first.sessionId);
    expect(cookieRetry.sessionId).toBe(first.sessionId);
    expect(await local.listLoginSessions(first.riverUserId)).toHaveLength(1);
    await expect(
      local.login(email, 'changed-password', undefined, requestId),
    ).rejects.toMatchObject({ code: 'INVALID_LOGIN_ATTEMPT' });
  });
  it('resumes native provisioning on the same admitted attempt without rotating upstream again', async () => {
    const requestId = randomUUID();
    failProvision = true;
    await expect(local.login(email, 'password', undefined, requestId)).rejects.toThrow(
      'synthetic native failure',
    );
    const calls = upstreamLogins;
    failProvision = false;
    const result = await local.login(email, 'password', undefined, requestId);
    expect(upstreamLogins).toBe(calls);
    expect(await local.listLoginSessions(result.riverUserId)).toHaveLength(1);
  });
  it('paginates past already migrated sessions without skipping remaining legacy sessions', async () => {
    const legacy = bridge(localTenant, undefined, true);
    await legacy.bootstrap();
    await legacy.setLoginPolicy(5, 'admin');
    const old = [];
    for (let i = 0; i < 4; i++) old.push(await legacy.login(email, 'password'));
    const first = await local.migrateAuthoritySessions(2);
    expect(first.migrated).toBe(2);
    expect(first.nextCursor).not.toBeNull();
    const scannedAgain = await local.migrateAuthoritySessions(2);
    expect(scannedAgain.migrated).toBe(0);
    const second = await local.migrateAuthoritySessions(2, first.nextCursor!);
    expect(second.migrated).toBe(2);
    const done = await local.migrateAuthoritySessions(2, second.nextCursor!);
    expect(done.scanned).toBe(0);
    expect(done.nextCursor).toBeNull();
    expect(await local.listLoginSessions(old[0].riverUserId)).toHaveLength(4);
  });
  it('invalid legacy token stays unchanged with explicit failure and no invented proof', async () => {
    const legacy = bridge(localTenant, undefined, true);
    await legacy.bootstrap();
    const old = await legacy.login(email, 'password');
    token = 'rotated-outside';
    const before = await pool.query(
      'SELECT protected_session FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND session_hash=$2',
      [localTenant, hash(old.sessionId)],
    );
    const result = await local.migrateAuthoritySessions();
    expect(result.migrated).toBe(0);
    expect(result.failures).toHaveLength(1);
    const after = await pool.query(
      'SELECT protected_session,revoked_at FROM leaf_foundation.bridge_sessions WHERE tenant_id=$1 AND session_hash=$2',
      [localTenant, hash(old.sessionId)],
    );
    expect(after.rows[0].protected_session).toBe(before.rows[0].protected_session);
    expect(after.rows[0].revoked_at).toBeNull();
  });

  it('skips an unmigrated active session in daily refresh and leaves it for reauthentication', async () => {
    const tenantId = `consumer-daily-${randomUUID()}`;
    const legacy = bridge(tenantId, undefined, true);
    await legacy.bootstrap();
    const old = await legacy.login(email, 'password');
    const consumer = bridge(tenantId, localClient);
    await consumer.bootstrap();
    await pool.query(
      `UPDATE leaf_foundation.bridge_sessions SET last_attempt_at=clock_timestamp()-interval '25 hours'
       WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
      [tenantId, old.riverUserId, hash(old.sessionId)],
    );

    await expect(consumer.daily()).resolves.toEqual({ attempted: 0, failures: [] });
    await expect(consumer.daily()).resolves.toEqual({ attempted: 0, failures: [] });
    await expect(consumer.context(old.riverUserId, old.sessionId)).rejects.toMatchObject({
      code: 'AUTH_REAUTH_REQUIRED',
    });
  });

  it('still runs daily refresh for a new authority login with no migration column', async () => {
    const tenantId = `consumer-daily-authority-${randomUUID()}`;
    const client = bridge(tenantId, localClient);
    await client.bootstrap();
    const login = await client.login(email, 'password');
    await pool.query(
      `UPDATE leaf_foundation.bridge_sessions SET last_attempt_at=clock_timestamp()-interval '25 hours'
       WHERE tenant_id=$1 AND river_user_id=$2 AND session_hash=$3`,
      [tenantId, login.riverUserId, hash(login.sessionId)],
    );

    const result = await client.daily();
    expect(result.attempted).toBe(1);
    expect(result.failures).not.toContain('AUTH_REAUTH_REQUIRED');
  });
});
