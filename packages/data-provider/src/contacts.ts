export type ContactNameSource =
  'alias' | 'system_name' | 'full_name' | 'push_name' | 'business_name' | 'first_name';

export interface ContactNames {
  alias?: string;
  system_name?: string;
  full_name?: string;
  push_name?: string;
  business_name?: string;
  first_name?: string;
}

/** Source identity is account-local. A WhatsApp JID is never a LEAF user ID. */
export interface WhatsAppContact {
  id: string;
  accountId: string;
  source: 'whatsapp';
  scope: 'personal';
  names: ContactNames;
  displayName?: string;
  nameSource?: ContactNameSource;
  phone?: string;
  updatedAt: string;
}

export interface WhatsAppContactsPage {
  items: WhatsAppContact[];
  nextCursor: string | null;
  sourceReadAt: string;
}

/** Saved exact source references, not duplicate personal contact data. */
export interface ContactSourceLink {
  contactId: string;
  accountId: string;
  jid: string;
  source: 'whatsapp';
  scope: 'personal';
}

export interface ContactInteraction {
  interactionId: string;
  contactId: string;
  accountId: string;
  chatId: string;
  messageId: string;
  timestamp: string;
  source: 'whatsapp';
  scope: 'personal';
}

export interface ContactInteractionsPage {
  items: ContactInteraction[];
  nextCursor: string | null;
}
