import { Model } from 'mongoose';
import type { ICompanyMailboxDocument } from '~/types/companyMailbox';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import companyMailboxSchema from '~/schema/companyMailbox';

export function createCompanyMailboxModel(
  mongoose: typeof import('mongoose'),
): Model<ICompanyMailboxDocument> {
  applyTenantIsolation(companyMailboxSchema);
  return (
    mongoose.models.CompanyMailbox ||
    mongoose.model<ICompanyMailboxDocument>('CompanyMailbox', companyMailboxSchema)
  );
}
