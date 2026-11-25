import express from 'express';
import supertest from 'supertest';
import cookieParser from 'cookie-parser';
import type { LeafHttpOptions } from './http';
import { createLeafRouter, LEAF_SESSION_COOKIE } from './http';
import { FoundationError } from '../foundation/types';

const verifiedContext = {
  tenantId: 'trusted-tenant',
  riverUserId: 'trusted-river-user',
  leafUserId: 'trusted-leaf-user',
  sessionId: 'b'.repeat(64),
};

function createApp(overrides: Partial<LeafHttpOptions> = {}) {
  const bridge = {
    context: jest.fn().mockResolvedValue(verifiedContext),
  };
  const listAvailableProjects = jest
    .fn()
    .mockResolvedValue([{ groupId: '764', name: 'Hillcrest' }]);
  const selectRoom = jest.fn().mockResolvedValue({
    type: 'single',
    groupIds: ['764'],
    state: 'READY',
    updatedAt: '2026-11-25T00:00:00.000Z',
  });
  const reportFailure = jest.fn();
  const app = express();
  app.use(express.json(), cookieParser());
  app.use(
    '/api/auth/leaf',
    createLeafRouter({
      bridge: bridge as unknown as LeafHttpOptions['bridge'],
      foundation: { selectRoom } as unknown as LeafHttpOptions['foundation'],
      conversations: {} as LeafHttpOptions['conversations'],
      drafts: {} as LeafHttpOptions['drafts'],
      ready: Promise.resolve(),
      loginReady: Promise.resolve(),
      publicOrigin: 'http://127.0.0.1',
      secureCookies: false,
      requireAuth: (_req, _res, next) => next(),
      loginLimiter: (_req, _res, next) => next(),
      checkBan: (_req, _res, next) => next(),
      getNativeUserId: () => 'native-user',
      issueNativeSession: async () => undefined,
      reportFailure,
      listAvailableProjects,
      ...overrides,
    }),
  );
  return { app, bridge, listAvailableProjects, reportFailure, selectRoom };
}

describe('GET /api/auth/leaf/projects/available', () => {
  it('returns the server-authorized project list and ignores client identity query values', async () => {
    const { app, bridge, listAvailableProjects } = createApp();

    await supertest(app)
      .get('/api/auth/leaf/projects/available?tenantId=spoofed&riverUserId=spoofed')
      .set('Cookie', `${LEAF_SESSION_COOKIE}=${verifiedContext.sessionId}`)
      .expect(200)
      .expect({ projects: [{ groupId: '764', name: 'Hillcrest' }] });

    expect(bridge.context).toHaveBeenCalledWith('native-user', verifiedContext.sessionId);
    expect(listAvailableProjects).toHaveBeenCalledWith(verifiedContext);
  });

  it.each(['SESSION_INVALID', 'AUTH_REAUTH_REQUIRED'])('returns 401 for %s', async (code) => {
    const { app, bridge, listAvailableProjects } = createApp();
    bridge.context.mockRejectedValueOnce(new FoundationError(code));

    await supertest(app)
      .get('/api/auth/leaf/projects/available')
      .expect(401)
      .expect({ error_code: code });
    expect(listAvailableProjects).not.toHaveBeenCalled();
  });

  it('returns a stable unavailable error without exposing backend details', async () => {
    const { app, listAvailableProjects, reportFailure } = createApp();
    listAvailableProjects.mockRejectedValueOnce(new Error('private upstream response detail'));

    await supertest(app)
      .get('/api/auth/leaf/projects/available')
      .expect(503)
      .expect({ error_code: 'PROJECT_ACCESS_UNAVAILABLE' });
    expect(reportFailure).toHaveBeenCalledWith('PROJECT_ACCESS_UNAVAILABLE');
  });

  it('rechecks RiverChat availability when a workspace is selected', async () => {
    const { app, listAvailableProjects, selectRoom } = createApp();

    await supertest(app)
      .post('/api/auth/leaf/room')
      .set('Origin', 'http://127.0.0.1')
      .send({ type: 'single', groupIds: ['764'] })
      .expect(200);
    expect(listAvailableProjects).toHaveBeenCalledWith(verifiedContext);
    expect(selectRoom).toHaveBeenCalledWith(verifiedContext, {
      type: 'single',
      groupIds: ['764'],
    });
  });

  it('rejects a disabled or unauthorized workspace during selection', async () => {
    const { app, listAvailableProjects, selectRoom } = createApp();
    listAvailableProjects.mockResolvedValueOnce([]);

    await supertest(app)
      .post('/api/auth/leaf/room')
      .set('Origin', 'http://127.0.0.1')
      .send({ type: 'single', groupIds: ['764'] })
      .expect(403)
      .expect({ success: false, error_code: 'PROJECT_NOT_AVAILABLE', write_allowed: false });
    expect(selectRoom).not.toHaveBeenCalled();
  });
});
