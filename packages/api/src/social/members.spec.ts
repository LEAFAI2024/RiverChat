import type { SocialMethods } from '@librechat/data-schemas';
import type { OpenIMClient } from './openim';
import { inviteSocialRoomMembers, SocialMemberError } from './members';

function setup() {
  const db: Pick<
    SocialMethods,
    | 'getSocialRoom'
    | 'getSocialRoomMember'
    | 'getSocialIdentity'
    | 'reserveSocialIdentity'
    | 'activateSocialIdentity'
    | 'createSocialRoomMember'
    | 'activateSocialRoomMember'
  > = {
    getSocialRoom: jest.fn().mockResolvedValue({
      roomId: 'rc_room',
      openIMGroupId: 'rcg_group',
      createdBy: 'owner-user',
      idempotencyKey: 'create-room',
      state: 'active',
      title: 'Shared chat',
    }),
    getSocialRoomMember: jest.fn().mockImplementation(async ({ userId }) =>
      userId === 'owner-user'
        ? {
            roomId: 'rc_room',
            userId,
            openIMUserId: 'rc_owner',
            role: 'owner',
            state: 'active',
            invitedBy: userId,
          }
        : null,
    ),
    getSocialIdentity: jest.fn().mockResolvedValue(null),
    reserveSocialIdentity: jest.fn().mockResolvedValue({
      status: 'created',
      identity: {
        userId: 'invitee',
        openIMUserId: 'rc_invitee',
        state: 'provisioning',
      },
    }),
    activateSocialIdentity: jest.fn().mockResolvedValue({
      status: 'updated',
      record: {
        userId: 'invitee',
        openIMUserId: 'rc_invitee',
        state: 'active',
      },
    }),
    createSocialRoomMember: jest.fn().mockResolvedValue({
      status: 'created',
      member: {
        roomId: 'rc_room',
        userId: 'invitee',
        openIMUserId: 'rc_invitee',
        role: 'member',
        state: 'invited',
        invitedBy: 'owner-user',
      },
    }),
    activateSocialRoomMember: jest.fn().mockResolvedValue({
      status: 'updated',
      record: {
        roomId: 'rc_room',
        userId: 'invitee',
        openIMUserId: 'rc_invitee',
        role: 'member',
        state: 'active',
        invitedBy: 'owner-user',
      },
    }),
  };
  const openIM: OpenIMClient = {
    apiAddr: 'https://chat.test/api',
    wsAddr: 'wss://chat.test/msg_gateway',
    ensureUser: jest.fn().mockResolvedValue(undefined),
    issueUserToken: jest.fn().mockResolvedValue({ token: 'unused', expireTimeSeconds: 600 }),
    requestForceLogout: jest.fn(),
    ensureGroup: jest.fn(),
    inviteGroupMembers: jest.fn().mockResolvedValue(undefined),
  };
  return { db, openIM };
}

