export interface PersonalEmailConnectInput {
  username: string;
  appPassword: string;
}

export interface PersonalEmailConnectResponse {
  connected: true;
  emailAddress: string;
}

export interface PersonalEmailMailboxesResponse {
  emailAddress: string;
  mailboxes: Array<{ id: number; name: string; specialRole?: string | null }>;
}

export interface PersonalEmailMessagesResponse {
  messages: Array<{
    id: number;
    subject: string;
    from: Array<{ label?: string; email?: string }>;
    sentAt: number;
    preview?: string;
  }>;
}

export interface PersonalEmailMessageDetail {
  html: string;
}
