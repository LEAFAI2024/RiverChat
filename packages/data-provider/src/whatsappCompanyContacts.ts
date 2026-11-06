/**
 * Company-line contacts are observed chat identities, not the enriched personal
 * WhatsApp contacts returned by the personal-account endpoint.
 */
export interface WhatsAppCompanyContact {
  chatId: string;
  /** Captured title of the group chat containing this contact, when available. */
  chatTitle?: string;
  contactId: string;
  observedName?: string;
  firstSeenAt: string;
  lastSeenAt: string;
  lastSourceMessageId: string;
}

export interface WhatsAppCompanyContactsPage {
  items: WhatsAppCompanyContact[];
  nextCursor: string | null;
}
