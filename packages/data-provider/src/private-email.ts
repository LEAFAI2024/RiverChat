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
export type PrivateEmailSignInTicketRequest = { mailboxId: string };
export type PrivateEmailSignInTicketResponse = { ticket: string; expiresInSeconds: 60 };
