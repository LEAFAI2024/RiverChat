import { Schema } from 'mongoose';
import type { IWorkHandoffDraftDocument } from '~/types/handoffDraft';

const identifier = { type: String, required: true, match: /^\S{1,256}$/ };

const handoffDraftSchema: Schema<IWorkHandoffDraftDocument> = new Schema(
  {
    id: { ...identifier, match: /^[a-f\d-]{36}$/ },
    tenantId: identifier,
    handoffId: { ...identifier, match: /^[a-f\d-]{36}$/ },
    recipientUser: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    groupId: { ...identifier, match: /^[1-9]\d*$/ },
    workOrderId: { ...identifier, match: /^[1-9]\d*$/ },
    sourceVersion: identifier,
    content: {
      type: String,
      required: true,
      maxlength: 16000,
      validate: (value: string): boolean => value.trim().length > 0,
    },
    committed: { type: Boolean, required: true, default: false },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    collection: 'leaf_work_handoff_drafts',
    strict: 'throw',
  },
);

handoffDraftSchema.index({ tenantId: 1, id: 1 }, { unique: true });
handoffDraftSchema.index({ tenantId: 1, handoffId: 1, recipientUser: 1, createdAt: -1 });

export default handoffDraftSchema;
