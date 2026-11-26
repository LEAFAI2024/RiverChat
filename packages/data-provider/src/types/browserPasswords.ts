export interface BrowserPasswordCredentialSummary {
  id: string;
  origin: string;
  hostname: string;
  username: string;
  passwordPresent: true;
  updatedAt: string;
}

export interface BrowserPasswordCredentialCreateInput {
  site: string;
  username: string;
  password: string;
  conversationId?: string;
}

export interface BrowserPasswordCredentialUpdateInput {
  site: string;
  username: string;
  password?: string;
  conversationId?: string;
}
