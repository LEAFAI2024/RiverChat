import type { SocialMethods } from '@librechat/data-schemas';
import type { OpenIMClient } from './openim';
import { ensureSocialIdentity } from './session';

export class SocialMemberError extends Error {
  constructor(
    readonly code:
      | 'SOCIAL_ROOM_NOT_FOUND'
      | 'SOCIAL_ROOM_ACCESS_DENIED'
      | 'SOCIAL_MEMBER_NOT_FOUND'
      | 'SOCIAL_MEMBER_CONFLICT'
      | 'SOCIAL_PROFILE_INCOMPLETE'
      | 'SOCIAL_SCOPED_INVITES_NOT_AVAILABLE'
      | 'SOCIAL_MEMBER_INVITE_FAILED',
  ) {
    super(code);
    this.name = 'SocialMemberError';
  }
}

export type SocialUserProfile = { name?: string; avatar?: string };

type SocialMemberMethods = Pick<
  SocialMethods,
  | 'getSocialRoom'
  | 'getSocialRoomMember'
  | 'getSocialIdentity'
  | 'reserveSocialIdentity'
  | 'activateSocialIdentity'
  | 'createSocialRoomMember'
  | 'activateSocialRoomMember'
>;

export async function inviteSocialRoomMembers(input: {
  roomId: string;
  actorUserId: string;
  invitedUserIds: string[];
  getUserProfile: (userId: string) => Promise<SocialUserProfile | null>;
  db: SocialMemberMethods;
  openIM: OpenIMClient;
}): Promise<{ invitedUserIds: string[] }> {
  const room = await input.db.getSocialRoom(input.roomId);
  const actorMember = await input.db.getSocialRoomMember({
    roomId: input.roomId,
    userId: input.actorUserId,
  });
  if (!room || room.state !== 'active' || !room.openIMGroupId) {
    throw new SocialMemberError('SOCIAL_ROOM_NOT_FOUND');
  }
  // Scoped invitation requires a separate CAS and cross-service recovery path.
  if (room.scope != null) throw new SocialMemberError('SOCIAL_SCOPED_INVITES_NOT_AVAILABLE');
  if (
    !actorMember ||
    actorMember.state !== 'active' ||
    actorMember.sync != null ||
    actorMember.role !== 'owner'
  ) {
    throw new SocialMemberError('SOCIAL_ROOM_ACCESS_DENIED');
  }

  const invitedUserIds = [...new Set(input.invitedUserIds)].filter(
    (userId) => userId !== input.actorUserId,
  );
  if (invitedUserIds.length !== input.invitedUserIds.length || invitedUserIds.length > 50) {
    throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
  }
  const profiles = await Promise.all(invitedUserIds.map((userId) => input.getUserProfile(userId)));
  const verifiedProfiles = profiles.map((profile) => {
    if (!profile) {
      throw new SocialMemberError('SOCIAL_MEMBER_NOT_FOUND');
    }
    const nickname = profile.name?.trim();
    if (!nickname) {
      throw new SocialMemberError('SOCIAL_PROFILE_INCOMPLETE');
    }
    return { nickname, faceURL: profile.avatar ?? '' };
  });
  const identities = await Promise.all(
    invitedUserIds.map((userId, index) =>
      ensureSocialIdentity({
        userId,
        nickname: verifiedProfiles[index].nickname,
        faceURL: verifiedProfiles[index].faceURL,
        db: input.db,
        openIM: input.openIM,
      }),
    ),
  );

  const pendingUserIds: string[] = [];
  const pendingOpenIMUserIds: string[] = [];
  const currentMembers = await Promise.all(
    invitedUserIds.map((userId) => input.db.getSocialRoomMember({ roomId: input.roomId, userId })),
  );
  const pendingMemberCreates: Array<ReturnType<SocialMethods['createSocialRoomMember']>> = [];
  for (let index = 0; index < invitedUserIds.length; index += 1) {
    const userId = invitedUserIds[index];
    const identity = identities[index];
    const current = currentMembers[index];
    if (current?.sync != null) throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
    if (current?.state === 'active') {
      continue;
    }
    if (current?.state === 'removed') {
      throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
    }
    pendingUserIds.push(userId);
    pendingOpenIMUserIds.push(identity.openIMUserId);
    pendingMemberCreates.push(
      input.db.createSocialRoomMember({
        roomId: input.roomId,
        userId,
        openIMUserId: identity.openIMUserId,
        role: 'member',
        state: 'invited',
        invitedBy: input.actorUserId,
      }),
    );
  }
  const createdMembers = await Promise.all(pendingMemberCreates);
  if (
    createdMembers.some((member) => member.status !== 'created' && member.status !== 'existing')
  ) {
    throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
  }

  if (pendingOpenIMUserIds.length === 0) {
    return { invitedUserIds: [] };
  }
  await input.openIM.inviteGroupMembers({
    groupID: room.openIMGroupId,
    userIDs: pendingOpenIMUserIds,
  });

  const activated = await Promise.all(
    pendingUserIds.map((userId) =>
      input.db.activateSocialRoomMember({
        roomId: input.roomId,
        userId,
        joinedAt: new Date(),
      }),
    ),
  );
  if (
    activated.some((result) => result.status !== 'updated' && result.status !== 'already_applied')
  ) {
    throw new SocialMemberError('SOCIAL_MEMBER_INVITE_FAILED');
  }
  return { invitedUserIds: pendingUserIds };
}
