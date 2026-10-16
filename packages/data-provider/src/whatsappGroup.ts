export type WhatsAppChatFilter = 'all' | 'direct' | 'group';
export type WhatsAppChatSort = 'newest' | 'oldest';

export interface WhatsAppParticipant {
  id: string;
  name?: string;
  role: 'member' | 'admin' | 'superadmin';
}

/** Account-owned local WhatsApp snapshot, not a live membership assertion. */
export interface WhatsAppGroupInfo {
  id: string;
  name?: string;
  ownerId?: string;
  updatedAt: string;
  participantsUpdatedAt?: string;
  participants: WhatsAppParticipant[];
  source: 'local_wacli_store';
}
