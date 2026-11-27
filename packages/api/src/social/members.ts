import { randomUUID } from 'node:crypto';
import type { SocialMethods, SocialRoomMemberRecord } from '@librechat/data-schemas';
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

export type ScopedRoomInviteScope = {
  tenantId: string;
  groupId: string;
  openIMGroupId: string;
};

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

type ScopedSocialMemberMethods = SocialMemberMethods &
  Pick<
    SocialMethods,
    | 'beginSocialRoomMemberSync'
    | 'completeSocialRoomMemberSync'
    | 'abortSocialRoomMemberSync'
    | 'supersedeSocialRoomMemberInviteForRevocation'
    | 'reinviteSocialRoomMember'
  >;

function hasScopedMemberSyncMethods(
  db: SocialMemberMethods &
    Partial<
      Pick<
        SocialMethods,
        | 'beginSocialRoomMemberSync'
        | 'completeSocialRoomMemberSync'
        | 'abortSocialRoomMemberSync'
        | 'supersedeSocialRoomMemberInviteForRevocation'
        | 'reinviteSocialRoomMember'
      >
    >,
): db is ScopedSocialMemberMethods {
  return (
    typeof db.beginSocialRoomMemberSync === 'function' &&
    typeof db.completeSocialRoomMemberSync === 'function' &&
    typeof db.abortSocialRoomMemberSync === 'function' &&
    typeof db.supersedeSocialRoomMemberInviteForRevocation === 'function' &&
    typeof db.reinviteSocialRoomMember === 'function'
  );
}

export type SocialMemberInviteResult = {
  status: 'complete' | 'pending';
  invitedUserIds: string[];
  alreadyMemberUserIds: string[];
  pendingUserIds: string[];
};

type ScopedMemberSync = {
  roomId: string;
  userId: string;
  openIMUserId: string;
  operationId: string;
  expectedGeneration: number;
};

function isInviteActivationSync(member: SocialRoomMemberRecord): boolean {
  return (
    member.state === 'invited' &&
    member.sync?.from === 'invited' &&
    member.sync.to === 'active' &&
    member.sync.generation === member.generation &&
    member.sync.operationId.trim() !== ''
  );
}

