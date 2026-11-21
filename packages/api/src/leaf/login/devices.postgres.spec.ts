import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { LeafLoginBridge } from './bridge';
import { LeafLoginClient } from './client';
import { createLeafLoginAdminRouter } from './admin';
import { createLeafRouter } from './http';
import { LeafDraftStore } from './drafts';
import { LeafConversationStore } from './conversations';
import { LeafFoundation, hash } from '../foundation/service';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';

const databaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = databaseURL ? describe : describe.skip;

integration('device sessions and identity-owned LEAF token in isolated PostgreSQL', () => {
  const pool = new Pool({ connectionString: databaseURL, max: 20 });
  const leasePool = new Pool({
    connectionString: databaseURL,
    max: 4,
    application_name: 'leaf-device-lease-test',
  });
  const tenantId = `devices-${randomUUID()}`;
  const email = 'devices@example.invalid';
  const encryptionKey = randomBytes(32);
  let latestToken = '';
  let upstreamLogins = 0;
  let failProvisioning = false;
  let supersedeLogin = false;
  const verifiedTokens: string[] = [];
  const profile = {
    id_user: '991',
    user_email: email,
    user_name: 'Device test',
    user_fullname: 'Device test',
  };
  const fetchImpl = (async (url, request) => {
    const fields = new URLSearchParams(String(request?.body));
    if (String(url).endsWith('/user/login')) {
      upstreamLogins += 1;
      latestToken = `isolated-token-${upstreamLogins}`;
      const issuedToken = latestToken;
      if (supersedeLogin) {
        supersedeLogin = false;
        await pool.query(`SELECT pg_terminate_backend(a.pid)
          FROM pg_stat_activity a WHERE a.application_name='leaf-device-lease-test'
          AND EXISTS(SELECT 1 FROM pg_locks l WHERE l.pid=a.pid AND l.locktype='advisory' AND l.granted)`);
        await bridge.login(email, 'password');
      }
      return new Response(
        JSON.stringify({ status_code: 1, ...profile, session_token: issuedToken }),
      );
    }
    verifiedTokens.push(fields.get('session_token')!);
    if (fields.get('session_token') !== latestToken) return new Response('{"status_code":0}');
    return new Response(
      JSON.stringify(
        String(url).endsWith('/user/view')
          ? { status_code: 1, ...profile, user_role_codes: [] }
          : { status_code: 1, group: [] },
      ),
    );
  }) as typeof fetch;
  const foundation = new LeafFoundation({
    pool,
    accessClient: {
      getUserAccess: async () => {
        throw new Error('No external Access API permitted');
      },
    },
  });
  const bridge = new LeafLoginBridge({
    pool,
    leasePool,
    foundation,
    tenantId,
    encryptionKey,
    sessionTtlMs: 3600000,
    loginClient: new LeafLoginClient({
      baseUrl: 'https://example.invalid/api/',
      getAppSecret: () => 'isolated',
      fetchImpl,
    }),
    provisionUser: async () => {
      if (failProvisioning) throw new Error('provisioning failed');
    },
  });
  beforeAll(async () => {
    await bridge.bootstrap();
  });
  afterAll(async () => {
    await Promise.all([pool.end(), leasePool.end()]);
  });
  beforeEach(async () => {
    failProvisioning = false;
    verifiedTokens.length = 0;
    await pool.query(
      'UPDATE leaf_foundation.bridge_sessions SET revoked_at=clock_timestamp() WHERE tenant_id=$1',
      [tenantId],
    );
    await pool.query(
      'UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp() WHERE tenant_id=$1',
      [tenantId],
    );
    await bridge.setLoginPolicy(3, 'admin');
  });

  it('allows three devices and rejects a fourth before the upstream token rotates', async () => {
    const devices = await Promise.all([
      bridge.login(email, 'password'),
      bridge.login(email, 'password'),
      bridge.login(email, 'password'),
    ]);
    const calls = upstreamLogins;
    await expect(bridge.login(email, 'password')).rejects.toMatchObject({
      code: 'DEVICE_LIMIT_REACHED',
    });
    expect(upstreamLogins).toBe(calls);
    for (const device of devices)
      await bridge.refresh(device.verifiedContext, 'manual', randomUUID());
    expect(verifiedTokens.every((token) => token === latestToken)).toBe(true);
  });

  it('serializes simultaneous admissions and preserves the three-device cap', async () => {
    const before = upstreamLogins;
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => bridge.login(email, 'password')),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3);
    expect(upstreamLogins - before).toBe(3);
  });

  it('refuses a stale login after its lock connection is lost and a new login completes', async () => {
    const first = await bridge.login(email, 'password');
    supersedeLogin = true;
    await expect(bridge.login(email, 'password')).rejects.toThrow();
    await bridge.refresh(first.verifiedContext, 'manual', randomUUID());
    expect(verifiedTokens.every((token) => token === latestToken)).toBe(true);
    expect(await bridge.listLoginSessions(first.riverUserId)).toHaveLength(2);
  });

  it('renews the exact current device and keeps other device sessions usable', async () => {
    const first = await bridge.login(email, 'password');
    await bridge.login(email, 'password');
    await bridge.login(email, 'password');
    const renewed = await bridge.login(email, 'password', first.sessionId);
    expect(renewed.sessionId).toBe(first.sessionId);
    expect(await bridge.listLoginSessions(first.riverUserId)).toHaveLength(3);
    await bridge.refresh(first.verifiedContext, 'manual', randomUUID());
  });

  it('publishes a rotated token even when provisioning the new device fails', async () => {
    const first = await bridge.login(email, 'password');
    failProvisioning = true;
    await expect(bridge.login(email, 'password')).rejects.toThrow('provisioning failed');
    failProvisioning = false;
    await bridge.refresh(first.verifiedContext, 'manual', randomUUID());
    expect(verifiedTokens.every((token) => token === latestToken)).toBe(true);
    expect(await bridge.listLoginSessions(first.riverUserId)).toHaveLength(1);
  });

  it('revokes one device without losing the shared token or other devices', async () => {
    const first = await bridge.login(email, 'password');
    const second = await bridge.login(email, 'password');
    await bridge.revokeLoginSession(second.riverUserId, hash(second.sessionId), 'admin');
    await expect(bridge.context(second.riverUserId, second.sessionId)).rejects.toMatchObject({
      code: 'SESSION_INVALID',
    });
    await bridge.refresh(first.verifiedContext, 'manual', randomUUID());
    expect(await bridge.listLoginSessions(first.riverUserId)).toHaveLength(1);
  });

  it('persists limits and grandfathers existing sessions after a lower limit', async () => {
    const first = await bridge.login(email, 'password');
    await bridge.login(email, 'password');
    await bridge.setLoginPolicy(1, 'admin');
    expect(await bridge.getLoginPolicy()).toEqual({ maxDevices: 1 });
    await expect(bridge.login(email, 'password')).rejects.toMatchObject({
      code: 'DEVICE_LIMIT_REACHED',
    });
    await bridge.refresh(first.verifiedContext, 'manual', randomUUID());
    expect(await bridge.listLoginSessions(first.riverUserId)).toHaveLength(2);
    await expect(bridge.setLoginPolicy(0, 'admin')).rejects.toMatchObject({
      code: 'INVALID_DEVICE_LIMIT',
    });
  });

  it('migrates existing per-device tokens using observed creation dates and preserves exact sessions', async () => {
    const first = await bridge.login(email, 'password');
    const second = await bridge.login(email, 'password');
    await pool.query('DELETE FROM leaf_foundation.upstream_credentials WHERE tenant_id=$1', [
      tenantId,
    ]);
    await pool.query(
      'UPDATE leaf_foundation.bridge_sessions SET created_at=NULL WHERE tenant_id=$1',
      [tenantId],
    );
    await bridge.bootstrap();
    await bridge.refresh(first.verifiedContext, 'manual', randomUUID());
    expect(verifiedTokens.every((token) => token === latestToken)).toBe(true);
    expect(await bridge.resolveSessionReference(second.riverUserId, hash(second.sessionId))).toBe(
      second.sessionId,
    );
  });

  it('protects administrative policy and device actions with trusted tenant and permission checks', async () => {
    const app = express();
    app.use(express.json());
    app.use(
      '/api/admin',
      createLeafLoginAdminRouter({
        bridge,
        tenantId,
        ready: async () => {},
        resolveTrustedContext: async (req) =>
          req.headers.authorization
            ? {
                tenantId: req.headers['x-other-tenant'] ? 'other-tenant' : tenantId,
                actorUserId: 'admin',
              }
            : null,
        authorize: async (req, _context, permission) =>
          permission === 'read' || req.headers.authorization === 'manage',
      }),
    );
    await request(app).get('/api/admin/leaf-login-policy').expect(401);
    await request(app)
      .get('/api/admin/leaf-login-policy')
      .set('Authorization', 'read')
      .set('X-Other-Tenant', '1')
      .expect(401);
    await request(app)
      .put('/api/admin/leaf-login-policy')
      .set('Authorization', 'read')
      .send({ maxDevices: 2 })
      .expect(403);
    await request(app)
      .put('/api/admin/leaf-login-policy')
      .set('Authorization', 'manage')
      .send({ maxDevices: 2 })
      .expect(200, { maxDevices: 2 });
    await request(app)
      .put('/api/admin/leaf-login-policy')
      .set('Authorization', 'manage')
      .send({ maxDevices: 0 })
      .expect(400);
    await request(app)
      .get('/api/admin/leaf-login-policy')
      .set('Authorization', 'read')
      .expect(200, { maxDevices: 2 });
    const device = await bridge.login(email, 'password');
    const result = await request(app)
      .get('/api/admin/leaf-login-sessions')
      .query({ riverUserId: device.riverUserId })
      .set('Authorization', 'read')
      .expect(200);
    expect(result.body.sessions[0].id).toBe(hash(device.sessionId));
    expect(JSON.stringify(result.body)).not.toContain(latestToken);
    expect(JSON.stringify(result.body)).not.toContain(device.sessionId);
    await request(app)
      .delete(`/api/admin/leaf-login-sessions/${hash(device.sessionId)}`)
      .set('Authorization', 'read')
      .send({ riverUserId: device.riverUserId })
      .expect(403);
    await request(app)
      .delete(`/api/admin/leaf-login-sessions/${hash(device.sessionId)}`)
      .set('Authorization', 'manage')
      .send({ riverUserId: device.riverUserId })
      .expect(200, { success: true });
    await expect(bridge.context(device.riverUserId, device.sessionId)).rejects.toMatchObject({
      code: 'SESSION_INVALID',
    });
  });

  it('admits three independent browser cookie jars through login and sync HTTP routes', async () => {
    const app = express();
    app.use(express.json(), cookieParser());
    app.use(
      '/auth',
      createLeafRouter({
        bridge,
        foundation,
        drafts: new LeafDraftStore(pool, foundation),
        conversations: new LeafConversationStore(pool, foundation),
        publicOrigin: 'http://127.0.0.1',
        secureCookies: false,
        ready: Promise.resolve(),
        loginReady: Promise.resolve(),
        loginLimiter: (_req, _res, next) => next(),
        checkBan: (_req, _res, next) => next(),
        requireAuth: (req, res, next) => {
          if (!req.cookies.native) {
            res.sendStatus(401);
            return;
          }
          next();
        },
        getNativeUserId: (req) => req.cookies.native,
        issueNativeSession: async (_req, res, id) => {
          res.cookie('native', id);
          res.json({ user: { id } });
        },
        reportFailure: () => {},
      }),
    );
    const browsers = Array.from({ length: 4 }, () => request.agent(app));
    const origin = 'http://127.0.0.1';
    const credentials = { email, password: 'password' };
    for (const browser of browsers.slice(0, 3))
      await browser.post('/auth/login').set('Origin', origin).send(credentials).expect(200);
    const calls = upstreamLogins;
    await browsers[3]
      .post('/auth/login')
      .set('Origin', origin)
      .send(credentials)
      .expect(409)
      .expect((res) => expect(res.body.error_code).toBe('DEVICE_LIMIT_REACHED'));
    expect(upstreamLogins).toBe(calls);
    await browsers[0].post('/auth/login').set('Origin', origin).send(credentials).expect(200);
    for (const browser of browsers.slice(0, 3))
      await browser
        .post('/auth/sync')
        .set('Origin', origin)
        .send({ reason: 'manual', requestId: randomUUID() })
        .expect(200);
    expect(verifiedTokens.every((token) => token === latestToken)).toBe(true);
  });
});
