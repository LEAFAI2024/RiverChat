import type { WhatsAppMessage } from './whatsapp';

/** A user-initiated send, never an AI auto-reply. Keep the UUID stable while resolving an attempt. */
export interface WhatsAppSendRequest {
  chatId: string;
  text: string;
  clientRequestId: string;
  /** Explicit retry of a confirmed failed message; never an automatic resend. */
  retryOfRequestId?: string;
  /** Server-issued approval proof; omit for ordinary manual sends. */
  approvedReply?: { approvalId: string; conversationId: string; assistantMessageId: string };
  replyTo?: { messageId: string; senderId?: string };
  mentions?: string[];
  attachment?: { uploadId: string; voice?: true };
  forward?: WhatsAppForwardSource;
}

export interface WhatsAppFailedSend {
  clientRequestId: string;
  chatId: string;
  text: string;
  hasAttachment: boolean;
  retryPending: boolean;
  voice?: true;
  attachmentFilename?: string;
  attachmentRetryUnavailable?: true;
  forward?: WhatsAppForwardSource;
  replyTo?: WhatsAppSendRequest['replyTo'];
  mentions?: string[];
  rejectedAt: string;
}

export interface WhatsAppFailedSendPage {
  items: WhatsAppFailedSend[];
  nextCursor: string | null;
}

/** Source belongs to the authenticated owner and the account in the request URL. */
export interface WhatsAppForwardSource {
  chatId: string;
  messageId: string;
  confirmed: true;
  previewFingerprint: string;
}

/** Authoritative source version for a human preview, never a send acknowledgement. */
export interface WhatsAppForwardPreview {
  accountId: string;
  message: WhatsAppMessage;
  previewFingerprint: string;
}

/** An owner/account/chat-scoped staged file, not evidence that it has been sent. */
export interface WhatsAppUploadResult {
  uploadId: string;
  chatId: string;
  filename: string;
  mimeType: string;
  byteLength: number;
  sha256: string;
  expiresAt: string;
}

/** Provider accepted the message; this is not a delivery/read receipt. */
export interface WhatsAppSendResult {
  accountId: string;
  chatId: string;
  clientRequestId: string;
  status: 'sent';
  providerMessageId: string;
  acknowledgedAt: string;
  providerHistory: 'stored' | 'failed';
}

export type WhatsAppSendStatus =
  | WhatsAppSendResult
  | {
      accountId: string;
      chatId: string;
      clientRequestId: string;
      status: 'dispatching' | 'uncertain' | 'rejected';
      errorCode?: string;
    };
