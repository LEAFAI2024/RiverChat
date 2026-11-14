import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, tenantStorage } from '@librechat/data-schemas';
import { createSocialRoomsListHandler } from './rooms-handler';
import { createLeafRoomListAccess } from './roomListAccess';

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
    let bound = true;
    let nativeTenant: string | undefined = 'tenant';
    let userTenant: string | undefined = 'tenant';
    let renameDuringCheck = false;
    let verifyCalls = 0;
    let revokeDuringCheck = false;
    const authority = createLeafRoomListAccess({
      getUserId: () => 'member',
      getTenantId: () => nativeTenant,
      getUserTenantId: () => userTenant,
      getSessionId: () => 'session',
      getRoom: methods.getSocialRoom,
      getMember: methods.getSocialRoomMember,
      getIdentity: methods.getSocialIdentity,
      resolveGroup: async (_req, groupId) => ({
        userId: 'member',
        sessionId: 'session',
        scope: { kind: 'leaf_group', tenantId: tenant, groupId },
      }),
      verifyBinding: async () => {
        if (revokeDuringCheck && ++verifyCalls === 2) bound = false;
        if (renameDuringCheck && ++verifyCalls === 2) {
          renameDuringCheck = false;
          await models.SocialRoom.collection.updateOne(
            { roomId: 'room' },
            { $set: { title: 'changed' } },
          );
        }
        return bound;
      },
    });
    const handler = createSocialRoomsListHandler({
      db: methods,
      authorizeRooms: authority,
      logError: jest.fn(),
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
    nativeTenant = 'tenant';
    userTenant = undefined;
    await request(app).get('/rooms').expect(500);
    userTenant = 'other';
    await request(app).get('/rooms').expect(500);
    userTenant = 'tenant';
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
