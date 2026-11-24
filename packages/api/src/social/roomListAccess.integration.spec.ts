import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, tenantStorage } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { NativeBindingAssessment } from './nativeBinding';
import { createSocialRoomsListHandler } from './rooms-handler';
import { createLeafRoomListAccess } from './roomListAccess';

it('classifies missing request authorization inputs with safe fixed codes', async () => {
  const context = {
    userId: 'member',
    tenantId: 'tenant',
    userTenantId: 'tenant',
    sessionId: 'session',
  };
  const makeAuthority = (
    assessBinding: () => Promise<NativeBindingAssessment> = async () => ({ valid: true }),
  ) =>
    createLeafRoomListAccess({
      getUserId: () => context.userId,
      getTenantId: () => context.tenantId,
      getUserTenantId: () => context.userTenantId,
      getSessionId: () => context.sessionId,
      getRoom: jest.fn(),
      getMember: jest.fn(),
      getIdentity: jest.fn(),
      resolveGroup: jest.fn(),
      assessBinding,
    });
  const req = {} as Request;
  const checks: Array<[keyof typeof context, string | undefined, string]> = [
    ['userId', undefined, 'SOCIAL_ROOM_PRINCIPAL_MISSING'],
    ['userId', ' member', 'SOCIAL_ROOM_PRINCIPAL_INVALID'],
    ['tenantId', undefined, 'SOCIAL_ROOM_TENANT_CONTEXT_MISSING'],
    ['tenantId', ' tenant', 'SOCIAL_ROOM_TENANT_CONTEXT_INVALID'],
    ['userTenantId', undefined, 'SOCIAL_ROOM_USER_TENANT_MISSING'],
    ['userTenantId', 'other', 'SOCIAL_ROOM_TENANT_CONTEXT_MISMATCH'],
    ['sessionId', undefined, 'SOCIAL_ROOM_BRIDGE_SESSION_MISSING'],
    ['sessionId', ' session', 'SOCIAL_ROOM_BRIDGE_SESSION_INVALID'],
  ];

  for (const [field, value, code] of checks) {
    Object.assign(context, { [field]: value });
    await expect(makeAuthority()(req, [], [])).rejects.toThrow(code);
    Object.assign(context, {
      userId: 'member',
      tenantId: 'tenant',
      userTenantId: 'tenant',
      sessionId: 'session',
    });
  }

  await expect(
    makeAuthority(async () => ({
      valid: false as const,
      reason: 'NATIVE_REFRESH_COOKIE_MISSING' as const,
    }))(req, [], []),
  ).rejects.toThrow('NATIVE_REFRESH_COOKIE_MISSING');
});

