import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { SocialMethods } from './social';
import { tenantStorage, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { createSocialRoomMemberModel } from '~/models/socialRoomMember';
import { createSocialHubAddressModel } from '~/models/socialHubAddress';
import { createSocialIdentityModel } from '~/models/socialIdentity';
import { createSocialRoomModel } from '~/models/socialRoom';
import { createSocialMethods } from './social';

describe('RiverChat Social methods', () => {
  let server: MongoMemoryServer;
  let methods: SocialMethods;

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    const identityModel = createSocialIdentityModel(mongoose);
    const roomModel = createSocialRoomModel(mongoose);
    const memberModel = createSocialRoomMemberModel(mongoose);
    const hubAddressModel = createSocialHubAddressModel(mongoose);
    await Promise.all([
      identityModel.createIndexes(),
      roomModel.createIndexes(),
      memberModel.createIndexes(),
      hubAddressModel.createIndexes(),
    ]);
    methods = createSocialMethods(mongoose);
  });

  afterEach(async () => {
    await Promise.all([
      mongoose.model('SocialIdentity').deleteMany({}),
      mongoose.model('SocialRoom').deleteMany({}),
      mongoose.model('SocialRoomMember').deleteMany({}),
      mongoose.model('SocialHubAddress').deleteMany({}),
    ]);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await server.stop();
  });

  it('refuses Hub seed lookup when trusted system scope was not supplied', async () => {
    await expect(
      methods.getActiveSocialIdentityForHubSeed({
        userId: 'user-a',
        tenantId: 'tenant-a',
        openIMUserId: 'openim-a',
      }),
    ).rejects.toThrow('SOCIAL_HUB_SEED_SYSTEM_SCOPE_UNAVAILABLE');
  });

  it('resolves only explicitly registered opaque Hub addresses within their tenant and supports revocation', async () => {
    const address = {
      tenantId: 'tenant-a',
      hubAddress: 'opaque:hub:address:do-not-parse',
      openIMUserId: 'openim-agent-a',
      createdBy: 'staging-seed',
    };
    await expect(methods.getActiveSocialHubAddress(address)).resolves.toBeNull();
    await expect(methods.reserveSocialHubAddress(address)).resolves.toMatchObject({
      status: 'created',
      record: { status: 'active', openIMUserId: address.openIMUserId },
    });
    await expect(methods.getActiveSocialHubAddress(address)).resolves.toMatchObject({
      hubAddress: address.hubAddress,
      openIMUserId: address.openIMUserId,
    });
    await expect(
      methods.getActiveSocialHubAddress({ ...address, tenantId: 'tenant-b' }),
    ).resolves.toBeNull();
    await expect(
      methods.reserveSocialHubAddress({ ...address, openIMUserId: 'other-user' }),
    ).resolves.toEqual({ status: 'conflict' });

    const revokedAt = new Date('2026-11-04T00:00:00.000Z');
    await expect(methods.revokeSocialHubAddress({ ...address, revokedAt })).resolves.toBe(
      'revoked',
    );
    await expect(methods.getActiveSocialHubAddress(address)).resolves.toBeNull();
    await expect(methods.revokeSocialHubAddress({ ...address, revokedAt })).resolves.toBe(
      'already_revoked',
    );
  });

  it('reverse-resolves only a unique active address for the exact tenant and OpenIM identity', async () => {
    const base = {
      tenantId: 'tenant-a',
      hubAddress: 'address-a',
      openIMUserId: 'openim-a',
      createdBy: 'synthetic',
    };
    await expect(methods.getUniqueActiveSocialHubAddress(base)).resolves.toEqual({
      status: 'not_found',
    });
    await methods.reserveSocialHubAddress(base);
    await methods.reserveSocialHubAddress({
      ...base,
      tenantId: 'tenant-b',
      hubAddress: 'other-tenant',
    });
    await methods.reserveSocialHubAddress({
      ...base,
      openIMUserId: 'openim-b',
      hubAddress: 'other-user',
    });
    await expect(methods.getUniqueActiveSocialHubAddress(base)).resolves.toMatchObject({
      status: 'found',
      record: { hubAddress: 'address-a' },
    });
    await methods.reserveSocialHubAddress({ ...base, hubAddress: 'address-b' });
    await expect(methods.getUniqueActiveSocialHubAddress(base)).resolves.toEqual({
      status: 'ambiguous',
    });
    await methods.revokeSocialHubAddress({
      ...base,
      hubAddress: 'address-b',
      revokedAt: new Date(),
    });
    await expect(methods.getUniqueActiveSocialHubAddress(base)).resolves.toMatchObject({
      status: 'found',
      record: { hubAddress: 'address-a' },
    });
    await expect(
      methods.getUniqueActiveSocialHubAddress({ ...base, tenantId: '' }),
    ).rejects.toThrow('INVALID_SOCIAL_HUB_LOOKUP');
  });

  it('reserves one OpenIM identity per RiverChat user and activates it idempotently', async () => {
    const [first, concurrent] = await Promise.all([
      methods.reserveSocialIdentity({
        userId: 'user-a',
        openIMUserId: 'openim-a',
      }),
      methods.reserveSocialIdentity({
        userId: 'user-a',
        openIMUserId: 'openim-a',
      }),
    ]);
    expect([first.status, concurrent.status].sort()).toEqual(['created', 'existing']);
    expect(await mongoose.model('SocialIdentity').countDocuments()).toBe(1);
    await expect(methods.hasSocialIdentityByOpenIMUserId('openim-a')).resolves.toBe(true);
    await expect(methods.hasSocialIdentityByOpenIMUserId('missing')).resolves.toBe(false);
    await expect(methods.hasSocialIdentityByOpenIMUserId(' openim-a')).rejects.toThrow(
      'INVALID_SOCIAL_IDENTITY_LOOKUP',
    );
    await expect(
      methods.reserveSocialIdentity({
        userId: 'user-a',
        openIMUserId: 'different-openim-id',
      }),
    ).resolves.toEqual({ status: 'conflict' });
    await expect(
      methods.reserveSocialIdentity({
        userId: 'user-b',
        openIMUserId: 'openim-a',
      }),
    ).resolves.toEqual({ status: 'conflict' });

    const provisionedAt = new Date('2026-11-04T00:00:00.000Z');
    await expect(methods.getActiveSocialIdentityByOpenIMUserId('openim-a')).resolves.toBeNull();
    await expect(
      methods.activateSocialIdentity({
        userId: 'user-a',
        openIMUserId: 'openim-a',
        provisionedAt,
      }),
    ).resolves.toMatchObject({
      status: 'updated',
      record: { state: 'active', provisionedAt },
    });
    await expect(
      methods.activateSocialIdentity({
        userId: 'user-a',
        openIMUserId: 'openim-a',
        provisionedAt,
      }),
    ).resolves.toMatchObject({
      status: 'already_applied',
      record: { state: 'active' },
    });
    await expect(methods.getActiveSocialIdentityByOpenIMUserId('openim-a')).resolves.toMatchObject({
      userId: 'user-a',
      openIMUserId: 'openim-a',
      state: 'active',
    });
  });

  it('reserves rooms idempotently and binds the OpenIM group only once before activation', async () => {
    const input = {
      roomId: 'room-a',
      createdBy: 'user-a',
      idempotencyKey: 'create-room-a',
      title: 'Project room',
      sourceConversationId: 'private-conversation-a',
    };
    const [first, concurrent] = await Promise.all([
      methods.reserveSocialRoom(input),
      methods.reserveSocialRoom({ ...input, roomId: 'another-generated-id' }),
    ]);
    expect([first.status, concurrent.status].sort()).toEqual(['created', 'existing']);
    expect(await mongoose.model('SocialRoom').countDocuments()).toBe(1);
    await expect(
      methods.reserveSocialRoom({ ...input, title: 'Different request' }),
    ).resolves.toEqual({ status: 'conflict' });
    const retry = await methods.reserveSocialRoom({ ...input, roomId: 'different-room-id' });
    if (retry.status !== 'existing') throw new Error('Expected idempotent room retry');
    const roomId = retry.room.roomId;
    expect([input.roomId, 'another-generated-id']).toContain(roomId);

    await expect(
      methods.bindSocialRoomOpenIMGroup({
        roomId,
        openIMGroupId: 'openim-group-a',
      }),
    ).resolves.toMatchObject({
      status: 'updated',
      record: { state: 'provisioning' },
    });
    await expect(
      methods.bindSocialRoomOpenIMGroup({
        roomId,
        openIMGroupId: 'openim-group-a',
      }),
    ).resolves.toMatchObject({ status: 'already_applied' });
    await expect(
      methods.bindSocialRoomOpenIMGroup({
        roomId,
        openIMGroupId: 'openim-group-b',
      }),
    ).resolves.toEqual({ status: 'conflict' });
    await expect(methods.activateSocialRoom(roomId)).resolves.toMatchObject({
      status: 'updated',
      record: { state: 'active', openIMGroupId: 'openim-group-a' },
    });
    await expect(methods.activateSocialRoom(roomId)).resolves.toMatchObject({
      status: 'already_applied',
    });
  });

  it('binds an explicitly verified scope at creation and never infers one for legacy rooms', async () => {
    const scoped = {
      roomId: 'scoped-room',
      createdBy: 'owner',
      idempotencyKey: 'scope-key',
      scope: { tenantId: 'tenant-a', kind: 'project' as const, projectId: 'project-a' },
    };
    const results = await Promise.all([
      methods.reserveSocialRoom(scoped),
      methods.reserveSocialRoom(scoped),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['created', 'existing']);
    expect(await methods.getSocialRoom('scoped-room')).toMatchObject({
      scope: scoped.scope,
      scopeRevision: 1,
    });
    await expect(
      methods.reserveSocialRoom({ ...scoped, scope: { ...scoped.scope, projectId: 'other' } }),
    ).resolves.toEqual({ status: 'conflict' });
    await expect(
      methods.reserveSocialRoom({ ...scoped, scope: { tenantId: 'tenant-a', kind: 'standalone' } }),
    ).resolves.toEqual({ status: 'conflict' });
    await methods.reserveSocialRoom({
      roomId: 'legacy-room',
      createdBy: 'owner',
      idempotencyKey: 'legacy-key',
    });
    expect(await methods.getSocialRoom('legacy-room')).not.toHaveProperty('scope');
    await expect(
      methods.reserveSocialRoom({
        ...scoped,
        roomId: 'bad',
        idempotencyKey: 'bad',
        scope: { tenantId: ' ', kind: 'standalone' },
      }),
    ).rejects.toThrow('INVALID_SOCIAL_ROOM_SCOPE');
    expect(await mongoose.model('SocialRoom').countDocuments({ roomId: 'bad' })).toBe(0);
  });

  it('keeps explicit LEAF group scope distinct from project and standalone scopes', async () => {
    const scope = { kind: 'leaf_group' as const, tenantId: 'tenant-a', groupId: 'group-99' };
    const input = { roomId: 'leaf-room', createdBy: 'owner', idempotencyKey: 'leaf-key', scope };
    await expect(methods.reserveSocialRoom(input)).resolves.toMatchObject({
      status: 'created',
      room: { scope, scopeRevision: 1 },
    });
    await expect(methods.reserveSocialRoom({ ...input, roomId: 'retry' })).resolves.toMatchObject({
      status: 'existing',
      room: { scope },
    });
    await expect(
      methods.reserveSocialRoom({
        ...input,
        scope: { kind: 'project', tenantId: 'tenant-a', projectId: 'group-99' },
      }),
    ).resolves.toEqual({ status: 'conflict' });
    await expect(
      methods.reserveSocialRoom({ ...input, scope: { ...scope, groupId: 'other' } }),
    ).resolves.toEqual({ status: 'conflict' });
    await methods.bindSocialRoomOpenIMGroup({
      roomId: input.roomId,
      openIMGroupId: 'openim-group',
    });
    const operation = {
      roomId: input.roomId,
      createdBy: input.createdBy,
      openIMGroupId: 'openim-group',
      scope,
      scopeRevision: 1,
    };
    expect(await methods.beginScopedGroupProvisioning(operation)).toBe('started');
    await expect(
      methods.activateScopedSocialRoom({ ...operation, scope: { ...scope, groupId: 'other' } }),
    ).resolves.toEqual({ status: 'conflict' });
    await expect(methods.activateScopedSocialRoom(operation)).resolves.toMatchObject({
      status: 'updated',
      record: { scope, state: 'active' },
    });
  });

  it('lists pending rooms only in the authorized tenant and reserves full inventory for system scope', async () => {
    for (const [roomId, tenantId] of [
      ['a-room', 'tenant-a'],
      ['b-room', 'tenant-a'],
      ['c-room', 'tenant-b'],
    ]) {
      await methods.reserveSocialRoom({
        roomId,
        createdBy: 'owner',
        idempotencyKey: roomId,
        title: 'private title',
        sourceConversationId: 'private-chat',
        scope: { kind: 'standalone', tenantId },
      });
    }
    await methods.reserveSocialRoom({
      roomId: 'legacy-room',
      createdBy: 'owner',
      idempotencyKey: 'legacy',
    });
    await mongoose.model('SocialRoom').collection.insertOne({
      roomId: 'invalid-room',
      createdBy: 'owner',
      idempotencyKey: 'invalid',
      state: 'provisioning',
      scope: {},
    });
    await mongoose.model('SocialRoom').collection.insertOne({
      roomId: 'null-room',
      createdBy: 'owner',
      idempotencyKey: 'null',
      state: 'provisioning',
      scope: null,
    });
    await methods.bindSocialRoomOpenIMGroup({ roomId: 'a-room', openIMGroupId: 'group-a' });
    await methods.beginScopedGroupProvisioning({
      roomId: 'a-room',
      createdBy: 'owner',
      openIMGroupId: 'group-a',
      scope: { kind: 'standalone', tenantId: 'tenant-a' },
      scopeRevision: 1,
    });
    const query = { target: { kind: 'tenant' as const, tenantId: 'tenant-a' }, limit: 1 };
    await expect(methods.listPendingSocialRooms(query)).rejects.toThrow(
      'SOCIAL_PENDING_SCOPE_REQUIRED',
    );
    await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
      const first = await methods.listPendingSocialRooms(query);
      expect(first.rooms).toEqual([
        {
          roomId: 'a-room',
          createdBy: 'owner',
          openIMGroupId: 'group-a',
          scope: { kind: 'standalone', tenantId: 'tenant-a' },
          scopeRevision: 1,
          groupProvisioningStartedAt: expect.any(Date),
          scopeStatus: 'valid',
        },
      ]);
      expect(first.nextCursor).toBe('a-room');
      const next = await methods.listPendingSocialRooms({ ...query, cursor: first.nextCursor! });
      expect(next.rooms.map((room) => room.roomId)).toEqual(['b-room']);
      expect(next.nextCursor).toBeNull();
      await expect(
        methods.listPendingSocialRooms({
          ...query,
          target: { kind: 'tenant', tenantId: 'tenant-b' },
        }),
      ).rejects.toThrow('SOCIAL_PENDING_SCOPE_REQUIRED');
      await expect(
        methods.listPendingSocialRooms({ target: { kind: 'inventory' }, limit: 10 }),
      ).rejects.toThrow('SOCIAL_PENDING_SCOPE_REQUIRED');
    });
    const raw = mongoose.model('SocialRoom').collection;
    await raw.insertMany([
      {
        roomId: 'x-extra',
        createdBy: 'owner',
        idempotencyKey: 'extra',
        state: 'provisioning',
        scope: { kind: 'standalone', tenantId: 'tenant-a', unexpected: 'value' },
        scopeRevision: 1,
      },
      {
        roomId: 'x-wrongtype',
        createdBy: 'owner',
        idempotencyKey: 'wrongtype',
        state: 'provisioning',
        scope: 'not-an-object',
        scopeRevision: 1,
      },
      {
        roomId: 'x-no-tenant',
        createdBy: 'owner',
        idempotencyKey: 'no-tenant',
        state: 'provisioning',
        scope: { kind: 'standalone' },
        scopeRevision: 1,
      },
      {
        roomId: 'x-bad-rev',
        createdBy: 'owner',
        idempotencyKey: 'bad-rev',
        state: 'provisioning',
        scope: { kind: 'standalone', tenantId: 'tenant-a' },
        scopeRevision: '1',
      },
    ]);
    await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, async () => {
      const inventory = await methods.listPendingSocialRooms({
        target: { kind: 'inventory' },
        limit: 10,
      });
      expect(inventory.rooms.map((room) => [room.roomId, room.scopeStatus])).toEqual([
        ['a-room', 'valid'],
        ['b-room', 'valid'],
        ['c-room', 'valid'],
        ['invalid-room', 'invalid'],
        ['legacy-room', 'unscoped'],
        ['null-room', 'invalid'],
        ['x-bad-rev', 'invalid'],
        ['x-extra', 'invalid'],
        ['x-no-tenant', 'invalid'],
        ['x-wrongtype', 'invalid'],
      ]);
      const allRoomIds: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await methods.listPendingSocialRooms({
          target: { kind: 'inventory' },
          limit: 2,
          ...(cursor ? { cursor } : {}),
        });
        allRoomIds.push(...page.rooms.map((room) => room.roomId));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(allRoomIds).toEqual([
        'a-room',
        'b-room',
        'c-room',
        'invalid-room',
        'legacy-room',
        'null-room',
        'x-bad-rev',
        'x-extra',
        'x-no-tenant',
        'x-wrongtype',
      ]);
      const beforeInsert = await methods.listPendingSocialRooms({
        target: { kind: 'inventory' },
        limit: 2,
      });
      await methods.reserveSocialRoom({
        roomId: 'aa-late',
        createdBy: 'owner',
        idempotencyKey: 'late',
        scope: { kind: 'standalone', tenantId: 'tenant-a' },
      });
      const continued = await methods.listPendingSocialRooms({
        target: { kind: 'inventory' },
        limit: 100,
        cursor: beforeInsert.nextCursor!,
      });
      expect(continued.rooms.map((room) => room.roomId)).not.toContain('aa-late');
      const rescan = await methods.listPendingSocialRooms({
        target: { kind: 'inventory' },
        limit: 100,
      });
      expect(rescan.rooms.map((room) => room.roomId)).toContain('aa-late');
    });
  });

  it('activates a scoped room only when owner, group and scope revision still match', async () => {
    const scope = { tenantId: 'tenant-a', kind: 'project' as const, projectId: 'project-a' };
    const input = { roomId: 'cas-activation', createdBy: 'owner', idempotencyKey: 'key', scope };
    await methods.reserveSocialRoom(input);
    await methods.bindSocialRoomOpenIMGroup({ roomId: input.roomId, openIMGroupId: 'group-a' });
    await expect(methods.activateSocialRoom(input.roomId)).rejects.toThrow(
      'SOCIAL_ROOM_SCOPE_CAS_REQUIRED',
    );
    const model = mongoose.model('SocialRoom');
    const staleLookup = jest
      .spyOn(model, 'exists')
      .mockImplementationOnce(() => Promise.resolve(null) as never);
    await expect(methods.activateSocialRoom(input.roomId)).rejects.toThrow(
      'SOCIAL_ROOM_SCOPE_CAS_REQUIRED',
    );
    staleLookup.mockRestore();
    expect(await methods.getSocialRoom(input.roomId)).toMatchObject({ state: 'provisioning' });
    const activation = {
      roomId: input.roomId,
      createdBy: 'owner',
      openIMGroupId: 'group-a',
      scope,
      scopeRevision: 1,
    };
    await expect(
      methods.activateScopedSocialRoom({ ...activation, createdBy: 'other' }),
    ).resolves.toEqual({ status: 'conflict' });
    await expect(
      methods.activateScopedSocialRoom({ ...activation, scopeRevision: 2 }),
    ).resolves.toEqual({ status: 'conflict' });
    await expect(
      methods.activateScopedSocialRoom({ ...activation, scope: { ...scope, projectId: 'other' } }),
    ).resolves.toEqual({ status: 'conflict' });
    await mongoose
      .model('SocialRoom')
      .collection.updateOne({ roomId: input.roomId }, { $set: { scopeRevision: 2 } });
    await expect(methods.activateScopedSocialRoom(activation)).resolves.toEqual({
      status: 'conflict',
    });
    expect(await methods.getSocialRoom(input.roomId)).toMatchObject({
      state: 'provisioning',
      scopeRevision: 2,
    });
    await mongoose
      .model('SocialRoom')
      .collection.updateOne({ roomId: input.roomId }, { $set: { scopeRevision: 1 } });
    await expect(methods.activateScopedSocialRoom(activation)).resolves.toEqual({
      status: 'conflict',
    });
    const starts = await Promise.all([
      methods.beginScopedGroupProvisioning(activation),
      methods.beginScopedGroupProvisioning(activation),
    ]);
    expect(starts.sort()).toEqual(['pending', 'started']);
    expect(await methods.getSocialRoom(input.roomId)).toMatchObject({
      state: 'provisioning',
      groupProvisioningStartedAt: expect.any(Date),
    });
    const results = await Promise.all([
      methods.activateScopedSocialRoom(activation),
      methods.activateScopedSocialRoom(activation),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(['already_applied', 'updated']);
    expect(await methods.getSocialRoom(input.roomId)).not.toHaveProperty(
      'groupProvisioningStartedAt',
    );
    expect(await methods.beginScopedGroupProvisioning(activation)).toBe('already_active');
  });

  it('increments a member generation only for a real state transition under concurrency', async () => {
    await methods.reserveSocialIdentity({ userId: 'member', openIMUserId: 'im-member' });
    await methods.activateSocialIdentity({
      userId: 'member',
      openIMUserId: 'im-member',
      provisionedAt: new Date(),
    });
    await methods.reserveSocialRoom({
      roomId: 'versioned-room',
      createdBy: 'owner',
      idempotencyKey: 'version-key',
    });
    await methods.createSocialRoomMember({
      roomId: 'versioned-room',
      userId: 'member',
      openIMUserId: 'im-member',
      role: 'member',
      state: 'invited',
      invitedBy: 'owner',
    });
    expect(
      await methods.getSocialRoomMember({ roomId: 'versioned-room', userId: 'member' }),
    ).toMatchObject({ generation: 1 });
    const args = { roomId: 'versioned-room', userId: 'member', joinedAt: new Date() };
    const results = await Promise.all([
      methods.activateSocialRoomMember(args),
      methods.activateSocialRoomMember(args),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['already_applied', 'updated']);
    expect(await methods.getSocialRoomMember(args)).toMatchObject({
      state: 'active',
      generation: 2,
    });
    expect(await methods.removeSocialRoomMember({ ...args, removedAt: new Date() })).toBe(
      'removed',
    );
    expect(await methods.removeSocialRoomMember({ ...args, removedAt: new Date() })).toBe(
      'already_removed',
    );
    expect(await methods.getSocialRoomMember(args)).toMatchObject({
      state: 'removed',
      generation: 3,
    });
    await mongoose
      .model('SocialRoomMember')
      .updateOne(
        { roomId: 'versioned-room', userId: 'member' },
        { $set: { state: 'invited' }, $unset: { generation: 1 } },
      );
    await methods.activateSocialRoomMember(args);
    expect(await methods.getSocialRoomMember(args)).not.toHaveProperty('generation');
    await methods.removeSocialRoomMember({ ...args, removedAt: new Date() });
    expect(await methods.getSocialRoomMember(args)).not.toHaveProperty('generation');
  });

  it('compares the member generation when changing an admission', async () => {
    await methods.reserveSocialIdentity({ userId: 'member', openIMUserId: 'im-member' });
    await methods.activateSocialIdentity({
      userId: 'member',
      openIMUserId: 'im-member',
      provisionedAt: new Date(),
    });
    await methods.reserveSocialRoom({
      roomId: 'cas-room',
      createdBy: 'owner',
      idempotencyKey: 'cas-key',
      scope: { tenantId: 'tenant-a', kind: 'standalone' },
    });
    await methods.createSocialRoomMember({
      roomId: 'cas-room',
      userId: 'member',
      openIMUserId: 'im-member',
      role: 'member',
      state: 'invited',
      invitedBy: 'owner',
    });
    const activate = {
      roomId: 'cas-room',
      userId: 'member',
      expectedGeneration: 1,
      from: 'invited' as const,
      to: 'active' as const,
      at: new Date(),
    };
    await expect(
      methods.activateSocialRoomMember({
        roomId: 'cas-room',
        userId: 'member',
        joinedAt: new Date(),
      }),
    ).rejects.toThrow('SOCIAL_MEMBER_CAS_REQUIRED');
    await expect(
      methods.removeSocialRoomMember({
        roomId: 'cas-room',
        userId: 'member',
        removedAt: new Date(),
      }),
    ).rejects.toThrow('SOCIAL_MEMBER_CAS_REQUIRED');
    const results = await Promise.all([
      methods.transitionSocialRoomMember(activate),
      methods.transitionSocialRoomMember(activate),
    ]);
    expect(results.sort()).toEqual(['conflict_or_missing', 'updated']);
    await expect(
      methods.transitionSocialRoomMember({ ...activate, from: 'active', to: 'removed' }),
    ).resolves.toBe('conflict_or_missing');
    await expect(
      methods.transitionSocialRoomMember({
        ...activate,
        expectedGeneration: 2,
        from: 'active',
        to: 'removed',
      }),
    ).resolves.toBe('updated');
    expect(await methods.getSocialRoomMember(activate)).toMatchObject({
      state: 'removed',
      generation: 3,
    });
    await expect(
      methods.transitionSocialRoomMember({ ...activate, expectedGeneration: 0 }),
    ).rejects.toThrow('INVALID_SOCIAL_MEMBER_TRANSITION');
  });

  it('keeps an uncertain external membership operation durable and fences stale transitions', async () => {
    await methods.reserveSocialIdentity({ userId: 'sync-member', openIMUserId: 'sync-im' });
    await methods.activateSocialIdentity({
      userId: 'sync-member',
      openIMUserId: 'sync-im',
      provisionedAt: new Date(),
    });
    await methods.reserveSocialRoom({
      roomId: 'sync-room',
      createdBy: 'owner',
      idempotencyKey: 'sync-key',
      scope: { tenantId: 'tenant-a', kind: 'standalone' },
    });
    await mongoose
      .model('SocialRoom')
      .collection.updateOne(
        { roomId: 'sync-room' },
        { $set: { state: 'active', openIMGroupId: 'synthetic-group' } },
      );
    await methods.createSocialRoomMember({
      roomId: 'sync-room',
      userId: 'sync-member',
      openIMUserId: 'sync-im',
      role: 'member',
      state: 'invited',
      invitedBy: 'owner',
    });
    const sync = {
      roomId: 'sync-room',
      userId: 'sync-member',
      operationId: 'operation-1',
      expectedGeneration: 1,
      from: 'invited' as const,
      to: 'active' as const,
      at: new Date(),
    };
    const races = await Promise.all([
      methods.beginSocialRoomMemberSync(sync),
      methods.beginSocialRoomMemberSync({ ...sync, operationId: 'operation-2' }),
    ]);
    expect(races.sort()).toEqual(['conflict_or_missing', 'started']);
    const pending = await methods.getSocialRoomMember(sync);
    expect(pending?.sync?.generation).toBe(1);
    expect(
      await methods.listPendingSocialRoomMemberSync({ roomId: sync.roomId, limit: 10 }),
    ).toMatchObject({ members: [{ userId: sync.userId }], nextCursor: null });
    expect(await methods.transitionSocialRoomMember(sync)).toBe('conflict_or_missing');
    expect(
      await methods.beginSocialRoomMemberSync({
        ...sync,
        operationId: 'remove-attempt',
        to: 'removed',
      }),
    ).toBe('conflict_or_missing');
    expect(await methods.completeSocialRoomMemberSync({ ...sync, operationId: 'stale' })).toBe(
      'conflict_or_missing',
    );
    expect((await methods.getSocialRoomMember(sync))?.sync).toBeDefined();
    const winner = pending?.sync?.operationId;
    if (!winner) throw new Error('missing marker');
    expect(await methods.completeSocialRoomMemberSync({ ...sync, operationId: winner })).toBe(
      'updated',
    );
    expect(await methods.getSocialRoomMember(sync)).toMatchObject({
      state: 'active',
      generation: 2,
    });
    expect((await methods.getSocialRoomMember(sync))?.sync).toBeUndefined();
    expect(
      (await methods.listPendingSocialRoomMemberSync({ roomId: sync.roomId, limit: 10 })).members,
    ).toEqual([]);
    expect(await methods.completeSocialRoomMemberSync({ ...sync, operationId: winner })).toBe(
      'conflict_or_missing',
    );
    const removal = {
      ...sync,
      operationId: 'remove-2',
      expectedGeneration: 2,
      from: 'active' as const,
      to: 'removed' as const,
    };
    expect(await methods.beginSocialRoomMemberSync(removal)).toBe('started');
    expect(await methods.transitionSocialRoomMember(removal)).toBe('conflict_or_missing');
    expect(
      await methods.beginSocialRoomMemberSync({ ...removal, operationId: 'other-remove' }),
    ).toBe('conflict_or_missing');
    expect(await methods.getSocialRoomMember(sync)).toMatchObject({
      state: 'active',
      generation: 2,
      sync: { operationId: 'remove-2' },
    });
    await mongoose
      .model('SocialRoomMember')
      .collection.updateOne({ roomId: sync.roomId, userId: sync.userId }, { $set: { sync: null } });
    await expect(methods.getSocialRoomMember(sync)).rejects.toThrow('INVALID_SOCIAL_MEMBER_SYNC');
  });

  it('lists only active rooms for the current active member', async () => {
    await methods.reserveSocialIdentity({ userId: 'user-a', openIMUserId: 'openim-a' });
    await methods.activateSocialIdentity({
      userId: 'user-a',
      openIMUserId: 'openim-a',
      provisionedAt: new Date(),
    });
    await methods.reserveSocialRoom({
      roomId: 'room-a',
      createdBy: 'user-a',
      idempotencyKey: 'key-a',
      title: 'Active room',
    });
    await methods.bindSocialRoomOpenIMGroup({
      roomId: 'room-a',
      openIMGroupId: 'group-a',
    });
    await methods.activateSocialRoom('room-a');
    await methods.createSocialRoomMember({
      roomId: 'room-a',
      userId: 'user-a',
      openIMUserId: 'openim-a',
      role: 'owner',
      state: 'active',
      invitedBy: 'user-a',
      joinedAt: new Date(),
    });

    await expect(methods.listActiveSocialRooms('user-a')).resolves.toMatchObject([
      { roomId: 'room-a', openIMGroupId: 'group-a', state: 'active' },
    ]);
    await expect(methods.listActiveSocialRooms('user-b')).resolves.toEqual([]);
  });

  it('requires active identity mappings for membership and keeps removed members out of room listings', async () => {
    const provisionedAt = new Date('2026-11-04T00:00:00.000Z');
    await methods.reserveSocialIdentity({
      userId: 'owner-a',
      openIMUserId: 'openim-owner-a',
    });
    await methods.activateSocialIdentity({
      userId: 'owner-a',
      openIMUserId: 'openim-owner-a',
      provisionedAt,
    });
    await methods.reserveSocialIdentity({
      userId: 'member-a',
      openIMUserId: 'openim-member-a',
    });
    await methods.activateSocialIdentity({
      userId: 'member-a',
      openIMUserId: 'openim-member-a',
      provisionedAt,
    });
    await methods.reserveSocialIdentity({
      userId: 'pending-a',
      openIMUserId: 'openim-pending-a',
    });
    await methods.reserveSocialRoom({
      roomId: 'room-members',
      createdBy: 'owner-a',
      idempotencyKey: 'create-room-members',
      title: 'Members',
    });
    await methods.bindSocialRoomOpenIMGroup({
      roomId: 'room-members',
      openIMGroupId: 'openim-group-members',
    });
    await methods.activateSocialRoom('room-members');

    await expect(
      methods.createSocialRoomMember({
        roomId: 'room-members',
        userId: 'pending-a',
        openIMUserId: 'openim-pending-a',
        role: 'member',
        state: 'invited',
        invitedBy: 'owner-a',
      }),
    ).resolves.toEqual({ status: 'identity_not_active' });

    const owner = {
      roomId: 'room-members',
      userId: 'owner-a',
      openIMUserId: 'openim-owner-a',
      tenantId: 'company-one',
      role: 'owner' as const,
      state: 'active' as const,
      invitedBy: 'owner-a',
      joinedAt: provisionedAt,
    };
    await expect(methods.createSocialRoomMember(owner)).resolves.toMatchObject({
      status: 'created',
    });
    await expect(methods.getSocialRoom('room-members')).resolves.toMatchObject({
      roomId: 'room-members',
      openIMGroupId: 'openim-group-members',
      state: 'active',
    });
    await expect(
      methods.getSocialRoomMember({
        roomId: 'room-members',
        userId: 'owner-a',
      }),
    ).resolves.toMatchObject({ role: 'owner', state: 'active' });
    await expect(
      methods.removeSocialRoomMember({
        roomId: 'room-members',
        userId: 'owner-a',
        removedAt: provisionedAt,
      }),
    ).resolves.toBe('owner');

    const member = {
      roomId: 'room-members',
      userId: 'member-a',
      openIMUserId: 'openim-member-a',
      tenantId: 'company-two',
      role: 'member' as const,
      state: 'invited' as const,
      invitedBy: 'owner-a',
    };
    await expect(methods.createSocialRoomMember(member)).resolves.toMatchObject({
      status: 'created',
    });
    await expect(methods.createSocialRoomMember(member)).resolves.toMatchObject({
      status: 'existing',
    });
    await expect(
      methods.activateSocialRoomMember({
        roomId: 'room-members',
        userId: 'member-a',
        joinedAt: provisionedAt,
      }),
    ).resolves.toMatchObject({
      status: 'updated',
      record: { state: 'active', joinedAt: provisionedAt },
    });
    await expect(
      methods.activateSocialRoomMember({
        roomId: 'room-members',
        userId: 'member-a',
        joinedAt: provisionedAt,
      }),
    ).resolves.toMatchObject({
      status: 'already_applied',
      record: { state: 'active' },
    });
    await expect(
      methods.createSocialRoomMember({
        ...member,
        tenantId: 'different-company',
      }),
    ).resolves.toEqual({ status: 'conflict' });
    await expect(
      methods.listSocialRoomMembers({ roomId: 'room-members', limit: 1 }),
    ).resolves.toMatchObject({
      members: [{ userId: 'owner-a' }],
      nextCursor: expect.any(String),
    });

    await expect(
      methods.removeSocialRoomMember({
        roomId: 'room-members',
        userId: 'member-a',
        removedAt: provisionedAt,
      }),
    ).resolves.toBe('removed');
    await expect(
      methods.removeSocialRoomMember({
        roomId: 'room-members',
        userId: 'member-a',
        removedAt: provisionedAt,
      }),
    ).resolves.toBe('already_removed');
    await expect(
      methods.listSocialRoomMembers({ roomId: 'room-members', limit: 10 }),
    ).resolves.toMatchObject({
      members: [{ userId: 'owner-a' }],
      nextCursor: null,
    });
  });
});
