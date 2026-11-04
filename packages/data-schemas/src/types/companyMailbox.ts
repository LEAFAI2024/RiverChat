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

export interface CompanyMailboxProviderIdentity {
  username: string;
  storageHost: string;
  storagePort: number;
  storageSecurity: 'ssl' | 'imaps' | 'tls';
}

export interface CompanyMailboxAdminRecord {
  id: string;
  tenantId: string;
  displayName: string;
  emailAddress: string;
  authUsername: string;
  credentialPresent: boolean;
  connectionVerified: boolean;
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
  authUsername: string;
  encryptedAuthSecret: string;
  credentialPresent: boolean;
  connectionIdentity?: CompanyMailboxProviderIdentity;
  connectionVerified?: boolean;
  /** Current Roundcube credential/config contract version. */
  roundcubeConfigVersion?: 1;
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

export type CompanyMailboxSummary = Omit<
  ICompanyMailbox,
  'encryptedAuthSecret' | 'connectionIdentity' | 'grantHistory'
> & {
  id: string;
  credentialPresent: boolean;
};
