import type { PoolClient } from 'pg';

export interface WhatsAppSendFenceAudit {
  clientRequestId: string;
  chatId: string;
  startedAt: string;
}

export interface WhatsAppSendOutcomeAudit {
  state: 'sent' | 'uncertain' | 'rejected';
  clientRequestId: string;
  chatId: string;
  providerMessageId?: string;
  acknowledgedAt?: string;
  providerHistory?: 'stored' | 'failed';
  errorCode?: string;
  recordedAt: string;
}

/** Server-only SQL producers. Do not perform Mongo/provider I/O or commit the caller's transaction. */
export interface WhatsAppSendAudit {
  onFence(client: PoolClient, input: WhatsAppSendFenceAudit): Promise<void>;
  onOutcome(client: PoolClient, input: WhatsAppSendOutcomeAudit): Promise<void>;
}
