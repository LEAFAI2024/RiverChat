export interface TransactionData {
  user: string;
  conversationId: string;
  tokenType: string;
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
  provider?: string;
  usage_type?: string;
  estimatedCallCostUsd?: number;
  costBasis?: 'configured_rate_estimate' | 'unpriced';
  inputTokenCount?: number;
  rateDetail?: Record<string, number>;
  groupId?: string;
  groupScopeType?: 'single' | 'multi';
}
