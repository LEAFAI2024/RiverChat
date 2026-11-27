import express from 'express';
import request from 'supertest';
import { redactMessage } from '@librechat/data-schemas';
import { createSocialRoomHandler, createSocialRoomsListHandler } from './rooms-handler';

it('returns a clear unavailable response when the trusted scope host is not wired', async () => {
  const reserveSocialRoom = jest.fn();
  const getOpenIMConfig = jest.fn();
  const handler = createSocialRoomHandler({
    db: {
      getSocialIdentity: jest.fn(),
      reserveSocialRoom,
      bindSocialRoomOpenIMGroup: jest.fn(),
      beginScopedGroupProvisioning: jest.fn(),
      activateScopedSocialRoom: jest.fn(),
      createSocialRoomMember: jest.fn(),
    },
    getConversation: jest.fn(),
    getOpenIMConfig,
    logError: jest.fn(),
  });
  const app = express();
  app.use(express.json());
  app.post('/rooms', (req, res) => {
    Object.assign(req, { user: { id: 'user-a' } });
    void handler(req as Parameters<typeof handler>[0], res);
  });
  const response = await request(app)
    .post('/rooms')
    .send({ idempotencyKey: 'key', title: 'Room', scopeKind: 'standalone' })
    .expect(503);
  expect(response.body).toEqual({ code: 'SOCIAL_SCOPE_NOT_CONFIGURED' });
  expect(reserveSocialRoom).not.toHaveBeenCalled();
  expect(getOpenIMConfig).not.toHaveBeenCalled();
});

it('lists only room information, not the owner private conversation ID or request key', async () => {
  const listActiveSocialRooms = jest.fn().mockResolvedValue([
    {
      roomId: 'room',
      openIMGroupId: 'group',
      createdBy: 'owner',
      state: 'active',
      title: 'Room',
      sourceConversationId: 'private-conversation',
      idempotencyKey: 'secret-request-key',
    },
  ]);
  const handler = createSocialRoomsListHandler({
    db: { listActiveSocialRooms },
    authorizeRooms: async (_req, roomIds) => roomIds,
    logError: jest.fn(),
  });
  const app = express();
  app.get('/rooms', (req, res) => {
    Object.assign(req, { user: { id: 'member' } });
    void handler(req as Parameters<typeof handler>[0], res);
  });
  const response = await request(app).get('/rooms').expect(200);
  expect(response.body.rooms).toEqual([
    {
      roomId: 'room',
      openIMGroupId: 'group',
      createdBy: 'owner',
      state: 'active',
      title: 'Room',
    },
  ]);
  expect(response.text).not.toContain('private-conversation');
  expect(response.text).not.toContain('secret-request-key');
  expect(listActiveSocialRooms).toHaveBeenCalledWith('member');
});

it('logs only the safe stage and code when loading or authorizing rooms fails', async () => {
  const listActiveSocialRooms = jest
    .fn()
    .mockRejectedValueOnce(new Error('database URI contains private credentials'))
    .mockResolvedValueOnce([]);
  const authorizeRooms = jest
    .fn()
    .mockRejectedValueOnce(new Error('SOCIAL_ROOM_SESSION_UNAVAILABLE'));
  const logError = jest.fn();
  const handler = createSocialRoomsListHandler({
    db: { listActiveSocialRooms },
    authorizeRooms,
    logError,
  });
  const app = express();
  app.get('/rooms', (req, res) => {
    Object.assign(req, { user: { id: 'member' } });
    void handler(req as Parameters<typeof handler>[0], res);
  });

  await request(app).get('/rooms').expect(500, { code: 'SOCIAL_ROOMS_UNAVAILABLE' });
  await request(app).get('/rooms').expect(500, { code: 'SOCIAL_ROOMS_UNAVAILABLE' });

  expect(logError.mock.calls).toEqual([
    ['[Social] Room listing failed stage=load-memberships reason=UNEXPECTED'],
    [
      '[Social] Room listing failed stage=authorize-memberships reason=SOCIAL_ROOM_SESSION_UNAVAILABLE',
    ],
  ]);
  expect(redactMessage(logError.mock.calls[1][0])).toBe(
    '[Social] Room listing failed stage=authorize-memberships reason=SOCIAL_ROOM_SESSION_UNAVAILABLE',
  );
  expect(JSON.stringify(logError.mock.calls)).not.toContain('private credentials');
});

