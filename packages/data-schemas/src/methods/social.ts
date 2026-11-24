import type { Model } from 'mongoose';
import type {
  ISocialHubAddress,
  ISocialIdentity,
  ISocialRoom,
  ISocialRoomMember,
  SocialRoomScope,
} from '~/types/social';
import { createSocialRoomMemberModel } from '~/models/socialRoomMember';
import { createSocialHubAddressModel } from '~/models/socialHubAddress';
import { createSocialHumanIdentityLookup } from './socialHumanIdentity';
import { createSocialIdentityModel } from '~/models/socialIdentity';
import { createSocialRoomModel } from '~/models/socialRoom';
import { SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { currentTenantScope } from '~/tenant/policy';
import { createUserModel } from '~/models/user';

export type SocialHubAddressRecord = {
  tenantId: string;
  hubAddress: string;
  openIMUserId: string;
  status: ISocialHubAddress['status'];
  createdBy: string;
  revokedAt?: Date;
};

export type SocialHubAddressReservation =
  { status: 'created' | 'existing'; record: SocialHubAddressRecord } | { status: 'conflict' };

export type SocialIdentityRecord = {
  userId: string;
  openIMUserId: string;
  state: ISocialIdentity['state'];
  provisionedAt?: Date;
  disabledAt?: Date;
};

export type SocialRoomRecord = {
  roomId: string;
  openIMGroupId?: string;
  createdBy: string;
  idempotencyKey: string;
  sourceConversationId?: string;
  scope?: SocialRoomScope;
  scopeRevision?: number;
  groupProvisioningStartedAt?: Date;
  state: ISocialRoom['state'];
  title?: string;
};

export type SocialRoomMemberRecord = {
  roomId: string;
  userId: string;
  openIMUserId: string;
  tenantId?: string;
  role: ISocialRoomMember['role'];
  state: ISocialRoomMember['state'];
  invitedBy: string;
  joinedAt?: Date;
  removedAt?: Date;
  generation?: number;
  sync?: {
    operationId: string;
    from: 'invited' | 'active';
    to: 'active' | 'removed';
    generation: number;
    startedAt: Date;
  };
};

export type SocialRoomMemberScopeRecord = {
  member: SocialRoomMemberRecord;
  openIMGroupId: string;
  roomState: 'provisioning' | 'active';
};

type SocialMemberSyncInput = {
  roomId: string;
  userId: string;
  operationId: string;
  expectedGeneration: number;
  from: 'invited' | 'active';
  to: 'active' | 'removed';
  at: Date;
};

export type SocialIdentityReservation =
  { status: 'created' | 'existing'; identity: SocialIdentityRecord } | { status: 'conflict' };

export type SocialRoomReservation =
  { status: 'created' | 'existing'; room: SocialRoomRecord } | { status: 'conflict' };

export type SocialTransitionResult<T> =
  { status: 'updated' | 'already_applied'; record: T } | { status: 'not_found' | 'conflict' };

export type SocialMemberCreateResult =
  | { status: 'created' | 'existing'; member: SocialRoomMemberRecord }
  | {
      status: 'identity_not_active' | 'room_not_found' | 'room_disabled' | 'conflict';
    };

export type SocialMemberRemovalResult = 'removed' | 'already_removed' | 'not_found' | 'owner';

export type SocialPendingRoom = {
  roomId: string;
  createdBy: string;
  idempotencyKey?: string;
  title?: string;
  openIMGroupId?: string;
  scope?: SocialRoomScope;
  scopeRevision?: number;
  groupProvisioningStartedAt?: Date;
  scopeStatus: 'valid' | 'unscoped' | 'invalid';
};

export interface SocialMethods {
  /** A reverse lookup is not an authorization decision. Ambiguous active mappings must not be guessed. */
  getUniqueActiveSocialHubAddress(input: {
    tenantId: string;
    openIMUserId: string;
  }): Promise<
    { status: 'found'; record: SocialHubAddressRecord } | { status: 'not_found' | 'ambiguous' }
  >;
  getSocialHubAddress(input: {
    tenantId: string;
    hubAddress: string;
  }): Promise<SocialHubAddressRecord | null>;
  reserveSocialHubAddress(input: {
    tenantId: string;
    hubAddress: string;
    openIMUserId: string;
    createdBy: string;
  }): Promise<SocialHubAddressReservation>;
  getActiveSocialHubAddress(input: {
    tenantId: string;
    hubAddress: string;
  }): Promise<SocialHubAddressRecord | null>;
  /** Storage only. Reject ambiguous active rows even if the unique index is missing. */
  getUniqueActiveSocialHubAddressByAddress(input: {
    tenantId: string;
    hubAddress: string;
  }): Promise<
    { status: 'found'; record: SocialHubAddressRecord } | { status: 'not_found' | 'ambiguous' }
  >;
  revokeSocialHubAddress(input: {
    tenantId: string;
    hubAddress: string;
    revokedAt: Date;
  }): Promise<'revoked' | 'already_revoked' | 'not_found'>;
  getSocialIdentity(userId: string): Promise<SocialIdentityRecord | null>;
  getActiveSocialIdentityByOpenIMUserId(openIMUserId: string): Promise<SocialIdentityRecord | null>;
  /** Includes disabled and provisioning identities; used only to detect namespace collisions. */
  hasSocialIdentityByOpenIMUserId(openIMUserId: string): Promise<boolean>;
  getActiveSocialIdentityForHubSeed(input: {
    userId: string;
    tenantId: string;
    openIMUserId: string;
  }): Promise<SocialIdentityRecord | null>;
  reserveSocialIdentity(input: {
    userId: string;
    openIMUserId: string;
  }): Promise<SocialIdentityReservation>;
  activateSocialIdentity(input: {
    userId: string;
    openIMUserId: string;
    provisionedAt: Date;
  }): Promise<SocialTransitionResult<SocialIdentityRecord>>;
  getSocialRoom(roomId: string): Promise<SocialRoomRecord | null>;
  /**
   * Storage only: matching identity-tenant context is not project or operator authorization.
   * This is a live scan, not a snapshot. Stop writers or repeat the complete scan after quiescence.
   */
  listPendingSocialRooms(input: {
    target: { kind: 'tenant'; tenantId: string } | { kind: 'inventory' };
    limit: number;
    cursor?: string;
  }): Promise<{ rooms: SocialPendingRoom[]; nextCursor: string | null }>;
  listActiveSocialRooms(userId: string): Promise<SocialRoomRecord[]>;
  getSocialRoomMember(input: {
    roomId: string;
    userId: string;
  }): Promise<SocialRoomMemberRecord | null>;
  reserveSocialRoom(input: {
    roomId: string;
    createdBy: string;
    idempotencyKey: string;
    title?: string;
    sourceConversationId?: string;
    /** The host must derive tenant and authorize project membership before calling. */
    scope?: SocialRoomScope;
  }): Promise<SocialRoomReservation>;
  bindSocialRoomOpenIMGroup(input: {
    roomId: string;
    openIMGroupId: string;
  }): Promise<SocialTransitionResult<SocialRoomRecord>>;
  activateSocialRoom(roomId: string): Promise<SocialTransitionResult<SocialRoomRecord>>;
  beginScopedGroupProvisioning(input: {
    roomId: string;
    createdBy: string;
    openIMGroupId: string;
    scope: SocialRoomScope;
    scopeRevision: number;
  }): Promise<'started' | 'pending' | 'already_active' | 'conflict'>;
  /** Disables an unfinished room after its creator's project membership was revoked. */
  disableRevokedProvisioningSocialRoom(input: {
    roomId: string;
    createdBy: string;
    tenantId: string;
    groupId: string;
  }): Promise<'disabled' | 'already_disabled' | 'conflict'>;
  activateScopedSocialRoom(input: {
    roomId: string;
    createdBy: string;
    openIMGroupId: string;
    scope: SocialRoomScope;
    scopeRevision: number;
  }): Promise<SocialTransitionResult<SocialRoomRecord>>;
  createSocialRoomMember(input: {
    roomId: string;
    userId: string;
    openIMUserId: string;
    tenantId?: string;
    role: ISocialRoomMember['role'];
    state: 'active' | 'invited';
    invitedBy: string;
    joinedAt?: Date;
  }): Promise<SocialMemberCreateResult>;
  activateSocialRoomMember(input: {
    roomId: string;
    userId: string;
    joinedAt: Date;
  }): Promise<SocialTransitionResult<SocialRoomMemberRecord>>;
  /** Reopens a removed project-scoped member after the host revalidates current access. */
  reinviteSocialRoomMember(input: {
    roomId: string;
    userId: string;
    tenantId: string;
    openIMUserId: string;
    at: Date;
  }): Promise<SocialTransitionResult<SocialRoomMemberRecord>>;
  listSocialRoomMembers(input: {
    roomId: string;
    limit: number;
    cursor?: string;
  }): Promise<{ members: SocialRoomMemberRecord[]; nextCursor: string | null }>;
  /** Storage only; lists one user's members in active/provisioning LEAF rooms for revocation. */
  listSocialRoomMemberScopes(input: {
    tenantId: string;
    groupId: string;
    userId: string;
    limit: number;
    cursor?: string;
  }): Promise<{ members: SocialRoomMemberScopeRecord[]; nextCursor: string | null }>;
  removeSocialRoomMember(input: {
    roomId: string;
    userId: string;
    removedAt: Date;
  }): Promise<SocialMemberRemovalResult>;
  /** Compare and swap one member's admission generation; does not mutate OpenIM. */
  transitionSocialRoomMember(input: {
    roomId: string;
    userId: string;
    expectedGeneration: number;
    from: 'invited' | 'active';
    to: 'active' | 'removed';
    at: Date;
  }): Promise<'updated' | 'conflict_or_missing'>;
  /** Caller must authorize the operation. A pending marker prevents normal CAS transitions. */
  beginSocialRoomMemberSync(
    input: SocialMemberSyncInput,
  ): Promise<'started' | 'conflict_or_missing'>;
  /** Converts an in-flight invited→active marker to invited→removed after verified revocation. */
  supersedeSocialRoomMemberInviteForRevocation(
    input: SocialMemberSyncInput,
  ): Promise<'started' | 'conflict_or_missing'>;
  /** Caller must verify current authority and the remote result; storage cannot prove either. */
  completeSocialRoomMemberSync(
    input: SocialMemberSyncInput,
  ): Promise<'updated' | 'conflict_or_missing'>;
  /** Clears only the exact admission marker when the caller knows no remote request was sent. */
  abortSocialRoomMemberSync(
    input: SocialMemberSyncInput,
  ): Promise<'aborted' | 'conflict_or_missing'>;
  /** Storage only; host must authorize access to the selected room. */
  listPendingSocialRoomMemberSync(input: {
    roomId: string;
    limit: number;
    cursor?: string;
  }): Promise<{ members: SocialRoomMemberRecord[]; nextCursor: string | null }>;
}

function toIdentityRecord(row: ISocialIdentity): SocialIdentityRecord {
  return {
    userId: row.userId,
    openIMUserId: row.openIMUserId,
    state: row.state,
    ...(row.provisionedAt != null ? { provisionedAt: row.provisionedAt } : {}),
    ...(row.disabledAt != null ? { disabledAt: row.disabledAt } : {}),
  };
}

function toRoomRecord(row: ISocialRoom): SocialRoomRecord {
  let scope: SocialRoomScope | undefined;
  if (row.scope != null) {
    const stored = row.scope;
    if (
      stored.kind === 'standalone' &&
      !('projectId' in stored && stored.projectId != null) &&
      !('groupId' in stored && stored.groupId != null)
    ) {
      scope = { tenantId: stored.tenantId, kind: 'standalone' };
    } else if (stored.kind === 'project' && !('groupId' in stored && stored.groupId != null)) {
      scope = { tenantId: stored.tenantId, kind: 'project', projectId: stored.projectId };
    } else if (
      stored.kind === 'leaf_group' &&
      !('projectId' in stored && stored.projectId != null)
    ) {
      scope = { tenantId: stored.tenantId, kind: 'leaf_group', groupId: stored.groupId };
    } else {
      throw new Error('INVALID_SOCIAL_ROOM_SCOPE');
    }
    if (
      !validRoomScope(scope) ||
      !Number.isSafeInteger(row.scopeRevision) ||
      (row.scopeRevision ?? 0) < 1
    ) {
      throw new Error('INVALID_SOCIAL_ROOM_SCOPE');
    }
  } else if (row.scopeRevision != null) {
    throw new Error('INVALID_SOCIAL_ROOM_SCOPE');
  }
  return {
    roomId: row.roomId,
    ...(row.openIMGroupId != null ? { openIMGroupId: row.openIMGroupId } : {}),
    createdBy: row.createdBy,
    idempotencyKey: row.idempotencyKey,
    ...(row.sourceConversationId != null ? { sourceConversationId: row.sourceConversationId } : {}),
    ...(scope ? { scope } : {}),
    ...(row.scopeRevision != null ? { scopeRevision: row.scopeRevision } : {}),
    ...(row.groupProvisioningStartedAt != null
      ? { groupProvisioningStartedAt: row.groupProvisioningStartedAt }
      : {}),
    state: row.state,
    ...(row.title != null ? { title: row.title } : {}),
  };
}

function toMemberRecord(row: ISocialRoomMember): SocialRoomMemberRecord {
  if (row.sync === null) throw new Error('INVALID_SOCIAL_MEMBER_SYNC');
  if (row.generation != null && (!Number.isSafeInteger(row.generation) || row.generation < 1)) {
    throw new Error('INVALID_SOCIAL_MEMBER_GENERATION');
  }
  if (
    row.sync != null &&
    (typeof row.sync.operationId !== 'string' ||
      !row.sync.operationId ||
      row.sync.operationId.length > 255 ||
      row.sync.operationId.trim() !== row.sync.operationId ||
      !Number.isSafeInteger(row.sync.generation) ||
      row.sync.generation !== row.generation ||
      row.sync.from !== row.state ||
      !(row.sync.startedAt instanceof Date) ||
      !Number.isFinite(row.sync.startedAt.getTime()) ||
      !(
        (row.sync.from === 'invited' && row.sync.to === 'active') ||
        ((row.sync.from === 'invited' || row.sync.from === 'active') && row.sync.to === 'removed')
      ))
  )
    throw new Error('INVALID_SOCIAL_MEMBER_SYNC');
  return {
    roomId: row.roomId,
    userId: row.userId,
    openIMUserId: row.openIMUserId,
    ...(row.tenantId != null ? { tenantId: row.tenantId } : {}),
    role: row.role,
    state: row.state,
    invitedBy: row.invitedBy,
    ...(row.joinedAt != null ? { joinedAt: row.joinedAt } : {}),
    ...(row.removedAt != null ? { removedAt: row.removedAt } : {}),
    ...(row.generation != null ? { generation: row.generation } : {}),
    ...(row.sync != null
      ? {
          sync: {
            operationId: row.sync.operationId,
            from: row.sync.from,
            to: row.sync.to,
            generation: row.sync.generation,
            startedAt: row.sync.startedAt,
          },
        }
      : {}),
  };
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

function sameRoomRequest(
  room: SocialRoomRecord,
  input: Parameters<SocialMethods['reserveSocialRoom']>[0],
) {
  return (
    room.title === input.title &&
    room.sourceConversationId === input.sourceConversationId &&
    sameRoomScope(room.scope, input.scope)
  );
}

function sameRoomScope(left?: SocialRoomScope, right?: SocialRoomScope): boolean {
  if (!left || !right) return left === right;
  if (left.tenantId !== right.tenantId || left.kind !== right.kind) return false;
  return (
    left.kind === 'standalone' ||
    (left.kind === 'project' && right.kind === 'project' && left.projectId === right.projectId) ||
    (left.kind === 'leaf_group' && right.kind === 'leaf_group' && left.groupId === right.groupId)
  );
}

function validRoomScope(scope: SocialRoomScope): boolean {
  const validId = (value: unknown) =>
    typeof value === 'string' && value.length > 0 && value.length <= 255 && value.trim() === value;
  if (!scope || typeof scope !== 'object' || Array.isArray(scope) || !validId(scope.tenantId))
    return false;
  const keys = Object.keys(scope).sort().join(',');
  if (scope.kind === 'standalone') return keys === 'kind,tenantId';
  if (scope.kind === 'project')
    return keys === 'kind,projectId,tenantId' && validId(scope.projectId);
  return scope.kind === 'leaf_group' && keys === 'groupId,kind,tenantId' && validId(scope.groupId);
}

function scopedRoomFilter(input: {
  roomId: string;
  createdBy: string;
  openIMGroupId: string;
  scope: SocialRoomScope;
  scopeRevision: number;
}) {
  if (
    !validRoomScope(input.scope) ||
    !Number.isSafeInteger(input.scopeRevision) ||
    input.scopeRevision < 1
  ) {
    throw new Error('INVALID_SOCIAL_ROOM_SCOPE');
  }
  return {
    roomId: input.roomId,
    createdBy: input.createdBy,
    openIMGroupId: input.openIMGroupId,
    scopeRevision: input.scopeRevision,
    'scope.tenantId': input.scope.tenantId,
    'scope.kind': input.scope.kind,
    'scope.projectId': input.scope.kind === 'project' ? input.scope.projectId : { $exists: false },
    'scope.groupId': input.scope.kind === 'leaf_group' ? input.scope.groupId : { $exists: false },
  };
}

function sameMemberRequest(
  member: SocialRoomMemberRecord,
  input: Parameters<SocialMethods['createSocialRoomMember']>[0],
) {
  return (
    member.openIMUserId === input.openIMUserId &&
    member.tenantId === input.tenantId &&
    member.role === input.role &&
    member.state === input.state &&
    member.invitedBy === input.invitedBy
  );
}

export function createSocialMethods(
  mongoose: typeof import('mongoose'),
  deps: { runAsSystem?: <T>(fn: () => Promise<T>) => Promise<T> } = {},
): SocialMethods {
  const identityModel = (): Model<ISocialIdentity> =>
    (mongoose.models.SocialIdentity as Model<ISocialIdentity> | undefined) ??
    createSocialIdentityModel(mongoose);
  const roomModel = (): Model<ISocialRoom> =>
    (mongoose.models.SocialRoom as Model<ISocialRoom> | undefined) ??
    createSocialRoomModel(mongoose);
  const memberModel = (): Model<ISocialRoomMember> =>
    (mongoose.models.SocialRoomMember as Model<ISocialRoomMember> | undefined) ??
    createSocialRoomMemberModel(mongoose);
  const hubAddressModel = () => createSocialHubAddressModel(mongoose);

  const toHubAddressRecord = (row: ISocialHubAddress): SocialHubAddressRecord => ({
    tenantId: row.tenantId,
    hubAddress: row.hubAddress,
    openIMUserId: row.openIMUserId,
    status: row.status,
    createdBy: row.createdBy,
    ...(row.revokedAt ? { revokedAt: row.revokedAt } : {}),
  });

  async function getUniqueActiveSocialHubAddress(input: {
    tenantId: string;
    openIMUserId: string;
  }): Promise<
    { status: 'found'; record: SocialHubAddressRecord } | { status: 'not_found' | 'ambiguous' }
  > {
    if (
      ![input.tenantId, input.openIMUserId].every(
        (value) =>
          typeof value === 'string' &&
          value.length > 0 &&
          value.length <= 1024 &&
          value.trim() === value,
      )
    ) {
      throw new Error('INVALID_SOCIAL_HUB_LOOKUP');
    }
    const records = await hubAddressModel()
      .find({ tenantId: input.tenantId, openIMUserId: input.openIMUserId, status: 'active' })
      .limit(2)
      .exec();
    if (records.length === 0) return { status: 'not_found' };
    if (records.length > 1) return { status: 'ambiguous' };
    return { status: 'found', record: toHubAddressRecord(records[0]) };
  }

  async function getSocialHubAddress(input: {
    tenantId: string;
    hubAddress: string;
  }): Promise<SocialHubAddressRecord | null> {
    const record = await hubAddressModel().findOne(input).exec();
    return record ? toHubAddressRecord(record) : null;
  }

  async function reserveSocialHubAddress(input: {
    tenantId: string;
    hubAddress: string;
    openIMUserId: string;
    createdBy: string;
  }): Promise<SocialHubAddressReservation> {
    const scope = { tenantId: input.tenantId, hubAddress: input.hubAddress };
    const existing = await hubAddressModel().findOne(scope).exec();
    if (existing) {
      return existing.status === 'active' && existing.openIMUserId === input.openIMUserId
        ? { status: 'existing', record: toHubAddressRecord(existing) }
        : { status: 'conflict' };
    }
    try {
      const record = await hubAddressModel().create({ ...input, status: 'active' });
      return { status: 'created', record: toHubAddressRecord(record) };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const raced = await hubAddressModel().findOne(scope).exec();
      if (!raced) throw error;
      return raced.status === 'active' && raced.openIMUserId === input.openIMUserId
        ? { status: 'existing', record: toHubAddressRecord(raced) }
        : { status: 'conflict' };
    }
  }

  async function getActiveSocialHubAddress(input: {
    tenantId: string;
    hubAddress: string;
  }): Promise<SocialHubAddressRecord | null> {
    const record = await hubAddressModel()
      .findOne({ ...input, status: 'active' })
      .exec();
    return record ? toHubAddressRecord(record) : null;
  }

  async function getUniqueActiveSocialHubAddressByAddress(input: {
    tenantId: string;
    hubAddress: string;
  }): Promise<
    { status: 'found'; record: SocialHubAddressRecord } | { status: 'not_found' | 'ambiguous' }
  > {
    if (
      ![input.tenantId, input.hubAddress].every(
        (value) =>
          typeof value === 'string' &&
          value.length > 0 &&
          value.length <= 1024 &&
          value.trim() === value,
      )
    )
      throw new Error('INVALID_SOCIAL_HUB_LOOKUP');
    const records = await hubAddressModel()
      .find({ tenantId: input.tenantId, hubAddress: input.hubAddress, status: 'active' })
      .limit(2)
      .exec();
    if (records.length === 0) return { status: 'not_found' };
    if (records.length > 1) return { status: 'ambiguous' };
    return { status: 'found', record: toHubAddressRecord(records[0]) };
  }

  async function revokeSocialHubAddress(input: {
    tenantId: string;
    hubAddress: string;
    revokedAt: Date;
  }): Promise<'revoked' | 'already_revoked' | 'not_found'> {
    const record = await hubAddressModel()
      .findOneAndUpdate(
        { tenantId: input.tenantId, hubAddress: input.hubAddress, status: 'active' },
        { $set: { status: 'revoked', revokedAt: input.revokedAt } },
        { new: true },
      )
      .exec();
    if (record) return 'revoked';
    const existing = await hubAddressModel()
      .findOne({ tenantId: input.tenantId, hubAddress: input.hubAddress })
      .exec();
    return existing ? 'already_revoked' : 'not_found';
  }

  async function getSocialIdentity(userId: string): Promise<SocialIdentityRecord | null> {
    const row = await identityModel().findOne({ userId }).exec();
    return row ? toIdentityRecord(row) : null;
  }

  async function getActiveSocialIdentityByOpenIMUserId(
    openIMUserId: string,
  ): Promise<SocialIdentityRecord | null> {
    const row = await identityModel().findOne({ openIMUserId, state: 'active' }).exec();
    return row ? toIdentityRecord(row) : null;
  }

  const hasSocialIdentityByOpenIMUserId = createSocialHumanIdentityLookup(identityModel);

  async function getActiveSocialIdentityForHubSeed(input: {
    userId: string;
    tenantId: string;
    openIMUserId: string;
  }): Promise<SocialIdentityRecord | null> {
    if (!deps.runAsSystem) throw new Error('SOCIAL_HUB_SEED_SYSTEM_SCOPE_UNAVAILABLE');
    const row = await identityModel()
      .findOne({ userId: input.userId, openIMUserId: input.openIMUserId, state: 'active' })
      .exec();
    if (!row) return null;
    const user = await deps.runAsSystem(async () =>
      createUserModel(mongoose)
        .findOne({
          _id: input.userId,
          tenantId: input.tenantId,
          provider: 'leaf',
          idOnTheSource: { $type: 'string', $regex: '\\S' },
        })
        .select('_id idOnTheSource')
        .lean()
        .exec(),
    );
    return user && typeof user.idOnTheSource === 'string' && user.idOnTheSource.trim().length > 0
      ? toIdentityRecord(row)
      : null;
  }

  async function reserveSocialIdentity(input: {
    userId: string;
    openIMUserId: string;
  }): Promise<SocialIdentityReservation> {
    // Agent OpenIM IDs occupy a separate reserved namespace.
    if (input.openIMUserId.startsWith('im_agent_')) return { status: 'conflict' };
    const existing = await identityModel().findOne({ userId: input.userId }).exec();
    if (existing) {
      return existing.openIMUserId === input.openIMUserId && existing.state !== 'disabled'
        ? { status: 'existing', identity: toIdentityRecord(existing) }
        : { status: 'conflict' };
    }

    try {
      const identity = await identityModel().create({
        userId: input.userId,
        openIMUserId: input.openIMUserId,
        state: 'provisioning',
      });
      return { status: 'created', identity: toIdentityRecord(identity) };
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      const raced = await identityModel().findOne({ userId: input.userId }).exec();
      if (!raced) {
        const openIMOwner = await identityModel()
          .findOne({ openIMUserId: input.openIMUserId })
          .exec();
        if (openIMOwner) {
          return { status: 'conflict' };
        }
        throw error;
      }
      return raced.openIMUserId === input.openIMUserId && raced.state !== 'disabled'
        ? { status: 'existing', identity: toIdentityRecord(raced) }
        : { status: 'conflict' };
    }
  }

  async function activateSocialIdentity(input: {
    userId: string;
    openIMUserId: string;
    provisionedAt: Date;
  }): Promise<SocialTransitionResult<SocialIdentityRecord>> {
    const filter = { userId: input.userId, openIMUserId: input.openIMUserId };
    const updated = await identityModel()
      .findOneAndUpdate(
        { ...filter, state: 'provisioning' },
        {
          $set: { state: 'active', provisionedAt: input.provisionedAt },
          $unset: { disabledAt: 1 },
        },
        { new: true },
      )
      .exec();
    if (updated) {
      return { status: 'updated', record: toIdentityRecord(updated) };
    }
    const existing = await identityModel().findOne(filter).exec();
    if (!existing) {
      const byUser = await identityModel().findOne({ userId: input.userId }).exec();
      return byUser ? { status: 'conflict' } : { status: 'not_found' };
    }
    return existing.state === 'active'
      ? { status: 'already_applied', record: toIdentityRecord(existing) }
      : { status: 'conflict' };
  }

  async function reserveSocialRoom(input: {
    roomId: string;
    createdBy: string;
    idempotencyKey: string;
    title?: string;
    sourceConversationId?: string;
    scope?: SocialRoomScope;
  }): Promise<SocialRoomReservation> {
    input = { ...input, ...(input.scope ? { scope: { ...input.scope } } : {}) };
    if (input.scope !== undefined && !validRoomScope(input.scope))
      throw new Error('INVALID_SOCIAL_ROOM_SCOPE');
    const scope = {
      createdBy: input.createdBy,
      idempotencyKey: input.idempotencyKey,
    };
    const existing = await roomModel().findOne(scope).exec();
    if (existing) {
      const room = toRoomRecord(existing);
      return sameRoomRequest(room, input) ? { status: 'existing', room } : { status: 'conflict' };
    }

    try {
      const room = await roomModel().create({
        roomId: input.roomId,
        createdBy: input.createdBy,
        idempotencyKey: input.idempotencyKey,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.sourceConversationId !== undefined
          ? { sourceConversationId: input.sourceConversationId }
          : {}),
        ...(input.scope ? { scope: input.scope } : {}),
        ...(input.scope ? { scopeRevision: 1 } : {}),
        state: 'provisioning',
      });
      return { status: 'created', room: toRoomRecord(room) };
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      const raced = await roomModel().findOne(scope).exec();
      if (!raced) {
        const roomIdOwner = await roomModel().findOne({ roomId: input.roomId }).exec();
        if (roomIdOwner) {
          return { status: 'conflict' };
        }
        throw error;
      }
      const room = toRoomRecord(raced);
      return sameRoomRequest(room, input) ? { status: 'existing', room } : { status: 'conflict' };
    }
  }

  async function getSocialRoom(roomId: string): Promise<SocialRoomRecord | null> {
    const room = await roomModel().findOne({ roomId }).exec();
    return room ? toRoomRecord(room) : null;
  }

  async function listPendingSocialRooms(input: {
    target: { kind: 'tenant'; tenantId: string } | { kind: 'inventory' };
    limit: number;
    cursor?: string;
  }): Promise<{ rooms: SocialPendingRoom[]; nextCursor: string | null }> {
    if (
      !input ||
      !input.target ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 100 ||
      (input.cursor !== undefined &&
        (typeof input.cursor !== 'string' || !input.cursor || input.cursor.trim() !== input.cursor))
    ) {
      throw new Error('INVALID_SOCIAL_PENDING_QUERY');
    }
    const context = currentTenantScope();
    let targetFilter: object;
    if (input.target.kind === 'inventory') {
      if (context.kind !== 'system') throw new Error('SOCIAL_PENDING_SCOPE_REQUIRED');
      targetFilter = {};
    } else if (input.target.kind === 'tenant') {
      const tenantId = input.target.tenantId;
      if (
        typeof tenantId !== 'string' ||
        !tenantId ||
        tenantId.trim() !== tenantId ||
        tenantId === SYSTEM_TENANT_ID ||
        (context.kind !== 'system' && (context.kind !== 'scoped' || context.tenantId !== tenantId))
      ) {
        throw new Error('SOCIAL_PENDING_SCOPE_REQUIRED');
      }
      targetFilter = { 'scope.tenantId': tenantId };
    } else {
      throw new Error('INVALID_SOCIAL_PENDING_QUERY');
    }
    const rows = await roomModel()
      .find({
        ...targetFilter,
        state: 'provisioning',
        ...(input.cursor ? { roomId: { $gt: input.cursor } } : {}),
      })
      .sort({ roomId: 1 })
      .limit(input.limit + 1)
      .lean()
      .exec();
    const page = rows.slice(0, input.limit);
    return {
      rooms: page.map((row) => {
        const hasScope = Object.prototype.hasOwnProperty.call(row, 'scope');
        const hasRevision = Object.prototype.hasOwnProperty.call(row, 'scopeRevision');
        let scopeStatus: SocialPendingRoom['scopeStatus'] = 'invalid';
        if (!hasScope && !hasRevision) scopeStatus = 'unscoped';
        else if (
          row.scope &&
          validRoomScope(row.scope) &&
          Number.isSafeInteger(row.scopeRevision) &&
          (row.scopeRevision ?? 0) > 0
        )
          scopeStatus = 'valid';
        if (scopeStatus === 'invalid') {
          return {
            roomId: row.roomId,
            createdBy: row.createdBy,
            scopeStatus,
            ...(row.openIMGroupId ? { openIMGroupId: row.openIMGroupId } : {}),
            ...(row.groupProvisioningStartedAt != null
              ? { groupProvisioningStartedAt: row.groupProvisioningStartedAt }
              : {}),
          };
        }
        const {
          roomId,
          createdBy,
          idempotencyKey,
          title,
          openIMGroupId,
          scope,
          scopeRevision,
          groupProvisioningStartedAt,
        } = row;
        return {
          roomId,
          createdBy,
          ...(idempotencyKey ? { idempotencyKey } : {}),
          ...(title ? { title } : {}),
          scopeStatus,
          ...(openIMGroupId ? { openIMGroupId } : {}),
          ...(scope ? { scope } : {}),
          ...(scopeRevision != null ? { scopeRevision } : {}),
          ...(groupProvisioningStartedAt != null ? { groupProvisioningStartedAt } : {}),
        };
      }),
      nextCursor: rows.length > input.limit ? page[page.length - 1].roomId : null,
    };
  }

  async function listActiveSocialRooms(userId: string): Promise<SocialRoomRecord[]> {
    const memberships = await memberModel()
      .find({ userId, state: 'active' })
      .sort({ _id: -1 })
      .select({ roomId: 1 })
      .lean()
      .exec();
    if (memberships.length === 0) {
      return [];
    }
    const roomIds = memberships.map((membership) => membership.roomId);
    const rooms = await roomModel()
      .find({ roomId: { $in: roomIds }, state: 'active' })
      .exec();
    const roomById = new Map(rooms.map((room) => [room.roomId, room]));
    return roomIds.flatMap((roomId) => {
      const room = roomById.get(roomId);
      return room ? [toRoomRecord(room)] : [];
    });
  }

  async function getSocialRoomMember(input: {
    roomId: string;
    userId: string;
  }): Promise<SocialRoomMemberRecord | null> {
    const member = await memberModel()
      .findOne({ roomId: input.roomId, userId: input.userId })
      .exec();
    return member ? toMemberRecord(member) : null;
  }

  async function bindSocialRoomOpenIMGroup(input: {
    roomId: string;
    openIMGroupId: string;
  }): Promise<SocialTransitionResult<SocialRoomRecord>> {
    let bound: ISocialRoom | null;
    try {
      bound = await roomModel()
        .findOneAndUpdate(
          {
            roomId: input.roomId,
            state: 'provisioning',
            openIMGroupId: { $exists: false },
          },
          { $set: { openIMGroupId: input.openIMGroupId } },
          { new: true },
        )
        .exec();
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      return { status: 'conflict' };
    }
    if (bound) {
      return { status: 'updated', record: toRoomRecord(bound) };
    }
    const existing = await roomModel().findOne({ roomId: input.roomId }).exec();
    if (!existing) {
      return { status: 'not_found' };
    }
    return existing.openIMGroupId === input.openIMGroupId
      ? { status: 'already_applied', record: toRoomRecord(existing) }
      : { status: 'conflict' };
  }

  async function activateSocialRoom(
    roomId: string,
  ): Promise<SocialTransitionResult<SocialRoomRecord>> {
    if (await roomModel().exists({ roomId, scope: { $exists: true } })) {
      throw new Error('SOCIAL_ROOM_SCOPE_CAS_REQUIRED');
    }
    const activated = await roomModel()
      .findOneAndUpdate(
        {
          roomId,
          state: 'provisioning',
          openIMGroupId: { $exists: true },
          scope: { $exists: false },
        },
        { $set: { state: 'active' } },
        { new: true },
      )
      .exec();
    if (activated) {
      return { status: 'updated', record: toRoomRecord(activated) };
    }
    const existing = await roomModel().findOne({ roomId }).exec();
    if (!existing) {
      return { status: 'not_found' };
    }
    if (existing.scope !== undefined) throw new Error('SOCIAL_ROOM_SCOPE_CAS_REQUIRED');
    return existing.state === 'active' && existing.openIMGroupId
      ? { status: 'already_applied', record: toRoomRecord(existing) }
      : { status: 'conflict' };
  }

  async function beginScopedGroupProvisioning(input: {
    roomId: string;
    createdBy: string;
    openIMGroupId: string;
    scope: SocialRoomScope;
    scopeRevision: number;
  }): Promise<'started' | 'pending' | 'already_active' | 'conflict'> {
    const filter = scopedRoomFilter(input);
    const started = await roomModel()
      .updateOne(
        { ...filter, state: 'provisioning', groupProvisioningStartedAt: { $exists: false } },
        { $set: { groupProvisioningStartedAt: new Date() } },
      )
      .exec();
    if (started.modifiedCount === 1) return 'started';
    const room = await roomModel().findOne(filter).exec();
    if (room?.state === 'active') return 'already_active';
    if (room?.state === 'provisioning' && room.groupProvisioningStartedAt != null) return 'pending';
    return 'conflict';
  }

  async function activateScopedSocialRoom(input: {
    roomId: string;
    createdBy: string;
    openIMGroupId: string;
    scope: SocialRoomScope;
    scopeRevision: number;
  }): Promise<SocialTransitionResult<SocialRoomRecord>> {
    const filter = scopedRoomFilter(input);
    const activated = await roomModel()
      .findOneAndUpdate(
        { ...filter, state: 'provisioning', groupProvisioningStartedAt: { $exists: true } },
        { $set: { state: 'active' }, $unset: { groupProvisioningStartedAt: 1 } },
        { new: true },
      )
      .exec();
    if (activated) return { status: 'updated', record: toRoomRecord(activated) };
    const existing = await roomModel().findOne(filter).exec();
    if (existing?.state === 'active')
      return { status: 'already_applied', record: toRoomRecord(existing) };
    return { status: 'conflict' };
  }

  async function disableRevokedProvisioningSocialRoom(input: {
    roomId: string;
    createdBy: string;
    tenantId: string;
    groupId: string;
  }): Promise<'disabled' | 'already_disabled' | 'conflict'> {
    const validText = (value: unknown) =>
      typeof value === 'string' && value.length > 0 && value.trim() === value;
    if (
      !validText(input.roomId) ||
      !validText(input.createdBy) ||
      !validText(input.tenantId) ||
      !validText(input.groupId)
    ) {
      throw new Error('INVALID_SOCIAL_ROOM_REVOCATION');
    }
    const filter = {
      roomId: input.roomId,
      createdBy: input.createdBy,
      state: 'provisioning',
      'scope.kind': 'leaf_group',
      'scope.tenantId': input.tenantId,
      'scope.groupId': input.groupId,
    };
    const result = await roomModel()
      .updateOne(filter, {
        $set: { state: 'disabled' },
        $unset: { groupProvisioningStartedAt: 1 },
      })
      .exec();
    if (result.modifiedCount === 1) return 'disabled';
    const existing = await roomModel()
      .findOne({ ...filter, state: 'disabled' })
      .select({ _id: 1 })
      .lean()
      .exec();
    return existing ? 'already_disabled' : 'conflict';
  }

  async function createSocialRoomMember(input: {
    roomId: string;
    userId: string;
    openIMUserId: string;
    tenantId?: string;
    role: ISocialRoomMember['role'];
    state: 'active' | 'invited';
    invitedBy: string;
    joinedAt?: Date;
  }): Promise<SocialMemberCreateResult> {
    const room = await roomModel().findOne({ roomId: input.roomId }).exec();
    if (!room) {
      return { status: 'room_not_found' };
    }
    if (room.state === 'disabled') {
      return { status: 'room_disabled' };
    }
    if ((input.role === 'owner') !== (input.userId === room.createdBy)) {
      return { status: 'conflict' };
    }
    const identity = await identityModel()
      .findOne({
        userId: input.userId,
        openIMUserId: input.openIMUserId,
        state: 'active',
      })
      .exec();
    if (!identity) {
      return { status: 'identity_not_active' };
    }

    const scope = { roomId: input.roomId, userId: input.userId };
    const existing = await memberModel().findOne(scope).exec();
    if (existing) {
      const member = toMemberRecord(existing);
      return sameMemberRequest(member, input)
        ? { status: 'existing', member }
        : { status: 'conflict' };
    }

    try {
      const member = await memberModel().create({ ...input, generation: 1 });
      return { status: 'created', member: toMemberRecord(member) };
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      const raced = await memberModel().findOne(scope).exec();
      if (!raced) {
        throw error;
      }
      const member = toMemberRecord(raced);
      return sameMemberRequest(member, input)
        ? { status: 'existing', member }
        : { status: 'conflict' };
    }
  }

  async function listSocialRoomMembers(input: {
    roomId: string;
    limit: number;
    cursor?: string;
  }): Promise<{
    members: SocialRoomMemberRecord[];
    nextCursor: string | null;
  }> {
    if (!Number.isInteger(input.limit) || input.limit < 1) {
      throw new RangeError('limit must be a positive integer');
    }
    const rows = await memberModel()
      .find({
        roomId: input.roomId,
        state: { $in: ['active', 'invited'] },
        ...(input.cursor ? { _id: { $gt: input.cursor } } : {}),
      })
      .sort({ _id: 1 })
      .limit(input.limit + 1)
      .exec();
    const page = rows.slice(0, input.limit);
    return {
      members: page.map(toMemberRecord),
      nextCursor:
        rows.length > input.limit && page.length > 0 ? page[page.length - 1]._id.toString() : null,
    };
  }

  async function listSocialRoomMemberScopes(input: {
    tenantId: string;
    groupId: string;
    userId: string;
    limit: number;
    cursor?: string;
  }): Promise<{ members: SocialRoomMemberScopeRecord[]; nextCursor: string | null }> {
    const validText = (value: unknown) =>
      typeof value === 'string' && value.length > 0 && value.trim() === value;
    const context = currentTenantScope();
    if (
      !validText(input.tenantId) ||
      !validText(input.groupId) ||
      !validText(input.userId) ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 100 ||
      (input.cursor !== undefined && !validText(input.cursor))
    ) {
      throw new Error('INVALID_SOCIAL_ROOM_MEMBER_SCOPE_QUERY');
    }
    if (
      context.kind !== 'system' &&
      (context.kind !== 'scoped' || context.tenantId !== input.tenantId)
    ) {
      throw new Error('SOCIAL_ROOM_MEMBER_SCOPE_REQUIRED');
    }
    const rows = await memberModel()
      .find({
        userId: input.userId,
        state: { $in: ['active', 'invited', 'removed'] },
        ...(input.cursor ? { roomId: { $gt: input.cursor } } : {}),
      })
      .sort({ roomId: 1 })
      .limit(input.limit + 1)
      .exec();
    const page = rows.slice(0, input.limit);
    const rooms = await roomModel()
      .find({
        roomId: { $in: page.map((member) => member.roomId) },
        state: { $in: ['active', 'provisioning'] },
        'scope.kind': 'leaf_group',
        'scope.tenantId': input.tenantId,
        'scope.groupId': input.groupId,
        openIMGroupId: { $type: 'string', $ne: '' },
      })
      .select({
        roomId: 1,
        openIMGroupId: 1,
        state: 1,
        createdBy: 1,
        idempotencyKey: 1,
        scope: 1,
        scopeRevision: 1,
      })
      .exec();
    const groups = new Map<
      string,
      { openIMGroupId: string; roomState: 'provisioning' | 'active' }
    >();
    for (const room of rooms) {
      try {
        const record = toRoomRecord(room);
        if (
          (record.state === 'active' || record.state === 'provisioning') &&
          record.scope?.kind === 'leaf_group' &&
          record.scope.tenantId === input.tenantId &&
          record.scope.groupId === input.groupId &&
          record.openIMGroupId
        ) {
          groups.set(record.roomId, {
            openIMGroupId: record.openIMGroupId,
            roomState: record.state,
          });
        }
      } catch {
        // A malformed persisted room never grants the revocation worker authority to mutate it.
      }
    }
    const members = page.flatMap((row) => {
      const room = groups.get(row.roomId);
      const member = toMemberRecord(row);
      if (!room || (member.tenantId !== undefined && member.tenantId !== input.tenantId)) {
        return [];
      }
      return [{ member, ...room }];
    });
    return {
      members,
      nextCursor:
        rows.length > input.limit && page.length > 0 ? page[page.length - 1].roomId : null,
    };
  }

  async function activateSocialRoomMember(input: {
    roomId: string;
    userId: string;
    joinedAt: Date;
  }): Promise<SocialTransitionResult<SocialRoomMemberRecord>> {
    if (await roomModel().exists({ roomId: input.roomId, scope: { $exists: true } })) {
      throw new Error('SOCIAL_MEMBER_CAS_REQUIRED');
    }
    let member = await memberModel()
      .findOneAndUpdate(
        {
          roomId: input.roomId,
          userId: input.userId,
          state: 'invited',
          generation: { $type: 'number' },
          sync: { $exists: false },
        },
        {
          $set: { state: 'active', joinedAt: input.joinedAt },
          $unset: { removedAt: 1 },
          $inc: { generation: 1 },
        },
        { new: true },
      )
      .exec();
    if (!member) {
      member = await memberModel()
        .findOneAndUpdate(
          {
            roomId: input.roomId,
            userId: input.userId,
            state: 'invited',
            generation: { $exists: false },
            sync: { $exists: false },
          },
          { $set: { state: 'active', joinedAt: input.joinedAt }, $unset: { removedAt: 1 } },
          { new: true },
        )
        .exec();
    }
    if (member) {
      return { status: 'updated', record: toMemberRecord(member) };
    }
    const existing = await memberModel()
      .findOne({ roomId: input.roomId, userId: input.userId })
      .exec();
    if (!existing) {
      return { status: 'not_found' };
    }
    if (existing.sync !== undefined) throw new Error('SOCIAL_MEMBER_SYNC_PENDING');
    return existing.state === 'active'
      ? { status: 'already_applied', record: toMemberRecord(existing) }
      : { status: 'conflict' };
  }

  async function reinviteSocialRoomMember(input: {
    roomId: string;
    userId: string;
    tenantId: string;
    openIMUserId: string;
    at: Date;
  }): Promise<SocialTransitionResult<SocialRoomMemberRecord>> {
    const validText = (value: unknown) =>
      typeof value === 'string' && value.length > 0 && value.trim() === value;
    if (
      !validText(input.roomId) ||
      !validText(input.userId) ||
      !validText(input.tenantId) ||
      !validText(input.openIMUserId) ||
      !(input.at instanceof Date) ||
      !Number.isFinite(input.at.getTime())
    ) {
      throw new Error('INVALID_SOCIAL_MEMBER_REINVITE');
    }
    const room = await getSocialRoom(input.roomId);
    if (
      !room ||
      room.state !== 'active' ||
      room.scope?.kind !== 'leaf_group' ||
      room.scope.tenantId !== input.tenantId ||
      !room.openIMGroupId
    ) {
      return { status: 'conflict' };
    }
    const updated = await memberModel()
      .findOneAndUpdate(
        {
          roomId: input.roomId,
          userId: input.userId,
          tenantId: input.tenantId,
          openIMUserId: input.openIMUserId,
          role: 'member',
          state: 'removed',
          generation: { $type: 'number' },
          sync: { $exists: false },
        },
        {
          $set: { state: 'invited' },
          $unset: { joinedAt: 1, removedAt: 1 },
          $inc: { generation: 1 },
        },
        { new: true },
      )
      .exec();
    if (updated) return { status: 'updated', record: toMemberRecord(updated) };
    const current = await memberModel()
      .findOne({ roomId: input.roomId, userId: input.userId })
      .exec();
    return current ? { status: 'conflict' } : { status: 'not_found' };
  }

  async function removeSocialRoomMember(input: {
    roomId: string;
    userId: string;
    removedAt: Date;
  }): Promise<SocialMemberRemovalResult> {
    if (await roomModel().exists({ roomId: input.roomId, scope: { $exists: true } })) {
      throw new Error('SOCIAL_MEMBER_CAS_REQUIRED');
    }
    const member = await memberModel()
      .findOne({ roomId: input.roomId, userId: input.userId })
      .exec();
    if (!member) {
      return 'not_found';
    }
    if (member.sync !== undefined) throw new Error('SOCIAL_MEMBER_SYNC_PENDING');
    if (member.role === 'owner' && member.state !== 'removed') {
      return 'owner';
    }
    if (member.state === 'removed') {
      return 'already_removed';
    }
    const update = await memberModel().updateOne(
      {
        roomId: input.roomId,
        userId: input.userId,
        role: { $ne: 'owner' },
        state: { $ne: 'removed' },
        sync: { $exists: false },
      },
      {
        $set: { state: 'removed', removedAt: input.removedAt },
        ...(member.generation != null ? { $inc: { generation: 1 } } : {}),
      },
    );
    if (update.modifiedCount > 0) return 'removed';
    const latest = await memberModel()
      .findOne({ roomId: input.roomId, userId: input.userId })
      .exec();
    if (latest && latest.sync !== undefined) throw new Error('SOCIAL_MEMBER_SYNC_PENDING');
    return latest?.state === 'removed' ? 'already_removed' : 'not_found';
  }

  async function transitionSocialRoomMember(input: {
    roomId: string;
    userId: string;
    expectedGeneration: number;
    from: 'invited' | 'active';
    to: 'active' | 'removed';
    at: Date;
  }): Promise<'updated' | 'conflict_or_missing'> {
    const validText = (value: unknown) =>
      typeof value === 'string' && value.length > 0 && value.trim() === value;
    if (
      !validText(input.roomId) ||
      !validText(input.userId) ||
      !Number.isSafeInteger(input.expectedGeneration) ||
      input.expectedGeneration < 1 ||
      !(input.at instanceof Date) ||
      !Number.isFinite(input.at.getTime()) ||
      !(
        (input.from === 'invited' && input.to === 'active') ||
        ((input.from === 'invited' || input.from === 'active') && input.to === 'removed')
      )
    ) {
      throw new Error('INVALID_SOCIAL_MEMBER_TRANSITION');
    }
    const update =
      input.to === 'active'
        ? {
            $set: { state: 'active', joinedAt: input.at },
            $unset: { removedAt: 1 },
            $inc: { generation: 1 },
          }
        : { $set: { state: 'removed', removedAt: input.at }, $inc: { generation: 1 } };
    const result = await memberModel()
      .updateOne(
        {
          roomId: input.roomId,
          userId: input.userId,
          role: { $ne: 'owner' },
          state: input.from,
          generation: input.expectedGeneration,
          sync: { $exists: false },
        },
        update,
      )
      .exec();
    return result.modifiedCount === 1 ? 'updated' : 'conflict_or_missing';
  }

  function validateSync(input: SocialMemberSyncInput) {
    const valid = (v: unknown) =>
      typeof v === 'string' && v.length > 0 && v.length <= 255 && v.trim() === v;
    if (
      !valid(input.roomId) ||
      !valid(input.userId) ||
      !valid(input.operationId) ||
      !Number.isSafeInteger(input.expectedGeneration) ||
      input.expectedGeneration < 1 ||
      !(input.at instanceof Date) ||
      !Number.isFinite(input.at.getTime()) ||
      !(
        (input.from === 'invited' && input.to === 'active') ||
        ((input.from === 'invited' || input.from === 'active') && input.to === 'removed')
      )
    )
      throw new Error('INVALID_SOCIAL_MEMBER_SYNC');
  }
  async function beginSocialRoomMemberSync(input: SocialMemberSyncInput) {
    validateSync(input);
    const room = await getSocialRoom(input.roomId);
    if (!room || room.state !== 'active' || !room.scope || !room.openIMGroupId)
      return 'conflict_or_missing' as const;
    const result = await memberModel()
      .updateOne(
        {
          roomId: input.roomId,
          userId: input.userId,
          ...(input.to === 'active' ? { role: { $ne: 'owner' } } : {}),
          state: input.from,
          generation: input.expectedGeneration,
          sync: { $exists: false },
        },
        {
          $set: {
            sync: {
              operationId: input.operationId,
              from: input.from,
              to: input.to,
              generation: input.expectedGeneration,
              startedAt: input.at,
            },
          },
        },
      )
      .setOptions({ writeConcern: { w: 'majority', j: true } })
      .exec();
    return result.modifiedCount === 1 ? ('started' as const) : ('conflict_or_missing' as const);
  }
  async function supersedeSocialRoomMemberInviteForRevocation(input: SocialMemberSyncInput) {
    validateSync(input);
    if (input.from !== 'invited' || input.to !== 'removed')
      throw new Error('INVALID_SOCIAL_MEMBER_REVOCATION');
    const room = await getSocialRoom(input.roomId);
    if (!room || room.state !== 'active' || !room.scope || !room.openIMGroupId)
      return 'conflict_or_missing' as const;
    const result = await memberModel()
      .updateOne(
        {
          roomId: input.roomId,
          userId: input.userId,
          role: 'member',
          state: 'invited',
          generation: input.expectedGeneration,
          'sync.from': 'invited',
          'sync.to': 'active',
          'sync.generation': input.expectedGeneration,
        },
        {
          $set: {
            sync: {
              operationId: input.operationId,
              from: 'invited',
              to: 'removed',
              generation: input.expectedGeneration,
              startedAt: input.at,
            },
          },
        },
      )
      .setOptions({ writeConcern: { w: 'majority', j: true } })
      .exec();
    return result.modifiedCount === 1 ? ('started' as const) : ('conflict_or_missing' as const);
  }
  async function completeSocialRoomMemberSync(input: SocialMemberSyncInput) {
    validateSync(input);
    const set =
      input.to === 'active'
        ? { state: 'active', joinedAt: input.at }
        : { state: 'removed', removedAt: input.at };
    const result = await memberModel()
      .updateOne(
        {
          roomId: input.roomId,
          userId: input.userId,
          ...(input.to === 'active' ? { role: { $ne: 'owner' } } : {}),
          state: input.from,
          generation: input.expectedGeneration,
          'sync.operationId': input.operationId,
          'sync.from': input.from,
          'sync.to': input.to,
          'sync.generation': input.expectedGeneration,
        },
        {
          $set: set,
          $unset: { sync: 1, ...(input.to === 'active' ? { removedAt: 1 } : {}) },
          $inc: { generation: 1 },
        },
      )
      .setOptions({ writeConcern: { w: 'majority', j: true } })
      .exec();
    return result.modifiedCount === 1 ? ('updated' as const) : ('conflict_or_missing' as const);
  }
  async function abortSocialRoomMemberSync(input: SocialMemberSyncInput) {
    validateSync(input);
    if (input.from !== 'invited' || input.to !== 'active')
      throw new Error('INVALID_SOCIAL_MEMBER_SYNC_ABORT');
    const result = await memberModel()
      .updateOne(
        {
          roomId: input.roomId,
          userId: input.userId,
          role: { $ne: 'owner' },
          state: 'invited',
          generation: input.expectedGeneration,
          'sync.operationId': input.operationId,
          'sync.from': 'invited',
          'sync.to': 'active',
          'sync.generation': input.expectedGeneration,
        },
        { $unset: { sync: 1 } },
      )
      .setOptions({ writeConcern: { w: 'majority', j: true } })
      .exec();
    return result.modifiedCount === 1 ? ('aborted' as const) : ('conflict_or_missing' as const);
  }
  async function listPendingSocialRoomMemberSync(input: {
    roomId: string;
    limit: number;
    cursor?: string;
  }) {
    const valid = (v: unknown) =>
      typeof v === 'string' && v.length > 0 && v.length <= 255 && v.trim() === v;
    if (
      !valid(input.roomId) ||
      !Number.isSafeInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > 100 ||
      (input.cursor !== undefined && !valid(input.cursor))
    )
      throw new Error('INVALID_SOCIAL_MEMBER_SYNC_QUERY');
    const rows = await memberModel()
      .find({
        roomId: input.roomId,
        sync: { $exists: true },
        ...(input.cursor ? { userId: { $gt: input.cursor } } : {}),
      })
      .sort({ userId: 1 })
      .limit(input.limit + 1)
      .exec();
    const page = rows.slice(0, input.limit).map(toMemberRecord);
    return {
      members: page,
      nextCursor: rows.length > input.limit ? page[page.length - 1].userId : null,
    };
  }

  return {
    getUniqueActiveSocialHubAddress,
    getSocialHubAddress,
    reserveSocialHubAddress,
    getActiveSocialHubAddress,
    getUniqueActiveSocialHubAddressByAddress,
    revokeSocialHubAddress,
    getSocialIdentity,
    getActiveSocialIdentityByOpenIMUserId,
    hasSocialIdentityByOpenIMUserId,
    getActiveSocialIdentityForHubSeed,
    reserveSocialIdentity,
    activateSocialIdentity,
    getSocialRoom,
    listPendingSocialRooms,
    listActiveSocialRooms,
    getSocialRoomMember,
    reserveSocialRoom,
    bindSocialRoomOpenIMGroup,
    activateSocialRoom,
    beginScopedGroupProvisioning,
    disableRevokedProvisioningSocialRoom,
    activateScopedSocialRoom,
    createSocialRoomMember,
    activateSocialRoomMember,
    reinviteSocialRoomMember,
    listSocialRoomMembers,
    listSocialRoomMemberScopes,
    removeSocialRoomMember,
    transitionSocialRoomMember,
    beginSocialRoomMemberSync,
    supersedeSocialRoomMemberInviteForRevocation,
    completeSocialRoomMemberSync,
    abortSocialRoomMemberSync,
    listPendingSocialRoomMemberSync,
  };
}
