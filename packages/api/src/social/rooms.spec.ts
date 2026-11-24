import type { SocialMethods } from '@librechat/data-schemas';
import type { OpenIMClient } from './openim';
import { createSocialRoom, SocialRoomError } from './rooms';

const scope = { tenantId: 'tenant-a', kind: 'standalone' } as const;

function setup() {
  const room = {
    roomId: 'rc_room',
    openIMGroupId: undefined as string | undefined,
    createdBy: 'river-user',
    idempotencyKey: 'request-key',
    scope,
    scopeRevision: 1,
    sourceConversationId: 'conversation-a',
    state: 'provisioning' as const,
    title: 'Shared discussion',
  };
  const db: Pick<
    SocialMethods,
    | 'getSocialIdentity'
    | 'reserveSocialRoom'
    | 'bindSocialRoomOpenIMGroup'
    | 'beginScopedGroupProvisioning'
    | 'activateScopedSocialRoom'
    | 'createSocialRoomMember'
  > = {
    getSocialIdentity: jest.fn().mockResolvedValue({
      userId: 'river-user',
      openIMUserId: 'rc_owner',
      state: 'active',
    }),
    reserveSocialRoom: jest.fn().mockResolvedValue({ status: 'created', room }),
    bindSocialRoomOpenIMGroup: jest.fn().mockImplementation(async (input) => {
      room.openIMGroupId = input.openIMGroupId;
      return { status: 'updated', record: room };
    }),
    beginScopedGroupProvisioning: jest.fn().mockResolvedValue('started'),
    activateScopedSocialRoom: jest.fn().mockImplementation(async () => ({
      status: 'updated',
      record: { ...room, state: 'active' },
    })),
    createSocialRoomMember: jest.fn().mockResolvedValue({
      status: 'created',
      member: {
        roomId: 'rc_room',
        userId: 'river-user',
        openIMUserId: 'rc_owner',
        role: 'owner',
        state: 'active',
        invitedBy: 'river-user',
      },
    }),
  };
  const openIM: OpenIMClient = {
    apiAddr: 'https://chat.test/api',
    wsAddr: 'wss://chat.test/msg_gateway',
    ensureUser: jest.fn().mockResolvedValue(undefined),
    issueUserToken: jest.fn().mockResolvedValue({ token: 'unused', expireTimeSeconds: 600 }),
    requestForceLogout: jest.fn(),
    ensureGroup: jest.fn().mockImplementation(async (input) => ({
      groupID: input.groupID,
      groupName: input.groupName,
    })),
    inviteGroupMembers: jest.fn().mockResolvedValue(undefined),
  };
  return { db, openIM, room };
}

