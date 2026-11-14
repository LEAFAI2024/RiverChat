import { Schema } from 'mongoose';
import type { ISocialHubAddress } from '~/types/social';

const socialHubAddressSchema: Schema<ISocialHubAddress> = new Schema(
  {
    tenantId: { type: String, required: true, immutable: true },
    hubAddress: { type: String, required: true, immutable: true },
    openIMUserId: { type: String, required: true, immutable: true },
    status: { type: String, enum: ['active', 'revoked'], required: true, default: 'active' },
    createdBy: { type: String, required: true, immutable: true },
    revokedAt: { type: Date },
  },
  { timestamps: true },
);

socialHubAddressSchema.index({ tenantId: 1, hubAddress: 1 }, { unique: true });
socialHubAddressSchema.index({ tenantId: 1, openIMUserId: 1, status: 1 });
socialHubAddressSchema.index({ status: 1, updatedAt: 1 });

export default socialHubAddressSchema;
