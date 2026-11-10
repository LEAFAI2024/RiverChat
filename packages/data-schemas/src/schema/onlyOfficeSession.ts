import { Schema } from 'mongoose';
import type { IOnlyOfficeSession } from '~/types';

const onlyOfficeSessionSchema: Schema<IOnlyOfficeSession> = new Schema<IOnlyOfficeSession>(
  {
    sessionId: { type: String, required: true },
    documentKey: { type: String, required: true },
    userId: { type: String, required: true },
    tenantId: { type: String },
    accessScopeId: { type: String, required: true },
    conversationId: { type: String, required: true },
    sourceFileId: { type: String, required: true },
    sourceUpdatedAt: { type: Date, required: true },
    sourceBytes: { type: Number, required: true, min: 0 },
    sourceFilename: { type: String, required: true, maxlength: 255 },
    mode: { type: String, enum: ['view', 'edit'], required: true, default: 'edit' },
    expiresAt: { type: Date, required: true },
    state: { type: String, enum: ['open', 'saved', 'revoked'], required: true, default: 'open' },
    saveReceiptIds: { type: [String], default: [] },
    resultFileId: { type: String },
    savedAt: { type: Date },
    revokedAt: { type: Date },
  },
  { timestamps: true },
);

onlyOfficeSessionSchema.index({ sessionId: 1 }, { unique: true });
onlyOfficeSessionSchema.index({ documentKey: 1 }, { unique: true });
onlyOfficeSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
onlyOfficeSessionSchema.index({ userId: 1, tenantId: 1, accessScopeId: 1, sourceFileId: 1 });

export default onlyOfficeSessionSchema;
