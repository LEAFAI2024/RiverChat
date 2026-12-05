import mongoose, { Schema, Document, Types } from 'mongoose';

export const USAGE_METRICS_DATE_INDEX = { createdAt: 1, tokenType: 1, tenantId: 1 } as const;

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
  clientRequestId?: string;
  modelCallRunId?: string;
  modelCallSeq?: number;
  /** Tool-call IDs declared by the same provider response. */
  modelCallToolCallIds?: string[];
  provider?: string;
  /** Server-owned model-call source; absent on historical rows. */
  moduleCode?: string;
  /** Server-owned model-call action; absent on historical rows. */
  actionCode?: string;
  usage_type?: string;
  estimatedCallCostUsd?: number;
  costBasis?: 'configured_rate_estimate' | 'unpriced';
  createdAt?: Date;
  updatedAt?: Date;
  tenantId?: string;
  groupId?: string;
  groupScopeType?: 'single' | 'multi';
  /** Server-owned Capability Hub identifier; absent on legacy/unclassified usage. */
  capabilityId?: string;
  /** Unique server-side identity of one invocation of that capability. */
  capabilityExecutionId?: string;
  /** Correlates transaction rows produced by one server-side operation. */
  operationId?: string;
  /** Optional business object identity for per-document/task/work-order cost analysis. */
  subjectType?: string;
  subjectId?: string;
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
    clientRequestId: { type: String },
    modelCallRunId: { type: String },
    modelCallSeq: { type: Number },
    modelCallToolCallIds: { type: [String], default: undefined },
    provider: { type: String },
    moduleCode: { type: String, maxlength: 32, match: /^[a-z0-9][a-z0-9._-]{0,31}$/ },
    actionCode: { type: String, maxlength: 32, match: /^[a-z0-9][a-z0-9._-]{0,31}$/ },
    usage_type: { type: String },
    estimatedCallCostUsd: { type: Number, min: 0 },
    costBasis: { type: String, enum: ['configured_rate_estimate', 'unpriced'] },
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
    capabilityId: { type: String },
    capabilityExecutionId: { type: String },
    operationId: { type: String },
    subjectType: { type: String },
    subjectId: { type: String },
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

transactionSchema.index(USAGE_METRICS_DATE_INDEX, { name: 'usage_metrics_date_range' });

export default transactionSchema;
