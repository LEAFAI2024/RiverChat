import type { Document, Types } from 'mongoose';

export type WorkHandoffStatus =
  | 'pending'
  | 'running'
  | 'waiting'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancel_requested'
  | 'needs_attention'
  | 'cancelled';

export interface WorkHandoffRecord {
  id: string;
  revision: number;
  senderUserId: string;
  recipientUserId: string;
  senderAgentId: string;
  recipientAgentId: string;
  groupId: string;
  taskId?: string;
  workOrderId?: string;
  sourceVersion: string;
  instruction: string;
  status: WorkHandoffStatus;
  resultRef?: string;
  lastDraftId?: string;
  waitingReason?: 'data' | 'approval' | 'external_receipt';
  waitingRef?: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Metadata returned by privileged discovery; handoff instructions are never loaded. */
export type WorkHandoffAdministrativeSummary = Pick<
  WorkHandoffRecord,
  | 'id'
  | 'revision'
  | 'senderUserId'
  | 'recipientUserId'
  | 'groupId'
  | 'workOrderId'
  | 'status'
  | 'createdAt'
  | 'updatedAt'
>;

export interface IWorkHandoff {
  id: string;
  tenantId: string;
  senderUser: Types.ObjectId;
  recipientUser: Types.ObjectId;
  senderAgentId: string;
  recipientAgentId: string;
  groupId: string;
  taskId?: string;
  workOrderId?: string;
  sourceVersion: string;
  instruction: string;
  status: WorkHandoffStatus;
  resultRef?: string;
  lastDraftId?: string;
  waitingReason?: 'data' | 'approval' | 'external_receipt';
  waitingRef?: string;
  claimToken?: string;
  claimExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface IWorkHandoffDocument extends IWorkHandoff, Omit<Document, 'id'> {
  __v: number;
}
