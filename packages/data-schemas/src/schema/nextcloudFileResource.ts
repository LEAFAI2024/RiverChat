import { Schema } from 'mongoose';
import type { INextcloudFileResourceDocument } from '~/types/nextcloudFileResource';

const nextcloudFileResourceSchema: Schema<INextcloudFileResourceDocument> = new Schema(
  {
    tenantId: { type: String, required: true, index: true },
    projectId: { type: String, required: true, trim: true, maxlength: 64 },
    serverUrl: { type: String, required: true, trim: true, maxlength: 2048 },
    displayName: { type: String, required: true, trim: true, maxlength: 120 },
    username: { type: String, required: true, trim: true, maxlength: 320 },
    encryptedAppPassword: { type: String, required: true, select: false },
    rootPath: { type: String, required: true, trim: true, maxlength: 1024, default: '/' },
    credentialPresent: { type: Boolean, required: true, default: true },
    active: { type: Boolean, required: true, default: true },
    revision: { type: Number, required: true, default: 1, min: 1 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, minimize: false },
);

nextcloudFileResourceSchema.index(
  { tenantId: 1, projectId: 1 },
  {
    unique: true,
    name: 'nextcloud_file_resource_project_unique',
    partialFilterExpression: { active: true },
  },
);

export default nextcloudFileResourceSchema;