it('denies room creation when the host cannot authorize the selected scope', async () => {
  const reserveSocialRoom = jest.fn();
  const resolveRoomScope = jest.fn();
  const handler = createSocialRoomHandler({
    db: {
      getSocialIdentity: jest.fn(),
      reserveSocialRoom,
      bindSocialRoomOpenIMGroup: jest.fn(),
      beginScopedGroupProvisioning: jest.fn(),
      activateScopedSocialRoom: jest.fn(),
      createSocialRoomMember: jest.fn(),
    },
    getConversation: jest.fn(),
    getOpenIMConfig: () => ({
      apiUrl: 'http://openim.test',
      apiAddr: 'http://openim.test',
      wsAddr: 'ws://openim.test',
      adminUserId: 'admin',
      secret: 'test-only',
      timeoutMs: 1000,
    }),
    resolveRoomScope,
    logError: jest.fn(),
  });
  const app = express();
  app.use(express.json());
  app.post('/rooms', (req, res) => {
    Object.assign(req, { user: { id: 'user-a' } });
    void handler(req as Parameters<typeof handler>[0], res);
  });
  const body = {
    idempotencyKey: 'key',
    title: 'Room',
    scopeKind: 'project',
    projectId: 'project-a',
  };
  resolveRoomScope.mockResolvedValueOnce(null);
  await request(app).post('/rooms').send(body).expect(403);
  resolveRoomScope.mockResolvedValueOnce({
    userId: 'user-a',
    sessionId: 'session-a',
    scope: { kind: 'project', tenantId: 'tenant-a', projectId: 'other' },
  });
  await request(app).post('/rooms').send(body).expect(403);
  resolveRoomScope.mockResolvedValueOnce({
    userId: 'user-a',
    sessionId: 'session-a',
    scope: { kind: 'project', tenantId: ' tenant-a', projectId: 'project-a' },
  });
  await request(app).post('/rooms').send(body).expect(403);
  resolveRoomScope.mockRejectedValueOnce(new Error('internal diagnostic'));
  const response = await request(app).post('/rooms').send(body).expect(500);
  expect(response.text).not.toContain('internal diagnostic');
  const validScope = { kind: 'project', tenantId: 'tenant-a', projectId: 'project-a' };
  resolveRoomScope.mockResolvedValueOnce({
    userId: 'user-a',
    sessionId: 'session-a',
    scope: validScope,
  });
  resolveRoomScope.mockResolvedValueOnce({
    userId: 'user-a',
    sessionId: 'session-b',
    scope: validScope,
  });
  await request(app).post('/rooms').send(body).expect(403);
  expect(reserveSocialRoom).not.toHaveBeenCalled();
});

it('returns a reconciliation conflict for an older provisioning reservation', async () => {
  const scope = { kind: 'standalone' as const, tenantId: 'tenant-a' };
  const db = {
    getSocialIdentity: jest.fn().mockResolvedValue({
      userId: 'user-a',
      openIMUserId: 'rc_user',
      state: 'active',
    }),
    reserveSocialRoom: jest.fn().mockResolvedValue({
      status: 'existing',
      room: {
        roomId: 'rc_room',
        openIMGroupId: 'rcg_group',
        createdBy: 'user-a',
        idempotencyKey: 'key',
        scope,
        scopeRevision: 1,
        state: 'provisioning',
        title: 'Room',
      },
    }),
    bindSocialRoomOpenIMGroup: jest.fn(),
    beginScopedGroupProvisioning: jest.fn(),
    activateScopedSocialRoom: jest.fn(),
    createSocialRoomMember: jest.fn(),
  };
  const logError = jest.fn();
  const handler = createSocialRoomHandler({
    db,
    getConversation: jest.fn(),
    getOpenIMConfig: () => ({
      apiUrl: 'http://openim.test',
      apiAddr: 'http://openim.test',
      wsAddr: 'ws://openim.test',
      adminUserId: 'admin',
      secret: 'test-only',
      timeoutMs: 1000,
    }),
    resolveRoomScope: async () => ({ scope, userId: 'user-a', sessionId: 'session-a' }),
    logError,
  });
  const app = express();
  app.use(express.json());
  app.post('/rooms', (req, res) => {
    Object.assign(req, { user: { id: 'user-a' } });
    void handler(req as Parameters<typeof handler>[0], res);
  });

  const response = await request(app)
    .post('/rooms')
    .send({ idempotencyKey: 'key', title: 'Room', scopeKind: 'standalone' })
    .expect(409);

  expect(response.body).toEqual({ code: 'SOCIAL_ROOM_RECONCILIATION_REQUIRED' });
  expect(db.beginScopedGroupProvisioning).not.toHaveBeenCalled();
  expect(db.createSocialRoomMember).not.toHaveBeenCalled();
  expect(db.activateScopedSocialRoom).not.toHaveBeenCalled();
  expect(logError).not.toHaveBeenCalled();
});

