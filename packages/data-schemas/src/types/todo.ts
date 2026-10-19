import type { Document, Types } from 'mongoose';

export interface TodoRecord {
  id: string;
  revision: number;
  title: string;
  purpose: string;
  status: 'pending' | 'waiting' | 'running' | 'needs_attention' | 'completed' | 'cancelled';
  nextWakeAt?: Date;
  timezone: string;
  source: {
    kind: 'work' | 'instruction' | 'memory' | 'meeting' | 'agent';
    reference: string;
    instruction: string;
  };
  work?: {
    groupId: string;
    taskId?: string;
    subtaskId?: string;
    workOrderId?: string;
  };
}

export interface ITodo {
  id: string;
  user: Types.ObjectId;
  tenantId?: string;
  title: string;
  purpose: string;
  status: 'pending' | 'waiting' | 'running' | 'needs_attention' | 'completed' | 'cancelled';
  action: 'notify_user' | 'resume_work' | 'prepare_content' | 'external_action';
  source: {
    kind: 'work' | 'instruction' | 'memory' | 'meeting' | 'agent';
    reference: string;
    instruction: string;
  };
  work?: {
    groupId: string;
    taskId?: string;
    subtaskId?: string;
    workOrderId?: string;
  };
  wakeMode: 'time' | 'event' | 'manual';
  timezone: string;
  nextWakeAt?: Date;
  deadlineAt?: Date;
  waitingFor?: string;
  contextRefs?: string[];
  agentId?: string;
  lastResult?: string;
  completedAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface ITodoDocument extends ITodo, Omit<Document, 'id'> {
  __v: number;
}
