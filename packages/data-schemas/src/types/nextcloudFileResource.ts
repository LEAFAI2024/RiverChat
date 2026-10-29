import type { Document, Types } from 'mongoose';

export interface NextcloudFileResourceRecord {
  id: string;
  tenantId: string;
  projectId: string;
  serverUrl: string;
  displayName: string;
  username: string;
  rootPath: string;
  credentialPresent: boolean;
  active: boolean;
  revision: number;
  createdBy: string;
  updatedBy: string;
}

export interface INextcloudFileResource {
  tenantId: string;
  projectId: string;
  serverUrl: string;
  displayName: string;
  username: string;
  encryptedAppPassword: string;
  rootPath: string;
  credentialPresent: boolean;
  active: boolean;
  revision: number;
  createdBy: Types.ObjectId;
  updatedBy: Types.ObjectId;
}

export interface INextcloudFileResourceDocument extends INextcloudFileResource, Document {}
