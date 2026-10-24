import type { Model } from 'mongoose';
import type { ActionLogRecord, ActionIdentityRecord } from '../types/actionGovernance';
import schema, { actionIdentitySchema } from '../schema/actionLog';
import { applyTenantIsolation } from './plugins/tenantIsolation';

export function createActionLogModel(mongoose: typeof import('mongoose')): Model<ActionLogRecord> {
  applyTenantIsolation(schema);
  return mongoose.models.ActionLog || mongoose.model<ActionLogRecord>('ActionLog', schema);
}

export function createActionIdentityModel(
  mongoose: typeof import('mongoose'),
): Model<ActionIdentityRecord> {
  applyTenantIsolation(actionIdentitySchema);
  return (
    mongoose.models.ActionIdentity ||
    mongoose.model<ActionIdentityRecord>('ActionIdentity', actionIdentitySchema)
  );
}
