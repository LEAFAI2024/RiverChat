import type { Model } from 'mongoose';
import type { ActionPolicyRecord } from '../types/actionGovernance';
import { applyTenantIsolation } from './plugins/tenantIsolation';
import schema from '../schema/actionPolicy';

export function createActionPolicyModel(
  mongoose: typeof import('mongoose'),
): Model<ActionPolicyRecord> {
  applyTenantIsolation(schema);
  return mongoose.models.ActionPolicy || mongoose.model<ActionPolicyRecord>('ActionPolicy', schema);
}
