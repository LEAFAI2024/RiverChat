import { Schema } from 'mongoose';
import type { Model } from 'mongoose';
import type { MemoryCoreCaptureRecord, MemoryCoreOwnerRecord } from '~/types/memorycore';
import type { MemoryCoreBudgetRecord } from '~/types/memorycore';

type OwnerDocument = MemoryCoreOwnerRecord;

type CaptureDocument = Omit<MemoryCoreCaptureRecord, 'id'>;

const ownerFields = {
  userId: { type: String, required: true },
  tenantId: { type: String, default: undefined },
  deploymentId: { type: String, required: true },
};

const budgetSchema = new Schema<MemoryCoreBudgetRecord>(
  {
    ...ownerFields,
    turnId: { type: String, required: true },
    maxCalls: { type: Number, required: true },
    tokenLimit: { type: Number, required: true },
    calls: { type: Number, required: true },
    tokens: { type: Number, required: true },
  },
  { timestamps: true },
);
budgetSchema.index({ deploymentId: 1, tenantId: 1, userId: 1, turnId: 1 }, { unique: true });

export function createMemoryCoreBudgetModel(
  mongoose: typeof import('mongoose'),
): Model<MemoryCoreBudgetRecord> {
  return (
    mongoose.models.MemoryCoreBudget ??
    mongoose.model<MemoryCoreBudgetRecord>('MemoryCoreBudget', budgetSchema)
  );
}

const ownerSchema = new Schema<OwnerDocument>(
  {
    ...ownerFields,
    generation: { type: String, required: true },
    namespace: { type: String, required: true },
  },
  { timestamps: true },
);
ownerSchema.index({ deploymentId: 1, tenantId: 1, userId: 1 }, { unique: true });
ownerSchema.index({ deploymentId: 1, _id: 1 });

const captureSchema = new Schema<CaptureDocument>(
  {
    ...ownerFields,
    generation: { type: String, required: true },
    conversationId: { type: String, required: true },
    userMessageId: { type: String, required: true },
    responseMessageId: { type: String, required: true },
    contentHash: { type: String, required: true },
    idempotencyKey: { type: String, required: true },
    state: {
      type: String,
      enum: ['pending', 'claimed', 'sending', 'delivered', 'failed', 'unknown'],
      required: true,
    },
    attempts: { type: Number, required: true },
    leaseToken: { type: String },
    leaseExpiresAt: { type: Date },
    retryAt: { type: Date },
    errorCode: { type: String },
    reconciledAt: { type: Date },
    reconciliationRef: { type: String },
  },
  { timestamps: true },
);
captureSchema.index(
  { deploymentId: 1, tenantId: 1, userId: 1, responseMessageId: 1, generation: 1 },
  { unique: true },
);
captureSchema.index({ deploymentId: 1, tenantId: 1, userId: 1, generation: 1, _id: 1 });
captureSchema.index({
  deploymentId: 1,
  tenantId: 1,
  userId: 1,
  generation: 1,
  state: 1,
  retryAt: 1,
  leaseExpiresAt: 1,
});

/** Explicit owner predicates in the repository also cover native absent-tenant requests. */
export function createMemoryCoreOwnerModel(
  mongoose: typeof import('mongoose'),
): Model<OwnerDocument> {
  return (
    mongoose.models.MemoryCoreOwner ?? mongoose.model<OwnerDocument>('MemoryCoreOwner', ownerSchema)
  );
}

export function createMemoryCoreCaptureModel(
  mongoose: typeof import('mongoose'),
): Model<CaptureDocument> {
  return (
    mongoose.models.MemoryCoreCapture ??
    mongoose.model<CaptureDocument>('MemoryCoreCapture', captureSchema)
  );
}