export async function inviteSocialRoomMembers(input: {
  roomId: string;
  actorUserId: string;
  invitedUserIds: string[];
  getUserProfile: (
    userId: string,
    scope?: Pick<ScopedRoomInviteScope, 'tenantId'>,
  ) => Promise<SocialUserProfile | null>;
  /** Live tenant/project check. Required for LEAF project rooms. */
  verifyInvitees?: (userIds: string[], scope: ScopedRoomInviteScope) => Promise<boolean>;
  /** Rechecks the current member's project/session access before remote changes. */
  revalidateRoomAccess?: (scope: ScopedRoomInviteScope) => Promise<boolean>;
  /** Serializes an OpenIM invitation with LEAF membership revocation/restoration. */
  withProjectMembershipLock?: <T>(
    riverUserId: string,
    scope: ScopedRoomInviteScope,
    operation: (active: boolean) => Promise<T>,
  ) => Promise<T>;
  db: SocialMemberMethods;
  openIM: OpenIMClient;
}): Promise<SocialMemberInviteResult> {
  const room = await input.db.getSocialRoom(input.roomId);
  const actorMember = await input.db.getSocialRoomMember({
    roomId: input.roomId,
    userId: input.actorUserId,
  });
  if (!room || room.state !== 'active' || !room.openIMGroupId) {
    throw new SocialMemberError('SOCIAL_ROOM_NOT_FOUND');
  }
  const scope = room.scope;
  const scoped = scope?.kind === 'leaf_group';
  if (scope != null && !scoped) throw new SocialMemberError('SOCIAL_SCOPED_INVITES_NOT_AVAILABLE');
  const verifyInvitees = input.verifyInvitees;
  const revalidateRoomAccess = input.revalidateRoomAccess;
  if (
    scoped &&
    (!verifyInvitees ||
      !revalidateRoomAccess ||
      !input.withProjectMembershipLock ||
      !input.openIM.getGroupMember ||
      !input.openIM.requestRemoveGroupMember ||
      !hasScopedMemberSyncMethods(input.db))
  ) {
    throw new SocialMemberError('SOCIAL_SCOPED_INVITES_NOT_AVAILABLE');
  }
  if (
    !actorMember ||
    actorMember.state !== 'active' ||
    actorMember.sync != null ||
    (actorMember.role !== 'owner' && actorMember.role !== 'member')
  ) {
    throw new SocialMemberError('SOCIAL_ROOM_ACCESS_DENIED');
  }

  const invitedUserIds = [...new Set(input.invitedUserIds)].filter(
    (userId) => userId !== input.actorUserId,
  );
  if (invitedUserIds.length !== input.invitedUserIds.length || invitedUserIds.length > 50) {
    throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
  }
  if (
    scoped &&
    (await verifyInvitees!(invitedUserIds, {
      tenantId: scope.tenantId,
      groupId: scope.groupId,
      openIMGroupId: room.openIMGroupId,
    })) !== true
  ) {
    throw new SocialMemberError('SOCIAL_MEMBER_NOT_FOUND');
  }

  const profiles = await Promise.all(
    invitedUserIds.map((userId) =>
      input.getUserProfile(userId, scoped ? { tenantId: scope.tenantId } : undefined),
    ),
  );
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

  if (scoped) {
    if (!hasScopedMemberSyncMethods(input.db))
      throw new SocialMemberError('SOCIAL_SCOPED_INVITES_NOT_AVAILABLE');
    return inviteScopedMembers({
      roomId: room.roomId,
      scope: {
        tenantId: scope.tenantId,
        groupId: scope.groupId,
        openIMGroupId: room.openIMGroupId,
      },
      tenantId: scope.tenantId,
      actorUserId: input.actorUserId,
      userIds: invitedUserIds,
      openIMUserIds: identities.map((identity) => identity.openIMUserId),
      db: input.db,
      openIM: input.openIM,
      verifyInvitees: verifyInvitees!,
      revalidateRoomAccess: revalidateRoomAccess!,
      withProjectMembershipLock: input.withProjectMembershipLock!,
    });
  }

  const pendingUserIds: string[] = [];
  const alreadyMemberUserIds: string[] = [];
  const pendingOpenIMUserIds: string[] = [];
  const currentMembers = await Promise.all(
    invitedUserIds.map((userId) => input.db.getSocialRoomMember({ roomId: room.roomId, userId })),
  );
  const pendingMemberCreates: Array<ReturnType<SocialMethods['createSocialRoomMember']>> = [];
  for (let index = 0; index < invitedUserIds.length; index += 1) {
    const userId = invitedUserIds[index];
    const identity = identities[index];
    const current = currentMembers[index];
    if (current?.sync != null) throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
    if (current?.state === 'active') {
      alreadyMemberUserIds.push(userId);
      continue;
    }
    if (current?.state === 'removed') throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
    pendingUserIds.push(userId);
    pendingOpenIMUserIds.push(identity.openIMUserId);
    pendingMemberCreates.push(
      input.db.createSocialRoomMember({
        roomId: room.roomId,
        userId,
        openIMUserId: identity.openIMUserId,
        role: 'member',
        state: 'invited',
        invitedBy: input.actorUserId,
      }),
    );
  }
  const createdMembers = await Promise.all(pendingMemberCreates);
  if (createdMembers.some((member) => member.status !== 'created' && member.status !== 'existing'))
    throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');

  if (pendingOpenIMUserIds.length === 0) {
    return { status: 'complete', invitedUserIds: [], alreadyMemberUserIds, pendingUserIds: [] };
  }
  await input.openIM.inviteGroupMembers({
    groupID: room.openIMGroupId,
    userIDs: pendingOpenIMUserIds,
  });
  const activated = await Promise.all(
    pendingUserIds.map((userId) =>
      input.db.activateSocialRoomMember({
        roomId: room.roomId,
        userId,
        joinedAt: new Date(),
      }),
    ),
  );
  if (
    activated.some((result) => result.status !== 'updated' && result.status !== 'already_applied')
  )
    throw new SocialMemberError('SOCIAL_MEMBER_INVITE_FAILED');
  return {
    status: 'complete',
    invitedUserIds: pendingUserIds,
    alreadyMemberUserIds,
    pendingUserIds: [],
  };
}

