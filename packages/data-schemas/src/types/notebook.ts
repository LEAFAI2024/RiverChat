import type { Document, Types } from 'mongoose';

export interface NotebookHistoryEntry {
  title: string;
  content: string;
  archived: boolean;
  categoryPath?: string[];
  revision: number;
  changedAt: Date;
}

export interface NotebookRecord {
  id: string;
  revision: number;
  kind: 'note' | 'daily_log';
  title: string;
  content: string;
  source: { kind: 'manual' | 'chat' | 'activity'; reference: string };
  archived: boolean;
  categoryPath?: string[];
  history: NotebookHistoryEntry[];
  createdAt: Date;
  updatedAt: Date;
}

export interface INotebook extends Document, Omit<NotebookRecord, 'id' | 'revision'> {
  id: string;
  user: Types.ObjectId;
  tenantId?: string;
  __v: number;
}
