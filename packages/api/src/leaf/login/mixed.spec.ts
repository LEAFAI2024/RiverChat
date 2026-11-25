import { Pool } from 'pg';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import cookieParser from 'cookie-parser';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';
import { AccessRightClient } from '../foundation/client';
import { LeafConversationStore } from './conversations';
import { accessFixture } from '../foundation/fixtures';
import { LeafFoundation } from '../foundation/service';
import { LeafLoginClient } from './client';
import { LeafLoginBridge } from './bridge';
import { LeafDraftStore } from './drafts';
import { createLeafRouter } from './http';

const compiled: {
  AccessRightClient: typeof AccessRightClient;
  LeafFoundation: typeof LeafFoundation;
  LeafLoginClient: typeof LeafLoginClient;
  LeafLoginBridge: typeof LeafLoginBridge;
  createLeafRouter: typeof createLeafRouter;
} | null = process.env.LEAF_TEST_API_ENTRY
  ? process.getBuiltinModule('module').createRequire(__filename)(process.env.LEAF_TEST_API_ENTRY)
  : null;
const implementation = compiled ?? {
  AccessRightClient,
  LeafFoundation,
  LeafLoginClient,
  LeafLoginBridge,
  createLeafRouter,
};
for (const name of [
  'AccessRightClient',
  'LeafFoundation',
  'LeafLoginClient',
  'LeafLoginBridge',
  'createLeafRouter',
] as const)
  if (typeof implementation[name] !== 'function')
    throw new Error(`MIXED_TEST_EXPORT_MISSING:${name}`);

const testDatabaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = testDatabaseURL ? describe : describe.skip;
integration(
  'mixed-group login: actual PG, Bridge, clients and HTTP; synthetic native issuer',
  () => {
    const pool = new Pool({ connectionString: testDatabaseURL });
    const tenantId = `mixed-${randomUUID()}`;
    let userId = 1000;
    let groups: string[];
    let mode: 'mixed' | 'all-invalid' | 'service-auth' | 'partial-service-auth';
    let profileMismatch: boolean;
    let deniedPaths: Set<string>;
    let expireDuringAccess: boolean;
    let nativeId: string;
    const issued = jest.fn();
    const accessClient = new implementation.AccessRightClient({
      endpoint: 'http://127.0.0.1/api/mcp',
      getSecret: () => 'synthetic-service-secret',
      fetchImpl: async (_input, init) => {
        const rpc = JSON.parse(String(init?.body));
        const groupId = String(rpc.params.arguments.group_id);
        if (expireDuringAccess && groupId === '764')
          await pool.query(
            "UPDATE leaf_foundation.sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE tenant_id=$1 AND river_user_id=$2",
            [tenantId, nativeId],
          );
        if (mode === 'service-auth' || (mode === 'partial-service-auth' && groupId === '20'))
          return new Response('{}', { status: 401 });
        const payload = accessFixture(String(userId), groupId);
        if (mode === 'all-invalid' || groupId === '20') {
          payload.group_id = '277';
          payload.packages = [];
        } else if (groupId === '315') payload.packages = [];
        return Response.json({
          jsonrpc: '2.0',
          id: rpc.id,
          result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
        });
      },
    });
    const foundation = new implementation.LeafFoundation({ pool, accessClient });
    const bridge = new implementation.LeafLoginBridge({
      pool,
      foundation,
      tenantId,
      encryptionKey: Buffer.alloc(32, 9),
      sessionTtlMs: 86400000,
      provisionUser: async (id) => {
        nativeId = id;
      },
      loginClient: new implementation.LeafLoginClient({
        baseUrl: 'http://127.0.0.1/api/',
        getAppSecret: () => 'synthetic-app-secret',
        fetchImpl: Object.assign(
          async (input: Parameters<typeof fetch>[0]) => {
            const path = new URL(String(input)).pathname;
            const statusCode = deniedPaths.has(path) ? 0 : 1;
            if (path.endsWith('/group'))
              return Response.json({
                status_code: statusCode,
                group: groups.map((id) => ({ id_group: id, group_name: `Synthetic ${id}` })),
              });
            return Response.json({
              status_code: statusCode,
              id_user: path.endsWith('/view') && profileMismatch ? '9999' : String(userId),
              user_email: 'synthetic@example.org',
              user_name: 'Synthetic',
              user_fullname: 'Synthetic',
              session_token: 'synthetic-opaque-token',
              user_role_codes: [],
            });
          },
          { preconnect: fetch.preconnect },
        ),
      }),
    });
    const drafts = new LeafDraftStore(pool, foundation);
    const conversations = new LeafConversationStore(pool, foundation);
    const app = express();
    app.use(express.json(), cookieParser());
    app.use(
      implementation.createLeafRouter({
        bridge,
        foundation,
        drafts,
        conversations,
        ready: Promise.resolve(),
        loginReady: Promise.resolve(),
        publicOrigin: 'http://127.0.0.1',
        secureCookies: false,
        loginLimiter: (_req, _res, next) => next(),
        checkBan: (_req, _res, next) => next(),
        requireAuth: (req, res, next) => {
          if (req.get('Authorization') !== `TestNative ${nativeId}`) {
            res.sendStatus(401);
            return;
          }
          next();
        },
        getNativeUserId: () => nativeId,
        listAvailableProjects: async () =>
          groups.map((groupId) => ({ groupId, name: `Synthetic ${groupId}` })),
        issueNativeSession: async (_req, res, id) => {
          issued(id);
          res.json({ token: 'synthetic-native-token', user: { id, provider: 'leaf' } });
        },
        reportFailure: () => undefined,
      }),
    );
    const login = () =>
      request(app)
        .post('/login')
        .set('Origin', 'http://127.0.0.1')
        .send({ email: 'synthetic@example.org', password: 'synthetic-password' });
    const ownerRequest = (method: 'get' | 'post', path: string, cookie: string) =>
      request(app)
        [method](path)
        .set('Origin', 'http://127.0.0.1')
        .set('Authorization', `TestNative ${nativeId}`)
        .set('Cookie', cookie);
    const assertCompensated = async () => {
      const rows = await pool.query<{ count: string }>(
        `
      SELECT count(*)::text FROM leaf_foundation.bridge_sessions b
      WHERE tenant_id=$1 AND leaf_user_id=$2 AND revoked_at IS NULL`,
        [tenantId, String(userId)],
      );
      expect(rows.rows[0].count).toBe('0');
      expect(issued).not.toHaveBeenCalled();
    };
    beforeAll(async () => {
      await bridge.bootstrap();
      await drafts.bootstrap();
      await conversations.bootstrap();
    });
    beforeEach(() => {
      userId += 1;
      groups = ['20', '315', '764'];
      mode = 'mixed';
      profileMismatch = false;
      deniedPaths = new Set();
      expireDuringAccess = false;
      issued.mockClear();
    });
    afterAll(async () => {
      try {
        await pool.query(
          "UPDATE leaf_foundation.bridge_sessions SET revoked_at=clock_timestamp(),protected_session='' WHERE tenant_id=$1",
          [tenantId],
        );
        await pool.query(
          'UPDATE leaf_foundation.sessions SET revoked_at=clock_timestamp() WHERE tenant_id=$1',
          [tenantId],
        );
      } finally {
        await pool.end();
      }
    });
    it('admits verified identity with usable 764, retains truthful failure, denies 20/315 and contaminated All Group', async () => {
      const response = await login();
      expect(response.status).toBe(200);
      expect(issued).toHaveBeenCalledTimes(1);
      const cookie = response.headers['set-cookie'][0].split(';')[0];
      const context = await ownerRequest('get', '/context', cookie);
      expect(context.status).toBe(200);
      expect(
        context.body.groups.map((group: { groupId: string; state: string }) => [
          group.groupId,
          group.state,
        ]),
      ).toEqual([
        ['20', 'INVALID'],
        ['315', 'INVALID'],
        ['764', 'FRESH'],
      ]);
      const invalid = context.body.groups.filter(
        (group: { state: string }) => group.state === 'INVALID',
      );
      expect(invalid.every((group: { snapshot?: unknown }) => !group.snapshot)).toBe(true);
      expect(
        (await ownerRequest('post', '/room', cookie).send({ type: 'single', groupIds: ['764'] }))
          .status,
      ).toBe(200);
      for (const selection of [['20'], ['315'], ['764', '20']]) {
        const denied = await ownerRequest('post', '/room', cookie).send({
          type: selection.length === 1 ? 'single' : 'all-group',
          groupIds: selection,
        });
        expect(denied.status).toBe(400);
        expect(denied.body.error_code).toBe('ROOM_SYNC_REQUIRED');
      }
      const sync = await ownerRequest('post', '/sync', cookie).send({
        reason: 'manual',
        requestId: randomUUID(),
      });
      expect(sync.status).toBe(200);
      expect(sync.body.success).toBe(false);
      expect(sync.body.groups).toEqual(
        expect.arrayContaining([
          { groupId: '20', success: false, errorCode: 'ACCESS_IDENTITY_MISMATCH' },
          { groupId: '315', success: false, errorCode: 'ACCESS_NO_GROUP_ACCESS' },
          expect.objectContaining({ groupId: '764', success: true }),
        ]),
      );
      expect((await ownerRequest('get', '/context', cookie)).body.room.state).toBe('READY');
    });
    it.each(['all-invalid', 'service-auth', 'partial-service-auth'] as const)(
      'rejects %s initial access and compensates session',
      async (failure) => {
        mode = failure;
        const response = await login();
        expect(response.status).toBe(400);
        expect(response.body.token).toBeUndefined();
        expect(response.headers['set-cookie']).toBeUndefined();
        await assertCompensated();
      },
    );
    it('does not grant personal-only admission to a zero-membership identity', async () => {
      groups = [];
      expect((await login()).status).toBe(400);
      await assertCompensated();
    });
    it('rejects a personal profile identity mismatch before native issuance', async () => {
      profileMismatch = true;
      const response = await login();
      expect(response.status).toBe(400);
      expect(response.body.error_code).toBe('LOGIN_IDENTITY_MISMATCH');
      await assertCompensated();
    });
    it.each([
      ['/api/user/view', 'LEAF_PROFILE_REFRESH_DENIED'],
      ['/api/user/group', 'LEAF_GROUP_REFRESH_DENIED'],
    ])('keeps login usable when the first open sync is denied by %s', async (path, errorCode) => {
      const response = await login();
      expect(response.status).toBe(200);
      expect(issued).toHaveBeenCalledTimes(1);
      const cookie = response.headers['set-cookie'][0].split(';')[0];

      const beforeSync = await ownerRequest('get', '/context', cookie);
      expect(beforeSync.status).toBe(200);
      deniedPaths.add(path);

      const failedOpenSync = await ownerRequest('post', '/sync', cookie).send({
        reason: 'open',
        requestId: randomUUID(),
      });
      expect(failedOpenSync.status).toBe(400);
      expect(failedOpenSync.body.error_code).toBe(errorCode);

      const afterSync = await ownerRequest('get', '/context', cookie);
      expect(afterSync.status).toBe(200);
      expect(afterSync.body.groups).toEqual(beforeSync.body.groups);
    });
    it.each([
      ['/api/user/view', 'LEAF_PROFILE_REFRESH_DENIED'],
      ['/api/user/group', 'LEAF_GROUP_REFRESH_DENIED'],
    ])('preserves session and verified snapshots after %s denial', async (path, errorCode) => {
      const response = await login();
      expect(response.status).toBe(200);
      const cookie = response.headers['set-cookie'][0].split(';')[0];
      const initial = await ownerRequest('post', '/sync', cookie).send({
        reason: 'manual',
        requestId: randomUUID(),
      });
      expect(initial.status).toBe(200);
      const before = await ownerRequest('get', '/context', cookie);
      deniedPaths.add(path);
      const denied = await ownerRequest('post', '/sync', cookie).send({
        reason: 'manual',
        requestId: randomUUID(),
      });
      expect(denied.status).toBe(400);
      expect(denied.body.error_code).toBe(errorCode);
      const after = await ownerRequest('get', '/context', cookie);
      expect(after.status).toBe(200);
      expect(after.body.groups).toEqual(before.body.groups);
    });
    it('rejects denial by the actual LEAF login endpoint without issuing a bridge session', async () => {
      deniedPaths.add('/api/user/login');
      const response = await login();
      expect(response.status).toBe(403);
      expect(response.body.error_code).toBe('LEAF_AUTHORIZATION_FAILED');
      expect(response.headers['set-cookie']).toBeUndefined();
      await assertCompensated();
    });
    it('rejects whole-login session expiry during otherwise usable Group acquisition', async () => {
      expireDuringAccess = true;
      const response = await login();
      expect(response.status).toBe(401);
      expect(response.body.error_code).toBe('SESSION_INVALID');
      expect(response.body.token).toBeUndefined();
      await assertCompensated();
    });
  },
);
