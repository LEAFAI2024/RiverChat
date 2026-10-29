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

export const PERSONAL_EMAIL_BINDING_CHANNEL = 'librechat-personal-email-binding';
