import type { Document, Types } from 'mongoose';

export interface BrowserPasswordCredentialSummary {
  id: string;
  origin: string;
  hostname: string;
  username: string;
  passwordPresent: true;
  updatedAt: string;
}

export interface IBrowserPasswordCredential {
  credentialId: string;
  tenantId: string;
  userId: Types.ObjectId;
  origin: string;
  hostname: string;
  username: string;
  encryptedPassword: string;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface IBrowserPasswordCredentialDocument
  extends IBrowserPasswordCredential,
    Document {}

export interface BrowserPasswordCredentialScope {
  tenantId: string;
  userId: string;
}

export interface CreateBrowserPasswordCredentialRecord extends BrowserPasswordCredentialScope {
  id: string;
  origin: string;
  hostname: string;
  username: string;
  encryptedPassword: string;
}

export interface UpdateBrowserPasswordCredentialRecord extends BrowserPasswordCredentialScope {
  id: string;
  origin: string;
  hostname: string;
  username: string;
  encryptedPassword?: string;
}
