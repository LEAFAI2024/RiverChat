import { Schema } from 'mongoose';
import type { ITodoDocument } from '~/types/todo';

const nonblank = (value: string): boolean => value.trim().length > 0;
const text = { type: String, validate: nonblank };
const requiredText = { ...text, required: true };
const identifier = { ...text, match: /^\S+$/ };

const todoSchema: Schema<ITodoDocument> = new Schema(
  {
    id: { ...identifier, required: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tenantId: text,
    title: { ...requiredText, maxlength: 256 },
    purpose: { ...requiredText, maxlength: 8000 },
    status: {
      type: String,
      required: true,
      enum: ['pending', 'waiting', 'running', 'needs_attention', 'completed', 'cancelled'],
    },
    action: {
      type: String,
      required: true,
      enum: ['notify_user', 'resume_work', 'prepare_content', 'external_action'],
    },
    source: {
      type: new Schema(
        {
          kind: {
            type: String,
            required: true,
            enum: ['work', 'instruction', 'memory', 'meeting', 'agent'],
          },
          reference: requiredText,
          instruction: { ...requiredText, maxlength: 16000 },
        },
        { _id: false },
      ),
      required: true,
    },
    work: {
      type: new Schema(
        {
          groupId: { ...identifier, required: true },
          taskId: identifier,
          subtaskId: identifier,
          workOrderId: identifier,
        },
        { _id: false },
      ),
      default: undefined,
    },
    wakeMode: { type: String, required: true, enum: ['time', 'event', 'manual'] },
    timezone: {
      ...requiredText,
      validate: (value: string): boolean => {
        try {
          new Intl.DateTimeFormat('en', { timeZone: value });
          return true;
        } catch {
          return false;
        }
      },
    },
    nextWakeAt: Date,
    deadlineAt: Date,
    waitingFor: text,
    contextRefs: { type: [String], default: undefined },
    agentId: identifier,
    wakeFailureCode: { type: String, match: /^[A-Z0-9_]{1,96}$/ },
    execution: {
      type: new Schema(
        {
          channel: { type: String, enum: ['chat'], required: true },
          masterAgentId: identifier,
          principalCreatedAt: text,
          identityTenantId: text,
          assignment: {
            type: new Schema(
              {
                conversationId: { ...identifier, required: true },
                descriptionRevision: { type: Number, min: 0, required: true },
                agentId: identifier,
              },
              { _id: false },
            ),
            default: undefined,
          },
          leafSessionHash: { type: String, match: /^[a-f0-9]{64}$/ },
        },
        { _id: false },
      ),
      default: undefined,
    },
    wakeOccurrence: {
      type: new Schema(
        {
          id: { ...identifier, required: true },
          sourceRevision: { type: Number, min: 0, required: true },
          dueAt: { type: Date, required: true },
          phase: {
            type: String,
            enum: ['reserved', 'queued', 'admitted', 'waiting', 'completed', 'failed'],
            required: true,
          },
          conversationId: { ...identifier, required: true },
          agentId: { ...identifier, required: true },
          descriptionRevision: { type: Number, min: 0, required: true },
          parentMessageId: { ...identifier, required: true },
          clientRequestId: { ...identifier, required: true },
          queuedTurnId: identifier,
          failureCode: { type: String, match: /^[A-Z0-9_]{1,96}$/ },
        },
        { _id: false },
      ),
      default: undefined,
    },
    lastResult: { ...text, maxlength: 16000 },
    completedAt: Date,
  },
  { timestamps: true, collection: 'leaf_todos', optimisticConcurrency: true, strict: 'throw' },
);

todoSchema.pre('validate', function () {
  if (this.wakeMode === 'time' && !this.nextWakeAt) {
    this.invalidate('nextWakeAt', 'A timed reminder requires nextWakeAt');
  }
  if (this.wakeMode === 'event' && !this.waitingFor?.trim()) {
    this.invalidate('waitingFor', 'An event wake requires an explicit waiting condition');
  }
  if (this.work && !this.work.taskId && !this.work.workOrderId) {
    this.invalidate('work', 'Work requires a Task ID or Work Order ID');
  }
  if (this.work?.subtaskId && !this.work.taskId) {
    this.invalidate('work.taskId', 'A Subtask requires its parent Task ID');
  }
  if ((this.source?.kind === 'work' || this.action === 'resume_work') && !this.work) {
    this.invalidate('work', 'Work continuation requires official work references');
  }
  if (this.status === 'completed' && !this.completedAt) {
    this.invalidate('completedAt', 'Completed reminders require a completion timestamp');
  }
});

todoSchema.index({ tenantId: 1, user: 1, id: 1 }, { unique: true });
todoSchema.index({ tenantId: 1, user: 1, status: 1, nextWakeAt: 1, _id: 1 });
todoSchema.index({ tenantId: 1, 'work.groupId': 1, 'work.taskId': 1, status: 1 });

export default todoSchema;
