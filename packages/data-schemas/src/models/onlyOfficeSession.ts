import type { Model } from 'mongoose';
import type { IOnlyOfficeSession } from '~/types';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import onlyOfficeSessionSchema from '~/schema/onlyOfficeSession';

export function createOnlyOfficeSessionModel(
  mongoose: typeof import('mongoose'),
): Model<IOnlyOfficeSession> {
  applyTenantIsolation(onlyOfficeSessionSchema);
  return (
    mongoose.models.OnlyOfficeSession ||
    mongoose.model<IOnlyOfficeSession>('OnlyOfficeSession', onlyOfficeSessionSchema)
  );
}
