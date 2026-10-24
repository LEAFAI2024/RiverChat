import { Schema } from 'mongoose';
import type { ActionLogRecord, ActionIdentityRecord } from '../types/actionGovernance';

const actionLogSchema = new Schema<ActionLogRecord>(
  {
    tenantId: { type: String, required: true, immutable: true },
    user: { type: String, required: true, immutable: true },
    eventId: { type: String, required: true, immutable: true },
    actionId: { type: String, required: true, immutable: true },
    instructionId: { type: String, required: true, immutable: true },
    eventType: { type: String, required: true, immutable: true },
    status: { type: String, required: true, immutable: true },
    sourceKey: { type: String, required: true, immutable: true },
    attempt: { type: Number, required: true, immutable: true },
    projectId: { type: String, immutable: true },
    groupId: { type: String, immutable: true },
    payload: { type: String, required: true, immutable: true },
    createdAt: { type: Date, required: true, immutable: true },
  },
  { strict: 'throw', versionKey: false },
);
actionLogSchema.index({ tenantId: 1, user: 1, eventId: 1 }, { unique: true });
actionLogSchema.index({ tenantId: 1, user: 1, actionId: 1, _id: -1 });
actionLogSchema.index({ tenantId: 1, user: 1, instructionId: 1, eventType: 1 });
export default actionLogSchema;

actionLogSchema.index(
  { tenantId: 1, user: 1, instructionId: 1, sourceKey: 1, eventType: 1 },
  { unique: true, partialFilterExpression: { eventType: 'instruction' } },
);

export const actionIdentitySchema = new Schema<ActionIdentityRecord>(
  {
    tenantId: { type: String, required: true, immutable: true },
    user: { type: String, required: true, immutable: true },
    actionId: { type: String, required: true, immutable: true },
    instructionId: { type: String, required: true, immutable: true },
    sourceKey: { type: String, required: true, immutable: true },
    projectId: { type: String, immutable: true },
    groupId: { type: String, immutable: true },
  },
  { strict: 'throw', versionKey: false },
);
actionIdentitySchema.index({ tenantId: 1, user: 1, actionId: 1 }, { unique: true });

actionLogSchema.index(
  { tenantId: 1, user: 1, actionId: 1, attempt: 1 },
  {
    unique: true,
    partialFilterExpression: {
      $or: [
        { eventType: { $in: ['action_completed', 'action_failed', 'action_cancelled'] } },
        { eventType: 'action_blocked', status: 'blocked' },
      ],
    },
  },
);
