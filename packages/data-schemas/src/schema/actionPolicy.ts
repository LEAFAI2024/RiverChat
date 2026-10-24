import { Schema } from 'mongoose';
import type { ActionPolicyRecord } from '../types/actionGovernance';

const actionPolicySchema = new Schema<ActionPolicyRecord>(
  {
    tenantId: { type: String, required: true, immutable: true },
    scopeType: {
      type: String,
      enum: ['group', 'role', 'project'],
      required: true,
      immutable: true,
    },
    scopeId: { type: String, required: true, immutable: true },
    version: { type: Number, required: true, min: 1, immutable: true },
    payload: { type: String, required: true, immutable: true },
    previous: { type: String, default: null, immutable: true },
    updatedBy: { type: String, required: true, immutable: true },
    updatedAt: { type: Date, required: true, immutable: true },
  },
  { strict: 'throw', versionKey: false },
);
actionPolicySchema.index({ tenantId: 1, scopeType: 1, scopeId: 1, version: 1 }, { unique: true });
export default actionPolicySchema;