it('lists a persisted member room and excludes it after removal, revoked session or foreign tenant', async () => {
  const server = await MongoMemoryServer.create();
  const db = new mongoose.Mongoose();
  try {
    await db.connect(server.getUri());
    const models = createModels(db);
    const methods = createMethods(db);
    await Promise.all([
      models.SocialRoom.init(),
      models.SocialRoomMember.init(),
      models.SocialIdentity.init(),
    ]);
    await models.SocialRoom.collection.insertOne({
      roomId: 'room',
      openIMGroupId: 'im-group',
      createdBy: 'owner',
      idempotencyKey: 'key',
      state: 'active',
      title: 'visible',
      scope: { kind: 'leaf_group', tenantId: 'tenant', groupId: 'group' },
      scopeRevision: 1,
    });
    await models.SocialIdentity.collection.insertOne({
      userId: 'member',
      openIMUserId: 'im-member',
      state: 'active',
    });
    await models.SocialRoomMember.collection.insertOne({
      roomId: 'room',
      userId: 'member',
      openIMUserId: 'im-member',
      role: 'member',
      state: 'active',
      invitedBy: 'owner',
    });
    let tenant = 'tenant';
    let userId: string | undefined = 'member';
    let bound = true;
    let nativeTenant: string | undefined = 'tenant';
    let userTenant: string | undefined = 'tenant';
    let bridgeSession: string | undefined = 'session';
    let renameDuringCheck = false;
    let verifyCalls = 0;
    let revokeDuringCheck = false;
    const logError = jest.fn();
    const authority = createLeafRoomListAccess({
      getUserId: () => userId,
      getTenantId: () => nativeTenant,
      getUserTenantId: () => userTenant,
      getSessionId: () => bridgeSession,
      getRoom: methods.getSocialRoom,
      getMember: methods.getSocialRoomMember,
      getIdentity: methods.getSocialIdentity,
      resolveGroup: async (_req, groupId) => ({
        userId: 'member',
        sessionId: 'session',
        scope: { kind: 'leaf_group', tenantId: tenant, groupId },
      }),
      assessBinding: async () => {
        if (revokeDuringCheck && ++verifyCalls === 2) bound = false;
        if (renameDuringCheck && ++verifyCalls === 2) {
          renameDuringCheck = false;
          await models.SocialRoom.collection.updateOne(
            { roomId: 'room' },
            { $set: { title: 'changed' } },
          );
        }
        return bound
          ? { valid: true as const }
          : { valid: false as const, reason: 'NATIVE_REFRESH_SESSION_NOT_FOUND' as const };
      },
    });
    const handler = createSocialRoomsListHandler({
      db: methods,
      authorizeRooms: authority,
      logError,
    });
    const app = express();
    app.get('/rooms', (req, res) => {
      Object.assign(req, { user: { id: 'member' } });
      void tenantStorage.run({ tenantId: 'tenant', userId: 'member' }, () =>
        handler(req as Parameters<typeof handler>[0], res),
      );
    });
    expect((await request(app).get('/rooms').expect(200)).body.rooms).toMatchObject([
      { roomId: 'room' },
    ]);
    bound = false;
    await request(app).get('/rooms').expect(500);
    expect(logError).toHaveBeenLastCalledWith(
      '[Social] Room listing failed stage=authorize-memberships reason=NATIVE_REFRESH_SESSION_NOT_FOUND',
    );
    bound = true;
    await models.SocialRoom.collection.insertOne({
      roomId: 'legacy',
      openIMGroupId: 'legacy-group',
      createdBy: 'owner',
      idempotencyKey: 'legacy-key',
      state: 'active',
    });
    await models.SocialRoomMember.collection.insertOne({
      roomId: 'legacy',
      userId: 'member',
      openIMUserId: 'im-member',
      role: 'member',
      state: 'active',
      invitedBy: 'owner',
    });
    const unsupported = await request(app).get('/rooms').expect(200);
    expect(unsupported.body.unavailableRoomCount).toBe(1);
    nativeTenant = undefined;
    await request(app).get('/rooms').expect(500);
    expect(logError).toHaveBeenLastCalledWith(
      '[Social] Room listing failed stage=authorize-memberships reason=SOCIAL_ROOM_TENANT_CONTEXT_MISSING',
    );
    nativeTenant = 'tenant';
    userTenant = undefined;
    await request(app).get('/rooms').expect(500);
    expect(logError).toHaveBeenLastCalledWith(
      '[Social] Room listing failed stage=authorize-memberships reason=SOCIAL_ROOM_USER_TENANT_MISSING',
    );
    userTenant = 'other';
    await request(app).get('/rooms').expect(500);
    expect(logError).toHaveBeenLastCalledWith(
      '[Social] Room listing failed stage=authorize-memberships reason=SOCIAL_ROOM_TENANT_CONTEXT_MISMATCH',
    );
    userTenant = 'tenant';
    bridgeSession = undefined;
    await request(app).get('/rooms').expect(500);
    expect(logError).toHaveBeenLastCalledWith(
      '[Social] Room listing failed stage=authorize-memberships reason=SOCIAL_ROOM_BRIDGE_SESSION_MISSING',
    );
    bridgeSession = 'session';
    userId = undefined;
    await request(app).get('/rooms').expect(500);
    expect(logError).toHaveBeenLastCalledWith(
      '[Social] Room listing failed stage=authorize-memberships reason=SOCIAL_ROOM_PRINCIPAL_MISSING',
    );
    userId = 'member';
    verifyCalls = 0;
    revokeDuringCheck = true;
    await request(app).get('/rooms').expect(500);
    revokeDuringCheck = false;
    bound = true;
    tenant = 'other';
    expect((await request(app).get('/rooms').expect(200)).body.rooms).toEqual([]);
    tenant = 'tenant';
    verifyCalls = 0;
    renameDuringCheck = true;
    expect((await request(app).get('/rooms').expect(200)).body.rooms).toEqual([]);
    expect((await request(app).get('/rooms').expect(200)).body.rooms).toMatchObject([
      { title: 'changed' },
    ]);
    await models.SocialRoomMember.collection.updateOne(
      { roomId: 'room', userId: 'member' },
      { $set: { state: 'removed' } },
    );
    expect((await request(app).get('/rooms').expect(200)).body.rooms).toEqual([]);
  } finally {
    await db.disconnect();
    await server.stop();
  }
});
