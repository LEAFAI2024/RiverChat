import { Schema } from 'mongoose';
import type { ICompanyMailboxDocument } from '~/types/companyMailbox';

const grantSchema = new Schema(
  {
    groupId: { type: Schema.Types.ObjectId, ref: 'Group', required: true },
    userIds: [{ type: Schema.Types.ObjectId, ref: 'User', required: true }],
  },
  { _id: false },
);

const grantEventSchema = new Schema(
  {
    groupId: { type: Schema.Types.ObjectId, ref: 'Group', required: true },
    addedUserIds: [{ type: Schema.Types.ObjectId, ref: 'User', required: true }],
    removedUserIds: [{ type: Schema.Types.ObjectId, ref: 'User', required: true }],
    changedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    reason: { type: String, required: true, maxlength: 1000 },
    occurredAt: { type: Date, required: true },
  },
  { _id: false },
);

const companyMailboxSchema: Schema<ICompanyMailboxDocument> = new Schema<ICompanyMailboxDocument>(
  {
    tenantId: { type: String, index: true },
    displayName: { type: String, required: true, trim: true, maxlength: 120 },
    emailAddress: { type: String, required: true, trim: true, lowercase: true, maxlength: 320 },
    imapHost: { type: String, required: true, trim: true, maxlength: 255 },
    imapPort: { type: Number, required: true, min: 1, max: 65535 },
    imapSecure: { type: Boolean, required: true },
    smtpHost: { type: String, required: true, trim: true, maxlength: 255 },
    smtpPort: { type: Number, required: true, min: 1, max: 65535 },
    smtpSecure: { type: Boolean, required: true },
    authUsername: { type: String, required: true, trim: true, maxlength: 320 },
    encryptedAuthSecret: { type: String, required: true, select: false },
    credentialPresent: { type: Boolean, required: true, default: true },
    grants: { type: [grantSchema], default: [] },
    grantHistory: { type: [grantEventSchema], default: [] },
    active: { type: Boolean, required: true, default: true },
    revision: { type: Number, required: true, default: 1, min: 1 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, minimize: false },
);

companyMailboxSchema.index({ tenantId: 1, emailAddress: 1 }, { unique: true });
companyMailboxSchema.index({ tenantId: 1, 'grants.groupId': 1, active: 1 });

export default companyMailboxSchema;
