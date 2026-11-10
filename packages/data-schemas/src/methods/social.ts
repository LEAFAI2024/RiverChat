import type { Model } from 'mongoose';
import type { ISocialHubAddress, ISocialIdentity, ISocialRoom, ISocialRoomMember } from '~/types';
import { createSocialRoomMemberModel } from '~/models/socialRoomMember';
import { createSocialHubAddressModel } from '~/models/socialHubAddress';
import { createSocialIdentityModel } from '~/models/socialIdentity';
import { createSocialRoomModel } from '~/models/socialRoom';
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
  | { status: 'created' | 'existing'; record: SocialHubAddressRecord }
  | { status: 'conflict' };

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
};

export type SocialIdentityReservation =
  | { status: 'created' | 'existing'; identity: SocialIdentityRecord }
  | { status: 'conflict' };

export type SocialRoomReservation =
  | { status: 'created' | 'existing'; room: SocialRoomRecord }
  | { status: 'conflict' };

export type SocialTransitionResult<T> =
  | { status: 'updated' | 'already_applied'; record: T }
  | { status: 'not_found' | 'conflict' };

export type SocialMemberCreateResult =
  | { status: 'created' | 'existing'; member: SocialRoomMemberRecord }
  | {
      status: 'identity_not_active' | 'room_not_found' | 'room_disabled' | 'conflict';
    };

export type SocialMemberRemovalResult = 'removed' | 'already_removed' | 'not_found' | 'owner';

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
  revokeSocialHubAddress(input: {
    tenantId: string;
    hubAddress: string;
    revokedAt: Date;
  }): Promise<'revoked' | 'already_revoked' | 'not_found'>;
  getSocialIdentity(userId: string): Promise<SocialIdentityRecord | null>;
  getActiveSocialIdentityByOpenIMUserId(openIMUserId: string): Promise<SocialIdentityRecord | null>;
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
  }): Promise<SocialRoomReservation>;
  bindSocialRoomOpenIMGroup(input: {
    roomId: string;
    openIMGroupId: string;
  }): Promise<SocialTransitionResult<SocialRoomRecord>>;
  activateSocialRoom(roomId: string): Promise<SocialTransitionResult<SocialRoomRecord>>;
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
  listSocialRoomMembers(input: {
    roomId: string;
    limit: number;
    cursor?: string;
  }): Promise<{ members: SocialRoomMemberRecord[]; nextCursor: string | null }>;
  removeSocialRoomMember(input: {
    roomId: string;
    userId: string;
    removedAt: Date;
  }): Promise<SocialMemberRemovalResult>;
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
  return {
    roomId: row.roomId,
    ...(row.openIMGroupId != null ? { openIMGroupId: row.openIMGroupId } : {}),
    createdBy: row.createdBy,
    idempotencyKey: row.idempotencyKey,
    ...(row.sourceConversationId != null ? { sourceConversationId: row.sourceConversationId } : {}),
    state: row.state,
    ...(row.title != null ? { title: row.title } : {}),
  };
}

function toMemberRecord(row: ISocialRoomMember): SocialRoomMemberRecord {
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
    room.roomId === input.roomId &&
    room.title === input.title &&
    room.sourceConversationId === input.sourceConversationId
  );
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
  }): Promise<SocialRoomReservation> {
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
        ...input,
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
    const activated = await roomModel()
      .findOneAndUpdate(
        { roomId, state: 'provisioning', openIMGroupId: { $exists: true } },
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
    return existing.state === 'active' && existing.openIMGroupId
      ? { status: 'already_applied', record: toRoomRecord(existing) }
      : { status: 'conflict' };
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
      const member = await memberModel().create(input);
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

  async function activateSocialRoomMember(input: {
    roomId: string;
    userId: string;
    joinedAt: Date;
  }): Promise<SocialTransitionResult<SocialRoomMemberRecord>> {
    const member = await memberModel()
      .findOneAndUpdate(
        { roomId: input.roomId, userId: input.userId, state: 'invited' },
        {
          $set: { state: 'active', joinedAt: input.joinedAt },
          $unset: { removedAt: 1 },
        },
        { new: true },
      )
      .exec();
    if (member) {
      return { status: 'updated', record: toMemberRecord(member) };
    }
    const existing = await memberModel()
      .findOne({ roomId: input.roomId, userId: input.userId })
      .exec();
    if (!existing) {
      return { status: 'not_found' };
    }
    return existing.state === 'active'
      ? { status: 'already_applied', record: toMemberRecord(existing) }
      : { status: 'conflict' };
  }

  async function removeSocialRoomMember(input: {
    roomId: string;
    userId: string;
    removedAt: Date;
  }): Promise<SocialMemberRemovalResult> {
    const member = await memberModel()
      .findOne({ roomId: input.roomId, userId: input.userId })
      .exec();
    if (!member) {
      return 'not_found';
    }
    if (member.role === 'owner' && member.state !== 'removed') {
      return 'owner';
    }
    if (member.state === 'removed') {
      return 'already_removed';
    }
    const update = await memberModel().updateOne(
      { roomId: input.roomId, userId: input.userId, state: { $ne: 'removed' } },
      { $set: { state: 'removed', removedAt: input.removedAt } },
    );
    return update.modifiedCount > 0 ? 'removed' : 'already_removed';
  }

  return {
    getUniqueActiveSocialHubAddress,
    getSocialHubAddress,
    reserveSocialHubAddress,
    getActiveSocialHubAddress,
    revokeSocialHubAddress,
    getSocialIdentity,
    getActiveSocialIdentityByOpenIMUserId,
    getActiveSocialIdentityForHubSeed,
    reserveSocialIdentity,
    activateSocialIdentity,
    getSocialRoom,
    listActiveSocialRooms,
    getSocialRoomMember,
    reserveSocialRoom,
    bindSocialRoomOpenIMGroup,
    activateSocialRoom,
    createSocialRoomMember,
    activateSocialRoomMember,
    listSocialRoomMembers,
    removeSocialRoomMember,
  };
}
