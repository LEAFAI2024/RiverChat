import type { PoolClient } from 'pg';
import { FoundationError } from '../foundation/types';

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
  /** One-use Hub authorization, invoked after the native outbox fence and readiness check. */
  beforeExternalDispatch?: () => Promise<void>;
}

/** Runs Hub's one-use dispatch fence only after the native send audit fence has succeeded. */
export function withWhatsAppDispatchFence(
  audit: WhatsAppSendAudit,
  beforeExternalDispatch?: () => Promise<void>,
): WhatsAppSendAudit {
  let used = false;
  return {
    onFence: (client, input) => audit.onFence(client, input),
    onOutcome: (client, input) => audit.onOutcome(client, input),
    ...(beforeExternalDispatch
      ? {
          async beforeExternalDispatch() {
            if (used) throw new FoundationError('WHATSAPP_CAPABILITY_DISPATCH_REPLAY');
            used = true;
            await beforeExternalDispatch();
          },
        }
      : {}),
  };
}
