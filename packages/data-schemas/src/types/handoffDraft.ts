import type { Document, Types } from 'mongoose';

/** A draft is a saved work product, never evidence of approval or external delivery. */
export interface WorkHandoffDraftRecord {
  id: string;
  handoffId: string;
  recipientUserId: string;
  groupId: string;
  workOrderId: string;
  sourceVersion: string;
  content: string;
  committed: boolean;
  createdAt: Date;
}

export interface IWorkHandoffDraft {
  id: string;
  tenantId: string;
  handoffId: string;
  recipientUser: Types.ObjectId;
  groupId: string;
  workOrderId: string;
  sourceVersion: string;
  content: string;
  committed: boolean;
  createdAt: Date;
}

export interface IWorkHandoffDraftDocument extends IWorkHandoffDraft, Omit<Document, 'id'> {}
