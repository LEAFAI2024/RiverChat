/**
 * Company-line contacts are observed chat identities, not the enriched personal
 * WhatsApp contacts returned by the personal-account endpoint.
 */
export interface WhatsAppCompanyContact {
  chatId: string;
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
