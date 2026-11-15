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
    sourceKind: { type: String, enum: ['attachment', 'filex'], default: 'attachment' },
    filexTenantId: { type: String },
    filexProjectId: { type: String },
    filexResourceId: { type: String },
    filexPath: { type: String },
    leafSessionHash: { type: String, match: /^[a-f0-9]{64}$/ },
    sourceSha256: { type: String, match: /^[a-f0-9]{64}$/ },
    sourceUpdatedAt: { type: Date, required: true },
    sourceBytes: { type: Number, required: true, min: 0 },
    sourceFilename: { type: String, required: true, maxlength: 255 },
    mode: { type: String, enum: ['view', 'edit'], required: true, default: 'edit' },
    expiresAt: { type: Date, required: true },
    state: { type: String, enum: ['open', 'saved', 'revoked'], required: true, default: 'open' },
    saveReceiptIds: { type: [String], default: [] },
    saveReceipts: {
      type: [
        new Schema(
          {
            receiptId: { type: String, required: true, maxlength: 200 },
            sha256: { type: String, match: /^[a-f0-9]{64}$/ },
            bytes: { type: Number, min: 1 },
            resultFileId: { type: String, required: true, maxlength: 256 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    filexSaveOperations: {
      type: [
        new Schema(
          {
            operationId: { type: String, required: true, maxlength: 64 },
            userId: { type: String, required: true },
            filexProjectId: { type: String, required: true, maxlength: 16 },
            filexResourceId: { type: String, required: true, maxlength: 256 },
            sessionId: { type: String, required: true, maxlength: 64 },
            resultFileId: { type: String, required: true, maxlength: 256 },
            destinationPath: { type: String, required: true, maxlength: 2048 },
            sha256: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
            bytes: { type: Number, required: true, min: 1 },
            status: { type: String, enum: ['pending', 'complete'], required: true },
            savedAt: { type: Date },
            acknowledgedAt: { type: Date },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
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
onlyOfficeSessionSchema.index(
  {
    userId: 1,
    tenantId: 1,
    accessScopeId: 1,
    filexTenantId: 1,
    filexProjectId: 1,
    filexResourceId: 1,
    filexPath: 1,
  },
  {
    unique: true,
    partialFilterExpression: { 'filexSaveOperations.status': 'pending' },
    name: 'onlyoffice_filex_pending_save_scope_unique',
  },
);

export default onlyOfficeSessionSchema;
