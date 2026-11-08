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
  /** Set only by the live company-line assignment resolver, never by a request payload. */
  companyLine?: true;
  /** Set only by the live private-line assignment resolver, never by a request payload. */
  privateLine?: true;
}

export interface WhatsAppSourceStore {
  chat(owner: WhatsAppOwner, id: string, chatId: string): Promise<void>;
  verifySource(owner: WhatsAppOwner, id: string, canonical: string): Promise<void>;
}

export interface WhatsAppSourceRemoval {
  chatId: string;
  messageId: string;
}

export interface WhatsAppSourceBatch {
  messages: WhatsAppMessage[];
  removals: WhatsAppSourceRemoval[];
  /** Derived aliases may only remove existing projections, never create tombstones. */
  aliasRemovals?: WhatsAppSourceRemoval[];
  sourceCursor: number;
}
