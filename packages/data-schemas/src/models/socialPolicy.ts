import { Schema } from 'mongoose';
import type { Model } from 'mongoose';

interface SocialPolicyDocument {
  tenantId: string;
  revision: number;
  rules: unknown[];
  updatedBy: string;
  updatedAt: Date;
}

const policySchema = new Schema(
  {
    tenantId: { type: String, required: true, immutable: true },
    revision: { type: Number, required: true },
    rules: { type: [Schema.Types.Mixed], required: true },
    updatedBy: { type: String, required: true },
    updatedAt: { type: Date, required: true },
  },
  { versionKey: false },
);
policySchema.index({ tenantId: 1 }, { unique: true });

export function createSocialPolicyModel(
  mongoose: typeof import('mongoose'),
): Model<SocialPolicyDocument> {
  return (
    (mongoose.models.SocialPolicy as Model<SocialPolicyDocument> | undefined) ??
    mongoose.model<SocialPolicyDocument>('SocialPolicy', policySchema)
  );
}
