export type PrivateEmailMailboxSummary = {
  id: string;
  emailAddress: string;
  authMode: 'password' | 'oauth2';
  active: true;
  revision: number;
};

export type PrivateEmailMailboxListResponse = { mailboxes: PrivateEmailMailboxSummary[] };
export type PrivateEmailStatusResponse = { configured: boolean };
export type PrivateEmailConnectRequest = {
  emailAddress: string;
  password: string;
  authUsername?: string;
};
export type PrivateEmailConnectResponse = { id: string };

export type PrivateEmailReadRequest =
  | { operation: 'folders' }
  | { operation: 'list'; folder: string }
  | { operation: 'search'; folder: string; query: string }
  | { operation: 'read'; folder: string; uid: string };

export type PrivateEmailMessageHeader = {
  uid: string;
  subject: string;
  from: string;
  to: string;
  cc: string;
  date: string;
  size: number | null;
  flags: string[];
};

export type PrivateEmailReadData =
  | { folders: string[] }
  | { messages: PrivateEmailMessageHeader[]; page: number; limit: number }
  | { messages: PrivateEmailMessageHeader[]; truncated: boolean }
  | {
      message: PrivateEmailMessageHeader;
      body: string;
      bodyTruncated: boolean;
      bodyUnavailable: boolean;
      attachments: { filename: string; mimeType: string; size: number | null }[];
      attachmentsTruncated: boolean;
    };

export type PrivateEmailReadSource = {
  classification: 'private_personal';
  tenantId: string;
  ownerUserId: string;
  mailboxId: string;
  mailboxRevision: number;
  responseSha256: string;
  folder?: string;
  messageUid?: string;
};

export type PrivateEmailReadResponse = {
  data: PrivateEmailReadData;
  source: PrivateEmailReadSource;
};
