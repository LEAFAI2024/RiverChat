import type { Document, Types } from 'mongoose';

export type NotebookDailyLogRevocationState = 'pending' | 'complete';

export interface INotebookDailyLogRevocation extends Document {
  user: Types.ObjectId;
  tenantId?: string | null;
  conversationId: string;
  state: NotebookDailyLogRevocationState;
  completedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
