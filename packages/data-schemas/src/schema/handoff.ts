import { Schema } from 'mongoose';
import type { IWorkHandoffDocument } from '~/types/handoff';

const identifier = {
  type: String,
  required: true,
  maxlength: 256,
  match: /^\S+$/,
};

const handoffSchema: Schema<IWorkHandoffDocument> = new Schema(
  {
    id: identifier,
    tenantId: identifier,
    senderUser: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    recipientUser: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    senderAgentId: identifier,
    recipientAgentId: identifier,
    groupId: { ...identifier, match: /^[1-9]\d*$/ },
    taskId: { type: String, match: /^\S+$/, maxlength: 256 },
    workOrderId: { type: String, match: /^[1-9]\d*$/, maxlength: 256 },
    sourceVersion: identifier,
    instruction: {
      type: String,
      required: true,
      maxlength: 8000,
      validate: (value: string): boolean => value.trim().length > 0,
    },
    status: {
      type: String,
      required: true,
      enum: [
        'pending',
        'running',
        'waiting',
        'paused',
        'completed',
        'failed',
        'cancel_requested',
        'needs_attention',
        'cancelled',
      ],
    },
    resultRef: { type: String, match: /^\S+$/, maxlength: 256 },
    lastDraftId: { type: String, match: /^[a-f\d-]{36}$/ },
    waitingReason: { type: String, enum: ['data', 'approval', 'external_receipt'] },
    waitingRef: { type: String, match: /^\S+$/, maxlength: 256 },
    claimToken: { type: String, match: /^[a-f\d-]{36}$/ },
    claimExpiresAt: Date,
  },
  { timestamps: true, collection: 'leaf_work_handoffs', strict: 'throw' },
);

handoffSchema.pre('validate', function () {
  if (!this.taskId && !this.workOrderId) {
    this.invalidate('taskId', 'A handoff requires a Task ID or Work Order ID');
  }
  if (this.senderUser?.equals(this.recipientUser)) {
    this.invalidate('recipientUser', 'A cross-user handoff needs a different recipient');
  }
  if (this.status === 'completed' && !this.resultRef) {
    this.invalidate('resultRef', 'A completed handoff needs a result reference');
  }
  if (this.status === 'waiting' && (!this.waitingReason || !this.waitingRef)) {
    this.invalidate('waitingReason', 'A waiting handoff needs a reason and source reference');
  }
});

handoffSchema.index({ tenantId: 1, id: 1 }, { unique: true });
handoffSchema.index({ tenantId: 1, recipientUser: 1, status: 1, createdAt: -1 });
handoffSchema.index({ tenantId: 1, senderUser: 1, groupId: 1, _id: -1 });
handoffSchema.index({ tenantId: 1, _id: -1 });

export default handoffSchema;
