import { createHash } from 'node:crypto';

export interface MemoryOwner {
  userId: string;
  tenantId: string;
}

export interface MemoryNamespace extends MemoryOwner {
  generation: string;
  teamId: string;
  agentId: string;
  memoryUserId: string;
}

export class TencentMemoryError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'TencentMemoryError';
  }
}

function required(value: string): string {
  if (
    !value?.trim() ||
    value !== value.trim() ||
    ['default', 'global', '__legacy__'].includes(value)
  ) {
    throw new TencentMemoryError('MEMORY_SCOPE_REQUIRED');
  }
  return value;
}

function identity(kind: string, values: string[]): string {
  return `rc_${kind}_${createHash('sha256').update(JSON.stringify(values)).digest('hex')}`;
}

/** A backend-owned agent instance, never the shared agent-template identifier. */
export function createMemoryNamespace(owner: MemoryOwner, generation: string): MemoryNamespace {
  const tenantId = required(owner.tenantId);
  const userId = required(owner.userId);
  required(generation);
  return {
    tenantId,
    userId,
    generation,
    teamId: identity('tenant', [tenantId]),
    agentId: identity('private', [tenantId, userId, generation]),
    memoryUserId: identity('user', [tenantId, userId]),
  };
}

/** Even a reused browser conversation ID cannot merge two owners' pipeline sessions. */
export function createMemorySession(namespace: MemoryNamespace, conversationId: string): string {
  return identity('session', [namespace.agentId, required(conversationId)]);
}
