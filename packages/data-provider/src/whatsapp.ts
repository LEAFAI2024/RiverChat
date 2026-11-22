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

interface WhatsAppAccountBase {
  id: string;
  label: string;
  settings: WhatsAppSettings;
}

export interface WhatsAppPersonalAccount extends WhatsAppAccountBase {
  kind: 'personal';
  /** Set only for a verified private number assigned through the registry. */
  assignedToCurrentUser?: true;
  revision: number;
}

export interface WhatsAppCompanyAccount extends WhatsAppAccountBase {
  kind: 'company';
  /** Verified phone identity shown to the staff member assigned by an administrator. */
  phoneNumber: string;
  /** False means the account is visible through company-admin read access, not staff assignment. */
  assignedToCurrentUser: boolean;
  receivingEnabled: boolean;
  revision: number;
}

export type WhatsAppAccount = WhatsAppPersonalAccount | WhatsAppCompanyAccount;

export interface WhatsAppChat {
  id: string;
  title?: string;
  lastMessageAt: string;
  mode: WhatsAppPersistedMode | null;
}

export interface WhatsAppAvatar {
  chatId: string;
  dataUrl?: string;
  errorCode?:
    | 'WHATSAPP_AVATAR_JID_UNSUPPORTED'
    | 'WHATSAPP_AVATAR_PROFILE_PICTURE_MISSING'
    | 'WHATSAPP_AVATAR_CONTACT_UNAVAILABLE';
}

/** Route to a captured chat; the page still applies the viewer's current authorization. */
export function whatsappChatSourcePath(accountId: string, chatId: string): string {
  return `/whatsapp?${new URLSearchParams({ accountId, chatId, source: 'chat' }).toString()}`;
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
  | { pinned: boolean }
  | { dailySummaryEnabled: boolean }
  | { readPosition: WhatsAppReadPosition };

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
  /** Original reply body, when separately available from the provider. */
  replyText?: string | null;
  media?: WhatsAppMedia;
}

export interface WhatsAppCall {
  chatId: string;
  chatName?: string;
  callId: string;
  timestamp: number;
  eventType: string;
  direction?: string;
  media?: string;
  outcome?: string;
  durationSeconds?: number;
}

export type WhatsAppTimelineItem =
  | { kind: 'message'; message: WhatsAppMessage }
  | { kind: 'call'; call: WhatsAppCall };

/** Keep summary fingerprints stable when the reply body duplicates existing source text. */
export function whatsappSummarySource(message: WhatsAppMessage): WhatsAppMessage {
  if (
    message.replyText != null &&
    message.replyText !== '' &&
    !message.text?.includes(message.replyText)
  ) {
    return message;
  }
  const { replyText: _replyText, ...source } = message;
  return source;
}

export interface WhatsAppPage<T> {
  items: T[];
  nextCursor: string | null;
  /** Only present on the call-aware timeline; null means not yet checked. */
  callHistoryAvailable?: boolean | null;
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
  callSourceError?:
    | 'WHATSAPP_CALL_SOURCE_SCHEMA_UNSUPPORTED'
    | 'WHATSAPP_CALL_SOURCE_ROW_INVALID'
    | 'WHATSAPP_CALL_SOURCE_UNAVAILABLE';
}
