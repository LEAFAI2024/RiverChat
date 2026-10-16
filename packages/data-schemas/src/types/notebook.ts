import type { Document, Types } from 'mongoose';
export interface INotebook extends Document {
  id: string;
  user: Types.ObjectId;
  tenantId?: string;
  kind: 'note' | 'daily_log';
  title: string;
  content: string;
  source: { kind: 'manual' | 'chat' | 'activity'; reference: string };
  archived: boolean;
  categoryPath?: string[];
  history: {
    title: string;
    content: string;
    archived: boolean;
    categoryPath?: string[];
    revision: number;
    changedAt: Date;
  }[];
  createdAt: Date;
  updatedAt: Date;
  __v: number;
}
