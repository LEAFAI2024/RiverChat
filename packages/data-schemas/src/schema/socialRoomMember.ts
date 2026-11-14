import { Schema } from 'mongoose';
import type { ISocialRoomMember } from '~/types/social';
import { SOCIAL_ROOM_MEMBER_ROLES, SOCIAL_ROOM_MEMBER_STATES } from '~/types/social';

const socialRoomMemberSchema: Schema<ISocialRoomMember> = new Schema(
  {
    roomId: { type: String, required: true, immutable: true },
    userId: { type: String, required: true, immutable: true },
    openIMUserId: { type: String, required: true, immutable: true },
    tenantId: { type: String },
    role: { type: String, enum: SOCIAL_ROOM_MEMBER_ROLES, required: true, default: 'member' },
    state: { type: String, enum: SOCIAL_ROOM_MEMBER_STATES, required: true, default: 'invited' },
    invitedBy: { type: String, required: true, immutable: true },
    joinedAt: { type: Date },
    removedAt: { type: Date },
    generation: { type: Number, min: 1 },
    sync: {
      type: new Schema(
        {
          operationId: { type: String, required: true },
          from: { type: String, enum: ['invited', 'active'], required: true },
          to: { type: String, enum: ['active', 'removed'], required: true },
          generation: { type: Number, min: 1, required: true },
          startedAt: { type: Date, required: true },
        },
        { _id: false },
      ),
      default: undefined,
    },
  },
  { timestamps: true },
);

socialRoomMemberSchema.index({ roomId: 1, userId: 1 }, { unique: true });
socialRoomMemberSchema.index({ userId: 1, state: 1, updatedAt: -1 });
socialRoomMemberSchema.index({ roomId: 1, state: 1, createdAt: 1 });

export default socialRoomMemberSchema;