describe('RiverChat Social room provisioning', () => {
  it('provisions a LEAF group room with the exact validated community scope', async () => {
    const { db, openIM, room } = setup();
    const leafScope = { kind: 'leaf_group' as const, tenantId: 'tenant-a', groupId: 'group-99' };
    (db.reserveSocialRoom as jest.Mock).mockResolvedValue({
      status: 'created',
      room: { ...room, scope: leafScope },
    });
    await createSocialRoom({
      userId: 'river-user',
      title: 'Room',
      idempotencyKey: 'request-key',
      scope: leafScope,
      authorizeScope: async () => true,
      withProjectMembershipLock: async (_membership, operation) => operation(true),
      db,
      openIM,
    });
    expect(db.reserveSocialRoom).toHaveBeenCalledWith(
      expect.objectContaining({ scope: leafScope }),
    );
    expect(db.activateScopedSocialRoom).toHaveBeenCalledWith(
      expect.objectContaining({ scope: leafScope }),
    );
  });
  it('creates a fresh OpenIM group linked to the owned private chat without copying its messages', async () => {
    const { db, openIM } = setup();

    const result = await createSocialRoom({
      userId: 'river-user',
      title: 'Shared discussion',
      idempotencyKey: 'request-key',
      scope,
      authorizeScope: async () => true,
      sourceConversationId: 'conversation-a',
      db,
      openIM,
    });

    expect(result).toMatchObject({
      status: 'created',
      roomId: 'rc_room',
      openIMGroupId: expect.stringMatching(/^rcg_[a-f0-9]{32}$/),
      title: 'Shared discussion',
      sourceConversationId: 'conversation-a',
    });
    expect(db.reserveSocialRoom).toHaveBeenCalledWith({
      roomId: expect.stringMatching(/^rc_[a-f0-9]{32}$/),
      createdBy: 'river-user',
      idempotencyKey: 'request-key',
      scope,
      title: 'Shared discussion',
      sourceConversationId: 'conversation-a',
    });
    expect(openIM.ensureGroup).toHaveBeenCalledWith({
      groupID: result.openIMGroupId,
      groupName: 'Shared discussion',
      ownerUserID: 'rc_owner',
    });
    expect(db.createSocialRoomMember).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'owner', state: 'active' }),
    );
    expect(db.activateScopedSocialRoom).toHaveBeenCalledWith({
      roomId: 'rc_room',
      createdBy: 'river-user',
      openIMGroupId: result.openIMGroupId,
      scope,
      scopeRevision: 1,
    });
  });

  it('does not activate a room if OpenIM group creation fails', async () => {
    const { db, openIM } = setup();
    (openIM.ensureGroup as jest.Mock).mockRejectedValue(new Error('upstream failure'));

    await expect(
      createSocialRoom({
        userId: 'river-user',
        title: 'Shared discussion',
        idempotencyKey: 'request-key',
        scope,
        authorizeScope: async () => true,
        sourceConversationId: 'conversation-a',
        db,
        openIM,
      }),
    ).rejects.toThrow('upstream failure');
    expect(db.activateScopedSocialRoom).not.toHaveBeenCalled();
  });

  it('refuses a legacy or mismatched reservation before creating an OpenIM group', async () => {
    const { db, openIM, room } = setup();
    (db.reserveSocialRoom as jest.Mock).mockResolvedValue({
      status: 'existing',
      room: { ...room, scope: { kind: 'standalone', tenantId: 'other' } },
    });
    await expect(
      createSocialRoom({
        userId: 'river-user',
        title: 'Room',
        idempotencyKey: 'request-key',
        scope,
        authorizeScope: async () => true,
        db,
        openIM,
      }),
    ).rejects.toBeInstanceOf(SocialRoomError);
    expect(openIM.ensureGroup).not.toHaveBeenCalled();
    expect(db.bindSocialRoomOpenIMGroup).not.toHaveBeenCalled();
  });

  it('fails when the creator has no active Social identity', async () => {
    const { db, openIM } = setup();
    (db.getSocialIdentity as jest.Mock).mockResolvedValue(null);

    await expect(
      createSocialRoom({
        userId: 'river-user',
        title: 'Shared discussion',
        idempotencyKey: 'request-key',
        scope,
        authorizeScope: async () => true,
        db,
        openIM,
      }),
    ).rejects.toBeInstanceOf(SocialRoomError);
    expect(db.reserveSocialRoom).not.toHaveBeenCalled();
  });

  it('stops before OpenIM if scope permission is revoked during provisioning', async () => {
    const { db, openIM } = setup();
    const authorizeScope = jest.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(
      createSocialRoom({
        userId: 'river-user',
        title: 'Room',
        idempotencyKey: 'request-key',
        scope,
        authorizeScope,
        db,
        openIM,
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SCOPE_REVOKED' });
    expect(openIM.ensureGroup).not.toHaveBeenCalled();
    expect(db.activateScopedSocialRoom).not.toHaveBeenCalled();
  });

  it('does not activate a room if permission is revoked during OpenIM creation', async () => {
    const { db, openIM } = setup();
    const authorizeScope = jest
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await expect(
      createSocialRoom({
        userId: 'river-user',
        title: 'Room',
        idempotencyKey: 'request-key',
        scope,
        authorizeScope,
        db,
        openIM,
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SCOPE_REVOKED' });
    expect(openIM.ensureGroup).toHaveBeenCalledTimes(1);
    expect(db.createSocialRoomMember).not.toHaveBeenCalled();
    expect(db.activateScopedSocialRoom).not.toHaveBeenCalled();
  });

  it('does not retry an OpenIM operation whose outcome is still pending reconciliation', async () => {
    const { db, openIM } = setup();
    (db.beginScopedGroupProvisioning as jest.Mock).mockResolvedValue('pending');
    await expect(
      createSocialRoom({
        userId: 'river-user',
        title: 'Room',
        idempotencyKey: 'request-key',
        scope,
        authorizeScope: async () => true,
        db,
        openIM,
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_ROOM_RECONCILIATION_REQUIRED' });
    expect(openIM.ensureGroup).not.toHaveBeenCalled();
    expect(db.activateScopedSocialRoom).not.toHaveBeenCalled();
  });

  it('does not resend an older provisioning record even when it has no marker', async () => {
    const { db, openIM, room } = setup();
    (db.reserveSocialRoom as jest.Mock).mockResolvedValue({ status: 'existing', room });
    await expect(
      createSocialRoom({
        userId: 'river-user',
        title: 'Room',
        idempotencyKey: 'request-key',
        scope,
        authorizeScope: async () => true,
        db,
        openIM,
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_ROOM_RECONCILIATION_REQUIRED' });
    expect(db.beginScopedGroupProvisioning).not.toHaveBeenCalled();
    expect(openIM.ensureGroup).not.toHaveBeenCalled();
  });
});