it('does not copy a private conversation title into a shared room', async () => {
  const reserveSocialRoom = jest.fn();
  const handler = createSocialRoomHandler({
    db: {
      getSocialIdentity: jest.fn(),
      reserveSocialRoom,
      bindSocialRoomOpenIMGroup: jest.fn(),
      beginScopedGroupProvisioning: jest.fn(),
      activateScopedSocialRoom: jest.fn(),
      createSocialRoomMember: jest.fn(),
    },
    getConversation: jest.fn().mockResolvedValue({ title: 'Private title' }),
    getOpenIMConfig: () => ({
      apiUrl: 'http://openim.test',
      apiAddr: 'http://openim.test',
      wsAddr: 'ws://openim.test',
      adminUserId: 'admin',
      secret: 'test-only',
      timeoutMs: 1000,
    }),
    resolveRoomScope: async () => ({
      userId: 'user-a',
      sessionId: 'session-a',
      scope: { kind: 'standalone', tenantId: 'tenant-a' },
    }),
    logError: jest.fn(),
  });
  const app = express();
  app.use(express.json());
  app.post('/rooms', (req, res) => {
    Object.assign(req, { user: { id: 'user-a' } });
    void handler(req as Parameters<typeof handler>[0], res);
  });
  const response = await request(app)
    .post('/rooms')
    .send({
      idempotencyKey: 'key',
      scopeKind: 'standalone',
      sourceConversationId: 'private-chat',
    })
    .expect(422);
  expect(response.text).not.toContain('Private title');
  expect(reserveSocialRoom).not.toHaveBeenCalled();
});

it('treats a LEAF community as an explicit selector and rejects scope mismatch', async () => {
  const resolveLeafGroupScope = jest.fn();
  const logError = jest.fn();
  const handler = createSocialRoomHandler({
    db: {
      getSocialIdentity: jest.fn(),
      reserveSocialRoom: jest.fn(),
      bindSocialRoomOpenIMGroup: jest.fn(),
      beginScopedGroupProvisioning: jest.fn(),
      activateScopedSocialRoom: jest.fn(),
      createSocialRoomMember: jest.fn(),
    },
    getConversation: jest.fn(),
    getOpenIMConfig: () => ({
      apiUrl: 'http://openim.test',
      apiAddr: 'http://openim.test',
      wsAddr: 'ws://openim.test',
      adminUserId: 'admin',
      secret: 'test-only',
      timeoutMs: 1000,
    }),
    resolveLeafGroupScope,
    logError,
  });
  const app = express();
  app.use(express.json());
  app.post('/rooms', (req, res) => {
    Object.assign(req, { user: { id: 'user-a' } });
    void handler(req as Parameters<typeof handler>[0], res);
  });
  const requestBody = { idempotencyKey: 'key', scopeKind: 'leaf_group', groupId: 'group-99' };
  resolveLeafGroupScope.mockResolvedValueOnce({
    userId: 'user-a',
    sessionId: 'session',
    scope: { kind: 'leaf_group', tenantId: 'tenant', groupId: 'other' },
  });
  await request(app).post('/rooms').send(requestBody).expect(403);
  expect(logError).toHaveBeenCalledWith('[Social] Room scope denied: scope_selector_mismatch');
  resolveLeafGroupScope.mockResolvedValueOnce({
    userId: 'user-a',
    sessionId: 'session',
    scope: { kind: 'leaf_group', tenantId: 'tenant', groupId: 'group-99' },
  });
  await request(app).post('/rooms').send(requestBody).expect(422);
  await request(app)
    .post('/rooms')
    .send({ ...requestBody, projectId: 'folder-42' })
    .expect(400);
  expect(resolveLeafGroupScope).toHaveBeenCalledTimes(2);
});

it('requires current source ownership and community scope before linking a private chat', async () => {
  const reserveSocialRoom = jest.fn();
  const build = (
    verifySourceConversation?: Parameters<
      typeof createSocialRoomHandler
    >[0]['verifySourceConversation'],
  ) => {
    const handler = createSocialRoomHandler({
      db: {
        getSocialIdentity: jest.fn(),
        reserveSocialRoom,
        bindSocialRoomOpenIMGroup: jest.fn(),
        beginScopedGroupProvisioning: jest.fn(),
        activateScopedSocialRoom: jest.fn(),
        createSocialRoomMember: jest.fn(),
      },
      getConversation: jest.fn().mockResolvedValue({ title: 'private' }),
      getOpenIMConfig: () => ({
        apiUrl: 'http://openim.test',
        apiAddr: 'http://openim.test',
        wsAddr: 'ws://openim.test',
        adminUserId: 'admin',
        secret: 'test-only',
        timeoutMs: 1000,
      }),
      resolveLeafGroupScope: async () => ({
        userId: 'user-a',
        sessionId: 'session',
        scope: { kind: 'leaf_group', tenantId: 'tenant', groupId: 'group-99' },
      }),
      verifySourceConversation,
      logError: jest.fn(),
    });
    const app = express();
    app.use(express.json());
    app.post('/rooms', (req, res) => {
      Object.assign(req, { user: { id: 'user-a' } });
      void handler(req as Parameters<typeof handler>[0], res);
    });
    return app;
  };
  const body = {
    idempotencyKey: 'key',
    title: 'Room',
    scopeKind: 'leaf_group',
    groupId: 'group-99',
    sourceConversationId: 'private-chat',
  };
  await request(build()).post('/rooms').send(body).expect(503);
  await request(build(async () => false))
    .post('/rooms')
    .send(body)
    .expect(403);
  const revoke = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await request(build(revoke)).post('/rooms').send(body).expect(403);
  expect(reserveSocialRoom).not.toHaveBeenCalled();
});
