import { Schema } from 'mongoose';
import type { ISocialIdentity } from '~/types/social';
import { SOCIAL_IDENTITY_STATES } from '~/types/social';

const socialIdentitySchema: Schema<ISocialIdentity> = new Schema(
  {
    userId: { type: String, required: true, immutable: true },
    openIMUserId: { type: String, required: true, immutable: true },
    state: { type: String, enum: SOCIAL_IDENTITY_STATES, required: true, default: 'provisioning' },
    provisionedAt: { type: Date },
    disabledAt: { type: Date },
  },
  { timestamps: true },
);

socialIdentitySchema.index({ userId: 1 }, { unique: true });
socialIdentitySchema.index({ openIMUserId: 1 }, { unique: true });
socialIdentitySchema.index({ state: 1, updatedAt: 1 });

export default socialIdentitySchema;
