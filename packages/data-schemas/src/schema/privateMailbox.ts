import { Schema } from 'mongoose';
import type { IPrivateMailboxDocument } from '~/types/privateMailbox';

const privateMailboxSchema: Schema<IPrivateMailboxDocument> = new Schema<IPrivateMailboxDocument>(
  {
    tenantId: { type: String, required: true, trim: true, index: true },
    ownerUserId: { type: String, required: true, trim: true, index: true },
    emailAddress: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 320,
      match: /^[^@\s]+@[^@\s]+$/,
    },
    authMode: { type: String, required: true, enum: ['password', 'oauth2'] },
    sealedCredential: { type: String, select: false },
    signInTicketHash: { type: String, select: false },
    signInTicketExpiresAt: { type: Date, select: false },
    active: { type: Boolean, required: true },
    revision: { type: Number, required: true, min: 1 },
    aiReviewMode: { type: String, enum: ['risk_policy', 'manual_review'] },
  },
  { timestamps: true, minimize: false },
);

privateMailboxSchema.index(
  { tenantId: 1, emailAddress: 1 },
  { unique: true, partialFilterExpression: { active: true } },
);

export default privateMailboxSchema;
