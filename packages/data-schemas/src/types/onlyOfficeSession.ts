import type { Document } from 'mongoose';

export type OnlyOfficeSessionState = 'open' | 'saved' | 'revoked';
export type OnlyOfficeMode = 'view' | 'edit';
export type OnlyOfficeSourceKind = 'attachment' | 'filex';

export interface IOnlyOfficeSession extends Document {
  sessionId: string;
  documentKey: string;
  userId: string;
  tenantId?: string;
  accessScopeId: string;
  conversationId: string;
  sourceFileId: string;
  sourceKind?: OnlyOfficeSourceKind;
  filexTenantId?: string;
  filexProjectId?: string;
  filexResourceId?: string;
  filexPath?: string;
  leafSessionHash?: string;
  sourceSha256?: string;
  sourceUpdatedAt: Date;
  sourceBytes: number;
  sourceFilename: string;
  mode: OnlyOfficeMode;
  expiresAt: Date;
  state: OnlyOfficeSessionState;
  saveReceiptIds: string[];
  saveReceipts: OnlyOfficeSaveReceiptRecord[];
  filexSaveOperations: OnlyOfficeFilexSaveOperationRecord[];
  resultFileId?: string;
  savedAt?: Date;
  revokedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface OnlyOfficeSaveReceiptRecord {
  receiptId: string;
  resultFileId: string;
  sha256?: string;
  bytes?: number;
}

export interface OnlyOfficeFilexSaveOperationRecord {
  operationId: string;
  userId: string;
  filexProjectId: string;
  filexResourceId: string;
  sessionId: string;
  resultFileId: string;
  destinationPath: string;
  sha256: string;
  bytes: number;
  status: 'pending' | 'complete';
  savedAt?: Date;
  acknowledgedAt?: Date;
}

export interface CreateOnlyOfficeSessionInput {
  userId: string;
  tenantId?: string;
  /** Must come from a verified request authorization context, never the client body. */
  accessScopeId: string;
  conversationId: string;
  sourceFileId: string;
  mode?: OnlyOfficeMode;
  ttlSeconds: number;
  maxFileBytes: number;
}

export interface CreateFilexOnlyOfficeSessionInput {
  userId: string;
  tenantId?: string;
  filexTenantId: string;
  /** Must come from a verified request authorization context, never the client body. */
  accessScopeId: string;
  conversationId: string;
  filexProjectId: string;
  filexResourceId: string;
  filexPath: string;
  leafSessionHash: string;
  sourceFilename: string;
  sourceBytes: number;
  sourceSha256: string;
  mode?: OnlyOfficeMode;
  ttlSeconds: number;
  maxFileBytes: number;
}

export interface OnlyOfficeSessionScope {
  sessionId: string;
  userId: string;
  tenantId?: string;
  accessScopeId: string;
}

export interface OnlyOfficeSaveReceiptInput extends OnlyOfficeSessionScope {
  receiptId: string;
  resultFileId: string;
  sha256?: string;
  bytes?: number;
  /** Status 2 is the final save; status 6 is a force-save while editing continues. */
  complete?: boolean;
}

export interface OnlyOfficeFilexSaveOperationInput extends OnlyOfficeSessionScope {
  operationId: string;
  resultFileId: string;
  destinationPath: string;
  sha256: string;
  bytes: number;
}

export interface OnlyOfficeFilexSaveUploadEvidence {
  userId: string;
  tenantId?: string;
  accessScopeId: string;
  filexProjectId: string;
  filexResourceId: string;
  sessionId: string;
  operationId: string;
  destinationPath: string;
  sha256: string;
  bytes: number;
}

export interface OnlyOfficeFilexSaveOperationLookupEvidence
  extends OnlyOfficeFilexSaveUploadEvidence {
  currentSessionId: string;
}

export interface OnlyOfficeFilexSaveOperationResult {
  status: 'pending' | 'complete';
  operation: OnlyOfficeFilexSaveOperationRecord;
}
