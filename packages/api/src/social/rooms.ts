import { randomUUID } from 'node:crypto';
import type { SocialMethods, SocialRoomScope } from '@librechat/data-schemas';
import type { OpenIMClient } from './openim';

export class SocialRoomError extends Error {
  constructor(
    readonly code:
      | 'SOCIAL_IDENTITY_UNAVAILABLE'
      | 'SOCIAL_ROOM_CONFLICT'
      | 'SOCIAL_SCOPE_REVOKED'
      | 'SOCIAL_SCOPE_NOT_CONFIGURED'
      | 'SOCIAL_ROOM_RECONCILIATION_REQUIRED'
      | 'SOCIAL_ROOM_UNAVAILABLE',
  ) {
    super(code);
    this.name = 'SocialRoomError';
  }
}

export type SocialRoom = {
  status: 'created' | 'existing';
  roomId: string;
  openIMGroupId: string;
  createdBy: string;
  state: 'active';
  title: string;
  sourceConversationId?: string;
};

export async function createSocialRoom(input: {
  userId: string;
  title: string;
  idempotencyKey: string;
  /** Resolved and authorized by the host from the authenticated session. */
  scope: SocialRoomScope;
  authorizeScope: () => Promise<boolean>;
  withProjectMembershipLock?: <T>(
    membership: { tenantId: string; riverUserId: string; groupId: string },
    operation: (active: boolean) => Promise<T>,
  ) => Promise<T>;
  sourceConversationId?: string;
  db: Pick<
    SocialMethods,
    | 'getSocialIdentity'
    | 'reserveSocialRoom'
    | 'bindSocialRoomOpenIMGroup'
    | 'beginScopedGroupProvisioning'
    | 'activateScopedSocialRoom'
    | 'createSocialRoomMember'
  >;
  openIM: OpenIMClient;
}): Promise<SocialRoom> {
  if ((await input.authorizeScope()) !== true) {
    throw new SocialRoomError('SOCIAL_SCOPE_REVOKED');
  }
  const identity = await input.db.getSocialIdentity(input.userId);
  if (!identity || identity.state !== 'active') {
    throw new SocialRoomError('SOCIAL_IDENTITY_UNAVAILABLE');
  }

  const reservation = await input.db.reserveSocialRoom({
    roomId: `rc_${randomUUID().replaceAll('-', '')}`,
    createdBy: input.userId,
    idempotencyKey: input.idempotencyKey,
    scope: input.scope,
    title: input.title,
    ...(input.sourceConversationId ? { sourceConversationId: input.sourceConversationId } : {}),
  });
  if (reservation.status === 'conflict') {
    throw new SocialRoomError('SOCIAL_ROOM_CONFLICT');
  }
  const reservedScope = reservation.room.scope;
  const scopeRevision = reservation.room.scopeRevision;
  if (
    reservation.room.state === 'disabled' ||
    reservation.room.createdBy !== input.userId ||
    reservation.room.idempotencyKey !== input.idempotencyKey ||
    typeof scopeRevision !== 'number' ||
    !Number.isSafeInteger(scopeRevision) ||
    scopeRevision < 1 ||
    !reservedScope ||
    reservedScope.tenantId !== input.scope.tenantId ||
    reservedScope.kind !== input.scope.kind ||
    (reservedScope.kind === 'project' &&
      (input.scope.kind !== 'project' || reservedScope.projectId !== input.scope.projectId)) ||
    (reservedScope.kind === 'leaf_group' &&
      (input.scope.kind !== 'leaf_group' || reservedScope.groupId !== input.scope.groupId))
  ) {
    throw new SocialRoomError('SOCIAL_ROOM_UNAVAILABLE');
  }
  if (input.scope.kind === 'leaf_group' && !input.withProjectMembershipLock) {
    throw new SocialRoomError('SOCIAL_SCOPE_NOT_CONFIGURED');
  }
  if (
    reservation.status === 'existing' &&
    reservation.room.state === 'provisioning' &&
    reservation.room.groupProvisioningStartedAt == null
  ) {
    throw new SocialRoomError('SOCIAL_ROOM_RECONCILIATION_REQUIRED');
  }

  let openIMGroupId = reservation.room.openIMGroupId;
  if (!openIMGroupId) {
    const candidateGroupId = `rcg_${randomUUID().replaceAll('-', '')}`;
    const binding = await input.db.bindSocialRoomOpenIMGroup({
      roomId: reservation.room.roomId,
      openIMGroupId: candidateGroupId,
    });
    if (binding.status !== 'updated' && binding.status !== 'already_applied') {
      throw new SocialRoomError('SOCIAL_ROOM_UNAVAILABLE');
    }
    openIMGroupId = binding.record.openIMGroupId;
  }
  if (!openIMGroupId) {
    throw new SocialRoomError('SOCIAL_ROOM_UNAVAILABLE');
  }

  if ((await input.authorizeScope()) !== true) {
    throw new SocialRoomError('SOCIAL_SCOPE_REVOKED');
  }

  const provision = async () => {
    const progress = await input.db.beginScopedGroupProvisioning({
      roomId: reservation.room.roomId,
      createdBy: input.userId,
      openIMGroupId,
      scope: input.scope,
      scopeRevision,
    });
    if (progress === 'conflict') throw new SocialRoomError('SOCIAL_ROOM_UNAVAILABLE');
    if (progress === 'pending') {
      throw new SocialRoomError('SOCIAL_ROOM_RECONCILIATION_REQUIRED');
    }
    if (progress === 'already_active') {
      return {
        status: 'already_active' as const,
        record: {
          roomId: reservation.room.roomId,
          openIMGroupId,
          createdBy: input.userId,
          state: 'active' as const,
          title: reservation.room.title ?? input.title,
          ...(reservation.room.sourceConversationId
            ? { sourceConversationId: reservation.room.sourceConversationId }
            : {}),
        },
      };
    }

    // The pending marker is durable. Under the project membership lock, a retry can safely
    // repeat this idempotent sequence; ensureGroup verifies the persisted OpenIM group proof.
    await input.openIM.ensureGroup({
      groupID: openIMGroupId,
      groupName: reservation.room.title ?? input.title,
      ownerUserID: identity.openIMUserId,
    });

    if (input.scope.kind !== 'leaf_group' && (await input.authorizeScope()) !== true) {
      throw new SocialRoomError('SOCIAL_SCOPE_REVOKED');
    }

    const ownerMember = await input.db.createSocialRoomMember({
      roomId: reservation.room.roomId,
      userId: input.userId,
      tenantId: input.scope.tenantId,
      openIMUserId: identity.openIMUserId,
      role: 'owner',
      state: 'active',
      invitedBy: input.userId,
      joinedAt: new Date(),
    });
    if (ownerMember.status !== 'created' && ownerMember.status !== 'existing') {
      throw new SocialRoomError('SOCIAL_ROOM_UNAVAILABLE');
    }

    const activated = await input.db.activateScopedSocialRoom({
      roomId: reservation.room.roomId,
      createdBy: input.userId,
      openIMGroupId,
      scope: input.scope,
      scopeRevision,
    });
    if (activated.status !== 'updated' && activated.status !== 'already_applied') {
      throw new SocialRoomError('SOCIAL_ROOM_UNAVAILABLE');
    }
    return { status: activated.status, record: activated.record };
  };

  const provisioned =
    input.scope.kind === 'leaf_group'
      ? await input.withProjectMembershipLock!(
          {
            tenantId: input.scope.tenantId,
            riverUserId: input.userId,
            groupId: input.scope.groupId,
          },
          async (active) => {
            if (!active) throw new SocialRoomError('SOCIAL_SCOPE_REVOKED');
            return provision();
          },
        )
      : await provision();

  // Do this after releasing the Foundation lock: a failed live check persists the revocation
  // through that same lock and would deadlock if nested inside the transaction above.
  if ((await input.authorizeScope()) !== true) {
    throw new SocialRoomError('SOCIAL_SCOPE_REVOKED');
  }
  return {
    status: provisioned.status === 'already_active' ? 'existing' : reservation.status,
    roomId: provisioned.record.roomId,
    openIMGroupId,
    createdBy: provisioned.record.createdBy,
    state: 'active',
    title: provisioned.record.title ?? input.title,
    ...(provisioned.record.sourceConversationId
      ? { sourceConversationId: provisioned.record.sourceConversationId }
      : {}),
  };
}
