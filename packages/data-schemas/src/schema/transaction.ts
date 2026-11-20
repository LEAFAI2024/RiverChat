import mongoose, { Schema, Document, Types } from 'mongoose';

// @ts-ignore
export interface ITransaction extends Document {
  user: Types.ObjectId;
  conversationId?: string;
  tokenType: 'prompt' | 'completion' | 'credits';
  model?: string;
  context?: string;
  valueKey?: string;
  rate?: number;
  rawAmount?: number;
  tokenValue?: number;
  inputTokens?: number;
  writeTokens?: number;
  readTokens?: number;
  messageId?: string;
  capabilityHubRunId?: string;
  createdAt?: Date;
  updatedAt?: Date;
  tenantId?: string;
  groupId?: string;
  groupScopeType?: 'single' | 'multi';
}

const transactionSchema: Schema<ITransaction> = new Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      index: true,
      required: true,
    },
    conversationId: {
      type: String,
      ref: 'Conversation',
      index: true,
    },
    tokenType: {
      type: String,
      enum: ['prompt', 'completion', 'credits'],
      required: true,
    },
    model: {
      type: String,
      index: true,
    },
    context: {
      type: String,
    },
    valueKey: {
      type: String,
    },
    rate: Number,
    rawAmount: Number,
    tokenValue: Number,
    inputTokens: { type: Number },
    writeTokens: { type: Number },
    readTokens: { type: Number },
    messageId: { type: String },
    capabilityHubRunId: { type: String },
    tenantId: {
      type: String,
      index: true,
    },
    groupId: {
      type: String,
      index: true,
    },
    groupScopeType: {
      type: String,
      enum: ['single', 'multi'],
    },
  },
  {
    timestamps: true,
  },
);

// Only run-attributed rows participate in per-job cost reconciliation.
transactionSchema.index(
  { tenantId: 1, capabilityHubRunId: 1 },
  { partialFilterExpression: { capabilityHubRunId: { $type: 'string' } } },
);

export default transactionSchema;
