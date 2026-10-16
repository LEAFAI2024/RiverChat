import type { WhatsAppMessage } from 'librechat-data-provider';

export interface WhatsAppOwner {
  tenantId: string;
  riverUserId: string;
}

export interface WhatsAppBinding extends WhatsAppOwner {
  accountId: string;
  label: string;
  storePath: string;
  timeZone: string;
}

export interface WhatsAppSourceRemoval {
  chatId: string;
  messageId: string;
}

export interface WhatsAppSourceBatch {
  messages: WhatsAppMessage[];
  removals: WhatsAppSourceRemoval[];
  sourceCursor: number;
}
