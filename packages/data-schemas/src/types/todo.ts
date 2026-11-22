import type { Document, Types } from 'mongoose';

/** Server-bound authority; never accepted directly from a model or public request. */
export interface TodoAgentExecution {
  channel: 'chat';
  masterAgentId?: string;
  principalCreatedAt?: string;
  identityTenantId?: string;
  assignment?: { conversationId: string; descriptionRevision: number; agentId?: string };
  leafSessionHash?: string;
}

export interface TodoWakeOccurrence {
  id: string;
  sourceRevision: number;
  dueAt: Date;
  phase: 'reserved' | 'queued' | 'admitted' | 'waiting' | 'completed' | 'failed';
  conversationId: string;
  agentId: string;
  descriptionRevision: number;
  parentMessageId: string;
  clientRequestId: string;
  queuedTurnId?: string;
  failureCode?: string;
}

export interface TodoRecord {
  wakeFailureCode?: string;
  id: string;
  revision: number;
  title: string;
  purpose: string;
  status: 'pending' | 'waiting' | 'running' | 'needs_attention' | 'completed' | 'cancelled';
  nextWakeAt?: Date;
  timezone: string;
  wake?:
    | { target: 'master' }
    | {
        target: 'window';
        conversationId: string;
        descriptionRevision: number;
      };
  wakeState?: {
    phase: TodoWakeOccurrence['phase'];
    conversationId: string;
    failureCode?: string;
  };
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
  wakeFailureCode?: string;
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
  execution?: TodoAgentExecution;
  wakeOccurrence?: TodoWakeOccurrence;
  lastResult?: string;
  completedAt?: Date;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface ITodoDocument extends ITodo, Omit<Document, 'id'> {
  __v: number;
}