async function inviteScopedMembers(input: {
  roomId: string;
  scope: ScopedRoomInviteScope;
  tenantId: string;
  actorUserId: string;
  userIds: string[];
  openIMUserIds: string[];
  db: ScopedSocialMemberMethods;
  openIM: OpenIMClient;
  verifyInvitees: (userIds: string[], scope: ScopedRoomInviteScope) => Promise<boolean>;
  revalidateRoomAccess: (scope: ScopedRoomInviteScope) => Promise<boolean>;
  withProjectMembershipLock: <T>(
    riverUserId: string,
    scope: ScopedRoomInviteScope,
    operation: (active: boolean) => Promise<T>,
  ) => Promise<T>;
}): Promise<SocialMemberInviteResult> {
  const getGroupMember = input.openIM.getGroupMember;
  if (!getGroupMember) throw new SocialMemberError('SOCIAL_SCOPED_INVITES_NOT_AVAILABLE');
  const invitedUserIds: string[] = [];
  const alreadyMemberUserIds: string[] = [];
  const pendingUserIds: string[] = [];

  const recordPending = (userId: string) => {
    if (!pendingUserIds.includes(userId)) pendingUserIds.push(userId);
  };

  for (let index = 0; index < input.userIds.length; index += 1) {
    const userId = input.userIds[index];
    const openIMUserId = input.openIMUserIds[index];
    let member = await input.db.getSocialRoomMember({ roomId: input.roomId, userId });
    if (
      member &&
      (member.tenantId !== input.tenantId ||
        member.openIMUserId !== openIMUserId ||
        member.role !== 'member')
    ) {
      throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
    }
    if (member?.state === 'active' && member.sync == null) {
      alreadyMemberUserIds.push(userId);
      continue;
    }
    if (member?.state === 'removed') {
      const reissued = await input.db.reinviteSocialRoomMember({
        roomId: input.roomId,
        userId,
        tenantId: input.tenantId,
        openIMUserId,
        at: new Date(),
      });
      if (reissued.status !== 'updated') throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
      member = reissued.record;
    }

    if (!member) {
      const created = await input.db.createSocialRoomMember({
        roomId: input.roomId,
        userId,
        openIMUserId,
        tenantId: input.tenantId,
        role: 'member',
        state: 'invited',
        invitedBy: input.actorUserId,
      });
      if (created.status !== 'created' && created.status !== 'existing')
        throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
      member = await input.db.getSocialRoomMember({ roomId: input.roomId, userId });
    }

    if (
      !member ||
      member.tenantId !== input.tenantId ||
      member.openIMUserId !== openIMUserId ||
      member.role !== 'member'
    ) {
      throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
    }

    if (member.sync != null) {
      if (!isInviteActivationSync(member) || !Number.isSafeInteger(member.generation))
        throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
      let confirmed = await observeGroupMember(
        getGroupMember,
        input.scope.openIMGroupId,
        openIMUserId,
      );
      if (confirmed === false) {
        const roomAuthorizedBeforeRetry = (await input.revalidateRoomAccess(input.scope)) === true;
        const inviteeAuthorizedBeforeRetry =
          roomAuthorizedBeforeRetry && (await input.verifyInvitees([userId], input.scope)) === true;
        if (!roomAuthorizedBeforeRetry || !inviteeAuthorizedBeforeRetry) {
          const removed = await revokeUnauthorizedInvite({
            db: input.db,
            openIM: input.openIM,
            withProjectMembershipLock: input.withProjectMembershipLock,
            roomId: input.roomId,
            scope: input.scope,
            userId,
            openIMUserId,
            expectedGeneration: member.sync.generation,
          });
          if (!removed) recordPending(userId);
          if (!roomAuthorizedBeforeRetry) {
            input.userIds.slice(index + 1).forEach(recordPending);
            return { status: 'pending', invitedUserIds, alreadyMemberUserIds, pendingUserIds };
          }
          continue;
        }
        const inviteStarted = await requestScopedMemberInvite({
          userId,
          openIMUserId,
          scope: input.scope,
          openIM: input.openIM,
          withProjectMembershipLock: input.withProjectMembershipLock,
        });
        if (!inviteStarted) {
          recordPending(userId);
          continue;
        }
        confirmed = await observeGroupMember(
          getGroupMember,
          input.scope.openIMGroupId,
          openIMUserId,
        );
      }
      if (confirmed !== true) {
        recordPending(userId);
        continue;
      }
      if ((await input.revalidateRoomAccess(input.scope)) !== true) {
        const removed = await revokeUnauthorizedInvite({
          db: input.db,
          openIM: input.openIM,
          withProjectMembershipLock: input.withProjectMembershipLock,
          roomId: input.roomId,
          scope: input.scope,
          userId,
          openIMUserId,
          expectedGeneration: member.sync.generation,
        });
        if (!removed) recordPending(userId);
        input.userIds.slice(index + 1).forEach(recordPending);
        return { status: 'pending', invitedUserIds, alreadyMemberUserIds, pendingUserIds };
      }
      if ((await input.verifyInvitees([userId], input.scope)) !== true) {
        const removed = await revokeUnauthorizedInvite({
          db: input.db,
          openIM: input.openIM,
          withProjectMembershipLock: input.withProjectMembershipLock,
          roomId: input.roomId,
          scope: input.scope,
          userId,
          openIMUserId,
          expectedGeneration: member.sync.generation,
        });
        if (!removed) recordPending(userId);
        continue;
      }
      const completed = await input.db.completeSocialRoomMemberSync({
        roomId: input.roomId,
        userId,
        operationId: member.sync.operationId,
        expectedGeneration: member.sync.generation,
        from: 'invited',
        to: 'active',
        at: new Date(),
      });
      if (completed !== 'updated') {
        const latest = await input.db.getSocialRoomMember({ roomId: input.roomId, userId });
        if (latest?.state !== 'active' || latest.sync != null) recordPending(userId);
      }
      if (!pendingUserIds.includes(userId)) invitedUserIds.push(userId);
      continue;
    }

    if (
      member.state !== 'invited' ||
      typeof member.generation !== 'number' ||
      !Number.isSafeInteger(member.generation) ||
      member.generation < 1
    ) {
      throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
    }

    const sync: ScopedMemberSync = {
      roomId: input.roomId,
      userId,
      openIMUserId,
      operationId: randomUUID(),
      expectedGeneration: member.generation,
    };
    if ((await input.revalidateRoomAccess(input.scope)) !== true) {
      throw new SocialMemberError('SOCIAL_ROOM_ACCESS_DENIED');
    }
    if ((await input.verifyInvitees([userId], input.scope)) !== true)
      throw new SocialMemberError('SOCIAL_MEMBER_NOT_FOUND');

    const started = await input.db.beginSocialRoomMemberSync({
      ...sync,
      from: 'invited',
      to: 'active',
      at: new Date(),
    });
    if (started !== 'started') {
      const raced = await input.db.getSocialRoomMember({ roomId: input.roomId, userId });
      if (raced?.state === 'active' && raced.sync == null) {
        alreadyMemberUserIds.push(userId);
        continue;
      }
      if (raced && isInviteActivationSync(raced)) {
        index -= 1;
        continue;
      }
      throw new SocialMemberError('SOCIAL_MEMBER_CONFLICT');
    }

    const abortBeforeInvite = async (): Promise<boolean> => {
      const aborted = await input.db.abortSocialRoomMemberSync({
        ...sync,
        from: 'invited',
        to: 'active',
        at: new Date(),
      });
      return aborted === 'aborted';
    };

    const roomStillAuthorized = (await input.revalidateRoomAccess(input.scope)) === true;
    const inviteeStillAuthorized =
      roomStillAuthorized && (await input.verifyInvitees([userId], input.scope)) === true;
    if (!roomStillAuthorized || !inviteeStillAuthorized) {
      if (!(await abortBeforeInvite())) {
        recordPending(userId);
        if (!roomStillAuthorized) {
          input.userIds.slice(index + 1).forEach(recordPending);
          return { status: 'pending', invitedUserIds, alreadyMemberUserIds, pendingUserIds };
        }
        continue;
      }
      throw new SocialMemberError(
        roomStillAuthorized ? 'SOCIAL_MEMBER_NOT_FOUND' : 'SOCIAL_ROOM_ACCESS_DENIED',
      );
    }

    const alreadyInGroup = await observeGroupMember(
      getGroupMember,
      input.scope.openIMGroupId,
      openIMUserId,
    );
    if (alreadyInGroup === null) {
      // No invitation request has been sent yet, so clear this exact marker and let the
      // caller retry after the failed membership read instead of stranding the invite.
      if (await abortBeforeInvite()) {
        recordPending(userId);
      } else {
        const latest = await input.db.getSocialRoomMember({ roomId: input.roomId, userId });
        if (latest?.state === 'active' && latest.sync == null) alreadyMemberUserIds.push(userId);
        else recordPending(userId);
      }
      continue;
    }
    if (alreadyInGroup === false) {
      // The group lookup is remote and may take time. Recheck both sides immediately before
      // the irreversible invite request, then release the exact marker if access was revoked.
      const roomAuthorizedBeforeInvite = (await input.revalidateRoomAccess(input.scope)) === true;
      const inviteeAuthorizedBeforeInvite =
        roomAuthorizedBeforeInvite && (await input.verifyInvitees([userId], input.scope)) === true;
      if (!roomAuthorizedBeforeInvite || !inviteeAuthorizedBeforeInvite) {
        if (!(await abortBeforeInvite())) {
          const latest = await input.db.getSocialRoomMember({ roomId: input.roomId, userId });
          if (latest?.state === 'active' && latest.sync == null) alreadyMemberUserIds.push(userId);
          else recordPending(userId);
          if (!roomAuthorizedBeforeInvite) {
            input.userIds.slice(index + 1).forEach(recordPending);
            return { status: 'pending', invitedUserIds, alreadyMemberUserIds, pendingUserIds };
          }
          continue;
        }
        throw new SocialMemberError(
          roomAuthorizedBeforeInvite ? 'SOCIAL_MEMBER_NOT_FOUND' : 'SOCIAL_ROOM_ACCESS_DENIED',
        );
      }
      const inviteStarted = await requestScopedMemberInvite({
        userId,
        openIMUserId,
        scope: input.scope,
        openIM: input.openIM,
        withProjectMembershipLock: input.withProjectMembershipLock,
      });
      if (!inviteStarted) {
        recordPending(userId);
        continue;
      }
    }

    const confirmed = await observeGroupMember(
      getGroupMember,
      input.scope.openIMGroupId,
      openIMUserId,
    );
    if (confirmed !== true) {
      recordPending(userId);
      continue;
    }
    if ((await input.revalidateRoomAccess(input.scope)) !== true) {
      const removed = await revokeUnauthorizedInvite({
        db: input.db,
        openIM: input.openIM,
        withProjectMembershipLock: input.withProjectMembershipLock,
        roomId: input.roomId,
        scope: input.scope,
        userId,
        openIMUserId,
        expectedGeneration: sync.expectedGeneration,
      });
      if (!removed) recordPending(userId);
      input.userIds.slice(index + 1).forEach(recordPending);
      return { status: 'pending', invitedUserIds, alreadyMemberUserIds, pendingUserIds };
    }
    if ((await input.verifyInvitees([userId], input.scope)) !== true) {
      const removed = await revokeUnauthorizedInvite({
        db: input.db,
        openIM: input.openIM,
        withProjectMembershipLock: input.withProjectMembershipLock,
        roomId: input.roomId,
        scope: input.scope,
        userId,
        openIMUserId,
        expectedGeneration: sync.expectedGeneration,
      });
      if (!removed) recordPending(userId);
      continue;
    }

    const completed = await input.db.completeSocialRoomMemberSync({
      ...sync,
      from: 'invited',
      to: 'active',
      at: new Date(),
    });
    if (completed !== 'updated') {
      const latest = await input.db.getSocialRoomMember({ roomId: input.roomId, userId });
      if (latest?.state !== 'active' || latest.sync != null) recordPending(userId);
    }
    if (!pendingUserIds.includes(userId)) invitedUserIds.push(userId);
  }

  return {
    status: pendingUserIds.length ? 'pending' : 'complete',
    invitedUserIds,
    alreadyMemberUserIds,
    pendingUserIds,
  };
}

