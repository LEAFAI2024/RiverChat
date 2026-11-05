import { Schema } from 'mongoose';
import type { IMailboxAddressClaimDocument } from '~/types/mailboxAddressClaim';

export const MAILBOX_ADDRESS_CLAIMS_COLLECTION = 'mailboxaddressclaims';

const mailboxAddressClaimSchema: Schema<IMailboxAddressClaimDocument> =
  new Schema<IMailboxAddressClaimDocument>(
    {
      tenantId: { type: String, required: true, trim: true, maxlength: 128 },
      canonicalAddress: {
        type: String,
        required: true,
        trim: true,
        lowercase: true,
        maxlength: 320,
      },
      mailboxType: { type: String, required: true, enum: ['company', 'private'] },
      mailboxId: { type: String, required: true, trim: true, maxlength: 128 },
      ownerUserId: { type: String, trim: true, maxlength: 128 },
      state: { type: String, required: true, enum: ['active', 'disabled', 'revoked'] },
      revision: { type: Number, required: true, min: 1, default: 1 },
    },
    { timestamps: true, minimize: false, collection: MAILBOX_ADDRESS_CLAIMS_COLLECTION },
  );

mailboxAddressClaimSchema.index({ tenantId: 1, canonicalAddress: 1 }, { unique: true });

export default mailboxAddressClaimSchema;
