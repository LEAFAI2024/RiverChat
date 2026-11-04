import { Model } from 'mongoose';
import type { IPrivateMailboxDocument } from '~/types/privateMailbox';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import privateMailboxSchema from '~/schema/privateMailbox';

export function createPrivateMailboxModel(
  mongoose: typeof import('mongoose'),
): Model<IPrivateMailboxDocument> {
  applyTenantIsolation(privateMailboxSchema);
  return (
    mongoose.models.PrivateMailbox ||
    mongoose.model<IPrivateMailboxDocument>('PrivateMailbox', privateMailboxSchema)
  );
}