async function requestScopedMemberInvite(input: {
  userId: string;
  openIMUserId: string;
  scope: ScopedRoomInviteScope;
  openIM: OpenIMClient;
  withProjectMembershipLock: <T>(
    riverUserId: string,
    scope: ScopedRoomInviteScope,
    operation: (active: boolean) => Promise<T>,
  ) => Promise<T>;
}): Promise<boolean> {
  return input.withProjectMembershipLock(input.userId, input.scope, async (active) => {
    if (!active) return false;
    try {
      await input.openIM.inviteGroupMembers({
        groupID: input.scope.openIMGroupId,
        userIDs: [input.openIMUserId],
      });
    } catch {
      // The durable CAS stays pending until an authoritative OpenIM read confirms the result.
    }
    return true;
  });
}

async function revokeUnauthorizedInvite(input: {
  db: ScopedSocialMemberMethods;
  openIM: OpenIMClient;
  withProjectMembershipLock: <T>(
    riverUserId: string,
    scope: ScopedRoomInviteScope,
    operation: (active: boolean) => Promise<T>,
  ) => Promise<T>;
  roomId: string;
  scope: ScopedRoomInviteScope;
  userId: string;
  openIMUserId: string;
  expectedGeneration: number;
}): Promise<boolean> {
  return input.withProjectMembershipLock(input.userId, input.scope, async () => {
    // Removal is required even when current access is false. Holding the same lock as invite
    // requests and the revocation worker prevents a stale cleanup from racing a new admission.
    const sync = {
      roomId: input.roomId,
      userId: input.userId,
      operationId: randomUUID(),
      expectedGeneration: input.expectedGeneration,
      from: 'invited' as const,
      to: 'removed' as const,
      at: new Date(),
    };
    let removalSync:
      | {
          roomId: string;
          userId: string;
          operationId: string;
          expectedGeneration: number;
          from: 'invited' | 'active';
          to: 'removed';
          at: Date;
        }
      | undefined;
    const superseded = await input.db.supersedeSocialRoomMemberInviteForRevocation(sync);
    if (superseded === 'started') {
      removalSync = sync;
    } else {
      const latest = await input.db.getSocialRoomMember({
        roomId: input.roomId,
        userId: input.userId,
      });
      if (latest?.sync?.to === 'removed') {
        removalSync = {
          roomId: latest.roomId,
          userId: latest.userId,
          operationId: latest.sync.operationId,
          expectedGeneration: latest.sync.generation,
          from: latest.sync.from,
          to: 'removed',
          at: new Date(),
        };
      } else if (!(latest?.state === 'removed' && latest.sync == null)) {
        return false;
      }
    }

    const getGroupMember = input.openIM.getGroupMember;
    const requestRemoveGroupMember = input.openIM.requestRemoveGroupMember;
    if (!getGroupMember || !requestRemoveGroupMember) return false;
    let present = await observeGroupMember(
      getGroupMember,
      input.scope.openIMGroupId,
      input.openIMUserId,
    );
    if (present === null) return false;
    if (present) {
      try {
        await requestRemoveGroupMember({
          groupID: input.scope.openIMGroupId,
          userID: input.openIMUserId,
        });
      } catch {
        // Confirm the remote state after ambiguous timeouts before deciding whether to retry.
      }
      present = await observeGroupMember(
        getGroupMember,
        input.scope.openIMGroupId,
        input.openIMUserId,
      );
      if (present !== false) return false;
    }
    if (!removalSync) return true;
    const completed = await input.db.completeSocialRoomMemberSync({
      ...removalSync,
      at: new Date(),
    });
    if (completed === 'updated') return true;
    const latest = await input.db.getSocialRoomMember({
      roomId: input.roomId,
      userId: input.userId,
    });
    return latest?.state === 'removed' && latest.sync == null;
  });
}

async function observeGroupMember(
  getGroupMember: NonNullable<OpenIMClient['getGroupMember']>,
  groupId: string,
  userId: string,
): Promise<boolean | null> {
  try {
    return await getGroupMember({ groupID: groupId, userID: userId });
  } catch {
    return null;
  }
}