describe('RiverChat Social room member invitations', () => {
  it('does not report a pending removal as an already active invitee', async () => {
    const { db, openIM } = setup();
    (db.getSocialRoomMember as jest.Mock).mockImplementation(async ({ userId }) => ({
      roomId: 'rc_room',
      userId,
      openIMUserId: userId === 'owner-user' ? 'rc_owner' : 'rc_invitee',
      role: userId === 'owner-user' ? 'owner' : 'member',
      state: 'active',
      invitedBy: 'owner-user',
      ...(userId === 'invitee'
        ? {
            sync: {
              operationId: 'pending',
              from: 'active',
              to: 'removed',
              generation: 1,
              startedAt: new Date(),
            },
          }
        : {}),
    }));
    await expect(
      inviteSocialRoomMembers({
        roomId: 'rc_room',
        actorUserId: 'owner-user',
        invitedUserIds: ['invitee'],
        getUserProfile: async () => ({ name: 'Synthetic' }),
        db,
        openIM,
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_MEMBER_CONFLICT' });
    expect(openIM.inviteGroupMembers).not.toHaveBeenCalled();
  });
  it('does not call OpenIM for scoped invitations until the CAS and recovery path is available', async () => {
    const { db, openIM } = setup();
    (db.getSocialRoom as jest.Mock).mockResolvedValue({
      roomId: 'rc_room',
      openIMGroupId: 'rcg_group',
      createdBy: 'owner-user',
      state: 'active',
      scope: { kind: 'standalone', tenantId: 'tenant-a' },
      scopeRevision: 1,
    });
    await expect(
      inviteSocialRoomMembers({
        roomId: 'rc_room',
        actorUserId: 'owner-user',
        invitedUserIds: ['invitee'],
        getUserProfile: jest.fn(),
        db,
        openIM,
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_SCOPED_INVITES_NOT_AVAILABLE' });
    expect(openIM.inviteGroupMembers).not.toHaveBeenCalled();
    expect(db.createSocialRoomMember).not.toHaveBeenCalled();
  });
  it('authorizes only the room owner and provisions target membership through RiverChat', async () => {
    const { db, openIM } = setup();
    const result = await inviteSocialRoomMembers({
      roomId: 'rc_room',
      actorUserId: 'owner-user',
      invitedUserIds: ['invitee'],
      getUserProfile: jest.fn().mockResolvedValue({ name: 'Invitee' }),
      db,
      openIM,
    });

    expect(result).toEqual({
      status: 'complete',
      invitedUserIds: ['invitee'],
      alreadyMemberUserIds: [],
      pendingUserIds: [],
    });
    expect(openIM.inviteGroupMembers).toHaveBeenCalledWith({
      groupID: 'rcg_group',
      userIDs: ['rc_invitee'],
    });
    expect(db.createSocialRoomMember).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'invitee',
        openIMUserId: 'rc_invitee',
        state: 'invited',
        invitedBy: 'owner-user',
      }),
    );
    expect(db.activateSocialRoomMember).toHaveBeenCalledWith(
      expect.objectContaining({
        roomId: 'rc_room',
        userId: 'invitee',
        joinedAt: expect.any(Date),
      }),
    );
  });

  it('refuses a member invitation from a non-owner before resolving target profiles', async () => {
    const { db, openIM } = setup();
    (db.getSocialRoomMember as jest.Mock).mockResolvedValue(null);
    const getUserProfile = jest.fn();

    await expect(
      inviteSocialRoomMembers({
        roomId: 'rc_room',
        actorUserId: 'other-user',
        invitedUserIds: ['invitee'],
        getUserProfile,
        db,
        openIM,
      }),
    ).rejects.toBeInstanceOf(SocialMemberError);
    expect(getUserProfile).not.toHaveBeenCalled();
    expect(openIM.inviteGroupMembers).not.toHaveBeenCalled();
  });

  it('does not provision an invitee when the tenant-scoped profile lookup finds no eligible user', async () => {
    const { db, openIM } = setup();
    const getUserProfile = jest.fn().mockResolvedValue(null);

    await expect(
      inviteSocialRoomMembers({
        roomId: 'rc_room',
        actorUserId: 'owner-user',
        invitedUserIds: ['other-tenant-user'],
        getUserProfile,
        db,
        openIM,
      }),
    ).rejects.toMatchObject({ code: 'SOCIAL_MEMBER_NOT_FOUND' });
    expect(db.reserveSocialIdentity).not.toHaveBeenCalled();
    expect(db.createSocialRoomMember).not.toHaveBeenCalled();
    expect(openIM.inviteGroupMembers).not.toHaveBeenCalled();
  });

  it('does not activate members when OpenIM rejects the invitation', async () => {
    const { db, openIM } = setup();
    (openIM.inviteGroupMembers as jest.Mock).mockRejectedValue(new Error('upstream failure'));

    await expect(
      inviteSocialRoomMembers({
        roomId: 'rc_room',
        actorUserId: 'owner-user',
        invitedUserIds: ['invitee'],
        getUserProfile: jest.fn().mockResolvedValue({ name: 'Invitee' }),
        db,
        openIM,
      }),
    ).rejects.toThrow('upstream failure');
    expect(db.activateSocialRoomMember).not.toHaveBeenCalled();
  });
});
