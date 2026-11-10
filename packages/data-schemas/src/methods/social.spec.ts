import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { SocialMethods } from './social';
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

  it('requires current tenant and a nonblank LEAF identity for Hub seed binding', async () => {
    const id = new mongoose.Types.ObjectId();
    const input = { userId: id.toHexString(), tenantId: 'tenant-a', openIMUserId: 'openim-a' };
    await methods.reserveSocialIdentity(input);
    await methods.activateSocialIdentity({ ...input, provisionedAt: new Date() });
    await expect(methods.getActiveSocialIdentityForHubSeed(input)).rejects.toThrow(
      'SOCIAL_HUB_SEED_SYSTEM_SCOPE_UNAVAILABLE',
    );
    const users = mongoose.connection.collection('users');
    await users.insertOne({
      _id: id,
      tenantId: 'tenant-a',
      provider: 'leaf',
      idOnTheSource: 'leaf-id',
    });
    try {
      const scoped = createSocialMethods(mongoose, { runAsSystem: (fn) => fn() });
      await expect(scoped.getActiveSocialIdentityForHubSeed(input)).resolves.toMatchObject({
        userId: input.userId,
        openIMUserId: input.openIMUserId,
        state: 'active',
      });
      await expect(
        scoped.getActiveSocialIdentityForHubSeed({ ...input, tenantId: 'tenant-b' }),
      ).resolves.toBeNull();
      await users.updateOne({ _id: id }, { $set: { idOnTheSource: '   ' } });
      await expect(scoped.getActiveSocialIdentityForHubSeed(input)).resolves.toBeNull();
      await users.updateOne({ _id: id }, { $set: { provider: 'local', idOnTheSource: 'leaf-id' } });
      await expect(scoped.getActiveSocialIdentityForHubSeed(input)).resolves.toBeNull();
    } finally {
      await users.deleteOne({ _id: id });
    }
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
      methods.reserveSocialRoom(input),
    ]);
    expect([first.status, concurrent.status].sort()).toEqual(['created', 'existing']);
    expect(await mongoose.model('SocialRoom').countDocuments()).toBe(1);
    await expect(
      methods.reserveSocialRoom({ ...input, title: 'Different request' }),
    ).resolves.toEqual({ status: 'conflict' });
    await expect(
      methods.reserveSocialRoom({ ...input, roomId: 'different-room-id' }),
    ).resolves.toEqual({ status: 'conflict' });

    await expect(
      methods.bindSocialRoomOpenIMGroup({
        roomId: input.roomId,
        openIMGroupId: 'openim-group-a',
      }),
    ).resolves.toMatchObject({
      status: 'updated',
      record: { state: 'provisioning' },
    });
    await expect(
      methods.bindSocialRoomOpenIMGroup({
        roomId: input.roomId,
        openIMGroupId: 'openim-group-a',
      }),
    ).resolves.toMatchObject({ status: 'already_applied' });
    await expect(
      methods.bindSocialRoomOpenIMGroup({
        roomId: input.roomId,
        openIMGroupId: 'openim-group-b',
      }),
    ).resolves.toEqual({ status: 'conflict' });
    await expect(methods.activateSocialRoom(input.roomId)).resolves.toMatchObject({
      status: 'updated',
      record: { state: 'active', openIMGroupId: 'openim-group-a' },
    });
    await expect(methods.activateSocialRoom(input.roomId)).resolves.toMatchObject({
      status: 'already_applied',
    });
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
