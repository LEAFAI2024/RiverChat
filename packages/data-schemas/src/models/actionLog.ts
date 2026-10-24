import type { Model } from 'mongoose';
import type { ActionLogRecord } from '../types/actionGovernance';
import { applyTenantIsolation } from './plugins/tenantIsolation';
import schema from '../schema/actionLog';

export function createActionLogModel(mongoose: typeof import('mongoose')): Model<ActionLogRecord> {
  applyTenantIsolation(schema);
  return mongoose.models.ActionLog || mongoose.model<ActionLogRecord>('ActionLog', schema);
}
