import type { Document, Types } from 'mongoose';

export interface CompanyMailboxGroupGrant {
  groupId: Types.ObjectId;
  userIds: Types.ObjectId[];
}

export interface CompanyMailboxGrantEvent {
  groupId: Types.ObjectId;
  addedUserIds: Types.ObjectId[];
  removedUserIds: Types.ObjectId[];
  changedBy: Types.ObjectId;
  reason: string;
  occurredAt: Date;
}

export interface CompanyMailboxGrantDTO {
  groupId: string;
  userIds: string[];
}

export interface CompanyMailboxGrantEventDTO {
  groupId: string;
  addedUserIds: string[];
  removedUserIds: string[];
  changedBy: string;
  reason: string;
  occurredAt: string;
}

export interface CompanyMailboxAdminRecord {
  id: string;
  tenantId: string;
  displayName: string;
  emailAddress: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  authUsername: string;
  credentialPresent: boolean;
  grants: CompanyMailboxGrantDTO[];
  grantHistory: CompanyMailboxGrantEventDTO[];
  active: boolean;
  revision: number;
  createdBy: string;
  updatedBy: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ICompanyMailbox {
  tenantId?: string;
  displayName: string;
  emailAddress: string;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  authUsername: string;
  encryptedAuthSecret: string;
  credentialPresent: boolean;
  grants: CompanyMailboxGroupGrant[];
  grantHistory: CompanyMailboxGrantEvent[];
  active: boolean;
  revision: number;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface ICompanyMailboxDocument extends ICompanyMailbox, Document {}

export type CompanyMailboxConnectionInput = Pick<
  ICompanyMailbox,
  | 'displayName'
  | 'emailAddress'
  | 'imapHost'
  | 'imapPort'
  | 'imapSecure'
  | 'smtpHost'
  | 'smtpPort'
  | 'smtpSecure'
  | 'authUsername'
> & { authSecret: string };

export type CompanyMailboxSummary = Omit<
  ICompanyMailbox,
  'encryptedAuthSecret' | 'grantHistory'
> & {
  id: string;
  credentialPresent: boolean;
};
