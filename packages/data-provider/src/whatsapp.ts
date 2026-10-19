/** Stored WhatsApp participation values. `auto` is retained for persisted/read data. */
export type WhatsAppPersistedMode = 'off' | 'draft' | 'auto';

/** @deprecated Use WhatsAppPersistedMode for stored values. Kept for source compatibility. */
export type WhatsAppMode = WhatsAppPersistedMode;

export interface WhatsAppSettings {
  mode: WhatsAppPersistedMode;
  dailySummaryEnabled: boolean;
  voiceTranscriptionEnabled: boolean;
  summaryTime: '22:00';
  timeZone: string;
}

export interface WhatsAppAccount {
  id: string;
  label: string;
  settings: WhatsAppSettings;
  revision: number;
}

export interface WhatsAppChat {
  id: string;
  title?: string;
  lastMessageAt: string;
  mode: WhatsAppPersistedMode | null;
}

export interface WhatsAppPreferredChat extends WhatsAppChat {
  preferences: WhatsAppChatPreferences;
}

export interface WhatsAppReadPosition {
  messageId: string;
  timestamp: string;
}

/** Private RiverChat state over captured history, never phone read receipts. */
export interface WhatsAppChatPreferences {
  chatId: string;
  pinned: boolean;
  dailySummaryEnabled: boolean;
  readPosition: WhatsAppReadPosition | null;
  unreadCount: number | null;
  unreadScope: 'captured_history';
}

export type WhatsAppPreferenceInput =
  { pinned: boolean } | { dailySummaryEnabled: boolean } | { readPosition: WhatsAppReadPosition };

export interface WhatsAppMedia {
  type: string;
  mimeType?: string;
  filename?: string;
  caption?: string;
}

export interface WhatsAppMessage {
  id: string;
  chatId: string;
  chatTitle?: string;
  senderId?: string;
  senderName?: string;
  replyTo?: { messageId: string; senderId?: string };
  forwarded?: boolean;
  timestamp: string;
  fromMe: boolean;
  text?: string;
  media?: WhatsAppMedia;
}

export interface WhatsAppPage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface WhatsAppAccountsResponse {
  accounts: WhatsAppAccount[];
  /** Owner-scoped, most recently paired managed connection; absent if not established. */
  preferredAccountId?: string;
  capabilities: {
    /** Runtime execution support; a stored `auto` mode does not enable auto-replies. */
    autoReply: false;
    dailySummary: boolean;
    mediaRetrieval: boolean;
    manualSend: boolean;
  };
}

export interface WhatsAppSyncResponse {
  captured: number;
  reconciled: number;
  sourceCursor: number;
  source: 'local_wacli_store';
}
