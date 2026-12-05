import type { CapabilityExecutionDescriptor } from './capabilityExecution';

type Arguments = Readonly<Record<string, unknown>>;
export type CapabilityArgumentResult =
  | { ok: true; value: Arguments }
  | { ok: false; code: 'CAPABILITY_ARGUMENTS_INVALID' };

export type CapabilityUnchangedToolBinding = {
  executingAgentId: string;
  toolName: string;
  sourceRef: string;
  sourceRevision: string;
  invocation: 'direct' | { capabilityId: string; revision: number };
};

export type CapabilityExecutionEnrollment =
  | { status: 'enrolled'; descriptor: CapabilityExecutionDescriptor }
  | { status: 'unchanged' }
  | { status: 'unavailable'; code: string };

/** Server-owned task selection narrows, but never grants, capability authority. */
export type CapabilityExecutionSelection = (input: {
  descriptor: CapabilityExecutionDescriptor;
  executingAgentId?: string;
  phase: 'publication' | 'invocation';
}) => boolean;
