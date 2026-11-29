import express from 'express';
import request from 'supertest';
import { createHmac } from 'node:crypto';
import { DEFAULT_SOCIAL_ROOM_CONNECTION_READY_TIMEOUT_MS } from 'librechat-data-provider';
import { createSocialSessionHandler } from './handler';

describe('Social session response authorization', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['allow', 25_000],
    ['allow', undefined],
    ['ban', undefined],
    ['unavailable', undefined],
    ['changed', undefined],
  ] as const)(
    'checks current ban state after OpenIM issues a token: %s',
    async (outcome, configuredReadyTimeoutMs) => {
      const userID = `rc_${'a'.repeat(32)}`;
      const secret = 'synthetic-openim-secret';
      const proof = `riverchat:v1:${createHmac('sha256', secret).update(userID).digest('hex')}`;
      const currentUser = {
        id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        tenantId: 'tenant-a',
        name: 'Synthetic',
      };
      const authenticatedUserId = currentUser.id;
      let issued = false;
      let banned = false;
      jest.spyOn(global, 'fetch').mockImplementation(async (url) => {
        const path = new URL(String(url)).pathname;
        let data: object;
        if (path.endsWith('/auth/get_admin_token')) {
          data = { token: 'synthetic-admin', expireTimeSeconds: 600 };
        } else if (path.endsWith('/user/get_users_info')) {
          data = { usersInfo: [{ userID, ex: proof }] };
        } else if (path.endsWith('/auth/get_user_token')) {
          issued = true;
          banned = outcome === 'ban';
          if (outcome === 'changed') currentUser.id = 'different-user';
          data = { token: 'synthetic-user-token', expireTimeSeconds: 600 };
        } else {
          throw new Error(`Unexpected synthetic request: ${path}`);
        }
        return new Response(JSON.stringify({ errCode: 0, data }), { status: 200 });
      });
      const isUserBanned = jest.fn(async () => {
        if (outcome === 'unavailable' && issued) throw new Error('synthetic ban store failure');
        return banned;
      });
      const handler = createSocialSessionHandler({
        db: {
          getSocialIdentity: jest.fn().mockResolvedValue({
            userId: authenticatedUserId,
            openIMUserId: userID,
            state: 'active',
          }),
          reserveSocialIdentity: jest.fn(),
          activateSocialIdentity: jest.fn(),
          reserveSocialHubAddress: jest.fn().mockImplementation(async (value) => ({
            status: 'created',
            record: { ...value, status: 'active' },
          })),
          getUniqueActiveSocialHubAddress: jest.fn().mockResolvedValue({
            status: 'found',
            record: {
              tenantId: 'tenant-a',
              hubAddress: `person:${currentUser.id}`,
              openIMUserId: userID,
              status: 'active',
              createdBy: currentUser.id,
            },
          }),
        },
        getOpenIMConfig: () => ({
          apiUrl: 'https://openim.invalid',
          apiAddr: 'https://openim.invalid',
          wsAddr: 'wss://openim.invalid',
          adminUserId: 'synthetic-admin',
          secret,
          timeoutMs: 1000,
        }),
        isUserBanned,
        logError: jest.fn(),
      });
      const app = express();
      app.post('/session', (req, res) => {
        Object.assign(req, { user: currentUser });
        if (configuredReadyTimeoutMs !== undefined) {
          Object.assign(req, {
            config: { leafSocialRooms: { connectionReadyTimeoutMs: configuredReadyTimeoutMs } },
          });
        }
        void handler(req as Parameters<typeof handler>[0], res);
      });
      const response = await request(app).post('/session');
      expect(isUserBanned).toHaveBeenCalledWith(authenticatedUserId);
      expect(response.headers['cache-control']).toBe('no-store');
      if (outcome === 'allow') {
        expect(response.status).toBe(200);
        expect(response.body.token).toBe('synthetic-user-token');
        expect(response.body.connectionReadyTimeoutMs).toBe(
          configuredReadyTimeoutMs ?? DEFAULT_SOCIAL_ROOM_CONNECTION_READY_TIMEOUT_MS,
        );
      } else {
        expect(response.status).toBe(outcome === 'unavailable' ? 503 : 403);
        expect(response.text).not.toContain('synthetic-user-token');
        expect(response.text).not.toContain('synthetic ban store failure');
      }
    },
  );

  it.each(['banned', 'unavailable'] as const)(
    'does not request an OpenIM token if initial ban authority is %s',
    async (outcome) => {
      const fetch = jest.spyOn(global, 'fetch');
      const handler = createSocialSessionHandler({
        db: {
          getSocialIdentity: jest.fn(),
          reserveSocialIdentity: jest.fn(),
          activateSocialIdentity: jest.fn(),
          getUniqueActiveSocialHubAddress: jest.fn(),
          reserveSocialHubAddress: jest.fn(),
        },
        getOpenIMConfig: () => ({
          apiUrl: 'https://openim.invalid',
          apiAddr: 'https://openim.invalid',
          wsAddr: 'wss://openim.invalid',
          adminUserId: 'admin',
          secret: 'secret',
          timeoutMs: 1000,
        }),
        isUserBanned: async () => {
          if (outcome === 'unavailable') throw new Error('secret');
          return true;
        },
        logError: jest.fn(),
      });
      const app = express();
      app.post('/session', (req, res) => {
        Object.assign(req, {
          user: { id: 'aaaaaaaaaaaaaaaaaaaaaaaa', tenantId: 'tenant-a', name: 'Name' },
        });
        void handler(req as Parameters<typeof handler>[0], res);
      });
      const response = await request(app).post('/session');
      expect(response.status).toBe(outcome === 'banned' ? 403 : 503);
      expect(fetch).not.toHaveBeenCalled();
      expect(response.text).not.toContain('secret');
    },
  );
});
