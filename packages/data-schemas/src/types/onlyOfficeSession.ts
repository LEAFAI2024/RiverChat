import type { Document } from 'mongoose';

export type OnlyOfficeSessionState = 'open' | 'saved' | 'revoked';
export type OnlyOfficeMode = 'view' | 'edit';

export interface IOnlyOfficeSession extends Document {
  sessionId: string;
  documentKey: string;
  userId: string;
  tenantId?: string;
  accessScopeId: string;
  conversationId: string;
  sourceFileId: string;
  sourceUpdatedAt: Date;
  sourceBytes: number;
  sourceFilename: string;
  mode: OnlyOfficeMode;
  expiresAt: Date;
  state: OnlyOfficeSessionState;
  saveReceiptIds: string[];
  resultFileId?: string;
  savedAt?: Date;
  revokedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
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

export interface OnlyOfficeSessionScope {
  sessionId: string;
  userId: string;
  tenantId?: string;
  accessScopeId: string;
}

export interface OnlyOfficeSaveReceiptInput extends OnlyOfficeSessionScope {
  receiptId: string;
  resultFileId: string;
  /** Status 2 is the final save; status 6 is a force-save while editing continues. */
  complete?: boolean;
}
