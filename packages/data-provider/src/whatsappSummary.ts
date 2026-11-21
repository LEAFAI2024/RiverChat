export interface WhatsAppSummarySourceRef {
  chatId: string;
  messageId: string;
  hash: string;
}

export interface WhatsAppSummaryProviderCall {
  moduleCode: 'whatsapp';
  actionCode: 'summary';
  provider: 'openai';
  /** OpenAI completion ID from the response body. */
  providerCallId: string | null;
  /** OpenAI x-request-id surfaced by the SDK, distinct from the completion ID. */
  providerRequestId: string | null;
  model: string;
  /** Native Chat Completions usage; null means OpenAI did not return usage. */
  nativeUsage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    prompt_tokens_details?: { audio_tokens?: number; cached_tokens?: number };
    completion_tokens_details?: {
      accepted_prediction_tokens?: number;
      audio_tokens?: number;
      reasoning_tokens?: number;
      rejected_prediction_tokens?: number;
    };
  } | null;
  /** No provider-reported or configured-rate monetary amount is available here. */
  costBasis: 'unpriced';
}

export interface WhatsAppDailySummary {
  date: string;
  timeZone: string;
  state: 'current' | 'stale';
  text: string | null;
  sourceHash: string;
  sourceRefs: WhatsAppSummarySourceRef[];
  citedRefs: Array<{ chatId: string; messageId: string }>;
  generatedAt: string;
  provenance: {
    kind: 'ai_generated';
    verified: false;
    /** Historical GPT-4o summaries retain their original provenance. */
    model: 'gpt-4o' | 'gpt-6-luna';
    promptVersion: 'whatsapp-day-v1';
    calls: number;
    chunks: number;
    messageCount: number;
    coverage: 'all_captured_messages_for_local_day';
    mediaUnderstanding: false;
    /** Present for calls whose provider response metadata was captured. */
    providerCalls?: WhatsAppSummaryProviderCall[];
  };
}

export interface WhatsAppSummarySettings {
  enabled: boolean;
  revision: number;
  time: '22:00';
  timeZone: string;
  enabledAt: string | null;
  nextDate: string | null;
  lastError: string | null;
}

export type WhatsAppSummaryGeneration =
  | { outcome: 'generated' | 'unchanged'; summary: WhatsAppDailySummary }
  | { outcome: 'empty'; date: string; messageCount: 0 };
