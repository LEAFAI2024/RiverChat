import { Schema } from 'mongoose';
import type { ISocialRoom } from '~/types';
import { SOCIAL_ROOM_STATES } from '~/types/social';

const socialRoomSchema: Schema<ISocialRoom> = new Schema(
  {
    roomId: { type: String, required: true, immutable: true },
    openIMGroupId: { type: String },
    createdBy: { type: String, required: true, immutable: true },
    idempotencyKey: { type: String, required: true, immutable: true },
    sourceConversationId: { type: String, immutable: true },
    state: { type: String, enum: SOCIAL_ROOM_STATES, required: true, default: 'provisioning' },
    title: { type: String, trim: true, maxlength: 120 },
  },
  { timestamps: true },
);

socialRoomSchema.index({ roomId: 1 }, { unique: true });
socialRoomSchema.index({ openIMGroupId: 1 }, { unique: true, sparse: true });
socialRoomSchema.index({ createdBy: 1, idempotencyKey: 1 }, { unique: true });
socialRoomSchema.index({ state: 1, updatedAt: 1 });

export default socialRoomSchema;
