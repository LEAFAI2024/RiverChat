import { Pool } from 'pg';
import express from 'express';
import cookieParser from 'cookie-parser';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { getIsolatedPostgresTestDatabaseURL } from './postgres-test-guard';
import { createLeafRouter, LEAF_SESSION_COOKIE } from './http';
import { LeafConversationStore } from './conversations';
import { LeafFoundation } from '../foundation/service';
import { accessFixture } from '../foundation/fixtures';
import { LeafLoginClient } from './client';
import { LeafLoginBridge } from './bridge';
import { LeafDraftStore } from './drafts';

const testDatabaseURL = getIsolatedPostgresTestDatabaseURL(process.env.LEAF_TEST_DATABASE_URL);
const integration = testDatabaseURL ? describe : describe.skip;
integration(
  'LEAF HTTP adapter with real PostgreSQL; native authentication is an explicit test boundary',
  () => {
    const pool = new Pool({ connectionString: testDatabaseURL });
    const tenantId = `http-test-${randomUUID()}`;
    const upstream = createServer((req, res) => {
      req.resume();
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/user/group') {
        res.end(
          JSON.stringify({
            status_code: 1,
            group: [
              { id_group: '1', group_name: 'One' },
              { id_group: '2', group_name: 'Two' },
            ],
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          status_code: 1,
          id_user: '41',
          user_email: 'http@example.org',
          user_name: '',
          user_fullname: '',
          session_token: 'test-opaque-session',
          user_role_codes: { '1': ['ROLE_COMMUNITY_MANAGER'], '2': ['ROLE_COMMUNITY_MANAGER'] },
        }),
      );
    });
    let server: Server;
    let base: string;
    let cookie: string;
    let nativeId: string;
    let remoteCalls = 0;
    let nativeFailure = false;
    let reportNativeFailure: (() => void) | undefined;
    const origin = 'http://127.0.0.1';
    const foundation = new LeafFoundation({
      pool,
      accessClient: {
        getUserAccess: async (userId, groupId) => {
          remoteCalls += 1;
          return accessFixture(userId, groupId);
        },
      },
    });

    async function call(path: string, body?: object, authenticated = true, requestOrigin = origin) {
      return fetch(`${base}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          Origin: requestOrigin,
          Cookie: cookie,
          ...(authenticated ? { Authorization: `TestNative ${nativeId}` } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    }
    beforeAll(async () => {
      await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
      const address = upstream.address() as AddressInfo;
      const bridge = new LeafLoginBridge({
        pool,
        foundation,
        tenantId,
        encryptionKey: Buffer.alloc(32, 9),
        sessionTtlMs: 7 * 86400000,
        provisionUser: async (id) => {
          nativeId = id;
        },
        loginClient: new LeafLoginClient({
          baseUrl: `http://127.0.0.1:${address.port}/api/`,
          getAppSecret: () => 'test-app-secret',
        }),
      });
      const drafts = new LeafDraftStore(pool, foundation);
      const conversations = new LeafConversationStore(pool, foundation);
      const ready = bridge.bootstrap().then(async () => {
        await drafts.bootstrap();
        await conversations.bootstrap();
      });
      const app = express();
      app.use(express.json(), cookieParser());
      app.use(
        createLeafRouter({
          bridge,
          foundation,
          drafts,
          conversations,
          ready,
          loginReady: ready,
          publicOrigin: origin,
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
          listAvailableProjects: async () => [
            { groupId: '1', name: 'One' },
            { groupId: '2', name: 'Two' },
          ],
          issueNativeSession: async (_req, res, id) => {
            if (nativeFailure) {
              res.status(500).json({ error: 'NATIVE_TEST_FAILURE' });
              return;
            }
            res.json({ token: 'explicit-native-test-boundary', user: { id, provider: 'leaf' } });
          },
          reportFailure: (code) => {
            if (code === 'NATIVE_LOGIN_FAILED') reportNativeFailure?.();
          },
        }),
      );
      server = app.listen(0, '127.0.0.1');
      await new Promise<void>((resolve) => server.once('listening', resolve));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const response = await call(
        '/login',
        { email: 'http@example.org', password: 'password' },
        false,
      );
      if (response.status !== 200) throw new Error('HTTP_TEST_LOGIN_FAILED');
      cookie = response.headers.get('set-cookie')!.split(';')[0];
      const owner = await bridge.context(nativeId, cookie.slice(LEAF_SESSION_COOKIE.length + 1));
      const refreshed = await bridge.refresh(owner, 'open', randomUUID());
      if (!refreshed.success) throw new Error('HTTP_TEST_ACCESS_REFRESH_FAILED');
    });
    afterAll(async () => {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await new Promise<void>((resolve, reject) =>
        upstream.close((error) => (error ? reject(error) : resolve())),
      );
      await pool.end();
    });

    it('requires both native authentication and the owner-bound bridge cookie', async () => {
      expect((await call('/context', undefined, false)).status).toBe(401);
      const response = await fetch(`${base}/context`, {
        headers: { Authorization: `TestNative ${nativeId}` },
      });
      expect(response.status).toBe(401);
    });
    it('returns private no-store context without exposing opaque LEAF tokens', async () => {
      const before = remoteCalls;
      const read = jest.spyOn(foundation, 'readWorkspaceContext');
      const groups = jest.spyOn(foundation, 'listGroups');
      const room = jest.spyOn(foundation, 'getSavedRoom');
      const response = await call('/context');
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const serialized = await response.text();
      expect(serialized).not.toContain('test-opaque-session');
      expect(serialized).not.toContain('test-app-secret');
      expect(Date.parse(JSON.parse(serialized).sessionExpiresAt)).toBeGreaterThan(Date.now());
      expect(read).toHaveBeenCalledTimes(1);
      expect(groups).not.toHaveBeenCalled();
      expect(room).not.toHaveBeenCalled();
      expect(remoteCalls).toBe(before);
      read.mockRestore();
      groups.mockRestore();
      room.mockRestore();
    });
    it('selects both groups without additional remote Access Right calls', async () => {
      const before = remoteCalls;
      const response = await call('/room', { type: 'all-group', groupIds: ['1', '2'] });
      expect(response.status).toBe(200);
      expect((await response.json()).groupIds).toEqual(['1', '2']);
      expect(remoteCalls).toBe(before);
    });
    it('rejects cross-origin mutations and extra identity fields', async () => {
      expect(
        (await call('/room', { type: 'single', groupIds: ['1'] }, true, 'https://attacker.example'))
          .status,
      ).toBe(403);
      expect(
        (await call('/room', { type: 'single', groupIds: ['1'], userId: 'other' })).status,
      ).toBe(400);
      const unavailableProject = await call('/room', { type: 'single', groupIds: ['outside'] });
      expect(unavailableProject.status).toBe(403);
      expect((await unavailableProject.json()).error_code).toBe('PROJECT_NOT_AVAILABLE');
    });
    it('persists and restores an idempotent account draft through the HTTP route', async () => {
      const input = {
        id: randomUUID(),
        room: { type: 'all-group', groupIds: ['1', '2'] },
        text: 'Read-only foundation draft',
        updatedAt: new Date().toISOString(),
      };
      expect((await call('/drafts', input)).status).toBe(200);
      expect((await call('/drafts', input)).status).toBe(200);
      const response = await call('/drafts');
      expect(
        (await response.json()).filter((entry: { id: string }) => entry.id === input.id),
      ).toEqual([input]);
    });
    it('revokes the bridge context on logout', async () => {
      expect((await call('/logout', {})).status).toBe(200);
      expect((await call('/context')).status).toBe(401);
    });
    it('compensates a native login callback that sends HTTP 500 without throwing', async () => {
      nativeFailure = true;
      const compensated = new Promise<void>((resolve) => {
        reportNativeFailure = resolve;
      });
      const response = await call('/login', {
        email: 'http@example.org',
        password: 'password',
      });
      expect(response.status).toBe(500);
      expect(response.headers.get('set-cookie')).toContain('leaf_bridge=;');
      cookie = 'leaf_bridge=';
      await compensated;
      expect((await call('/context')).status).toBe(401);
      nativeFailure = false;
      reportNativeFailure = undefined;
    });
  },
);
