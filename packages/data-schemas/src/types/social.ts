import type { Document } from 'mongoose';

export const SOCIAL_ROOM_STATES = ['provisioning', 'active', 'disabled'] as const;
export type SocialRoomState = (typeof SOCIAL_ROOM_STATES)[number];

export const SOCIAL_ROOM_MEMBER_ROLES = ['owner', 'member'] as const;
export type SocialRoomMemberRole = (typeof SOCIAL_ROOM_MEMBER_ROLES)[number];

export const SOCIAL_ROOM_MEMBER_STATES = ['invited', 'active', 'removed'] as const;
export type SocialRoomMemberState = (typeof SOCIAL_ROOM_MEMBER_STATES)[number];

export const SOCIAL_IDENTITY_STATES = ['provisioning', 'active', 'disabled'] as const;
export type SocialIdentityState = (typeof SOCIAL_IDENTITY_STATES)[number];

/** Server-owned mapping from the authenticated RiverChat/LEAF account to OpenIM. */
export interface ISocialIdentity extends Document {
  userId: string;
  openIMUserId: string;
  state: SocialIdentityState;
  provisionedAt?: Date;
  disabledAt?: Date;
}

/** RiverChat metadata for an OpenIM room; membership is recorded separately. */
export interface ISocialRoom extends Document {
  roomId: string;
  openIMGroupId?: string;
  createdBy: string;
  idempotencyKey: string;
  sourceConversationId?: string;
  state: SocialRoomState;
  title?: string;
}

export interface ISocialRoomMember extends Document {
  roomId: string;
  userId: string;
  openIMUserId: string;
  /** Audit metadata only; never an authorization boundary for cross-company rooms. */
  tenantId?: string;
  role: SocialRoomMemberRole;
  state: SocialRoomMemberState;
  invitedBy: string;
  joinedAt?: Date;
  removedAt?: Date;
}

/** Explicit allowlist mapping for Hub's opaque sender/recipient addresses. */
export interface ISocialHubAddress extends Document {
  tenantId: string;
  hubAddress: string;
  openIMUserId: string;
  status: 'active' | 'revoked';
  createdBy: string;
  revokedAt?: Date;
}
