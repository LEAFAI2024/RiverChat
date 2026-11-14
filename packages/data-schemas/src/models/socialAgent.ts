import { Schema } from 'mongoose';
import type { Model } from 'mongoose';

interface SocialAgentDocument {
  tenantId: string;
  agentId: string;
  definitionId?: string;
  openIMUserId: string;
  ownerUserId: string;
  state: 'provisioning' | 'active' | 'disabled';
  revision: number;
  delegations: unknown[];
  updatedBy: string;
  updatedAt: Date;
}

const socialAgentSchema = new Schema(
  {
    tenantId: { type: String, required: true, immutable: true },
    agentId: { type: String, required: true, immutable: true },
    definitionId: { type: String, immutable: true },
    openIMUserId: { type: String, required: true, immutable: true },
    ownerUserId: { type: String, required: true, immutable: true },
    state: { type: String, required: true },
    revision: { type: Number, required: true },
    delegations: { type: [Schema.Types.Mixed], required: true },
    updatedBy: { type: String, required: true },
    updatedAt: { type: Date, required: true },
  },
  { versionKey: false },
);
socialAgentSchema.index({ tenantId: 1, agentId: 1 }, { unique: true });
socialAgentSchema.index(
  { tenantId: 1, ownerUserId: 1, definitionId: 1 },
  { unique: true, partialFilterExpression: { definitionId: { $type: 'string' } } },
);
socialAgentSchema.index({ openIMUserId: 1 }, { unique: true });

export function createSocialAgentModel(
  mongoose: typeof import('mongoose'),
): Model<SocialAgentDocument> {
  return (
    (mongoose.models.SocialAgent as Model<SocialAgentDocument> | undefined) ??
    mongoose.model<SocialAgentDocument>('SocialAgent', socialAgentSchema)
  );
}
