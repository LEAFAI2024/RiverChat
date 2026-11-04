import { Model } from 'mongoose';
import type { IMailboxAddressClaimDocument } from '~/types/mailboxAddressClaim';
import { applyTenantIsolation } from '~/models/plugins/tenantIsolation';
import mailboxAddressClaimSchema from '~/schema/mailboxAddressClaim';

export function createMailboxAddressClaimModel(
  mongoose: typeof import('mongoose'),
): Model<IMailboxAddressClaimDocument> {
  applyTenantIsolation(mailboxAddressClaimSchema);
  return (
    mongoose.models.MailboxAddressClaim ||
    mongoose.model<IMailboxAddressClaimDocument>('MailboxAddressClaim', mailboxAddressClaimSchema)
  );
}
