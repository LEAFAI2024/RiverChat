import { createHash } from 'node:crypto';
import type { HookCallback } from '@librechat/agents';
import type {
  CapabilityExecutionDescriptor,
  CapabilityExecutionReceipt,
} from '../mcp/capabilityExecution';
import type { CapabilityExecutionEnrollment } from '../mcp/execution';
import type { WorkSession } from '../mcp/workSession';

/** Supplied by the Hub for one authenticated run; model-visible tool output is never authority. */
export interface AgentCapabilityExecutionPort {
  readonly requestId: string;
  readonly runId: string;
  resolveEnrollment(
    toolName: string,
    executingAgentId: string,
    toolInput: Readonly<Record<string, unknown>>,
  ): Promise<CapabilityExecutionEnrollment>;
  /** Only the current request's latest attempt; historical receipts stay inside Hub admission. */
  readReceipt(toolCallId: string, toolName?: string): Promise<CapabilityExecutionReceipt | null>;
}

export interface AgentRunExecutionPort extends AgentCapabilityExecutionPort {
  invoke: WorkSession['invoke'];
  /** Opaque request-owned native adapter handle; never derived from model arguments. */
  readonly nativeInvocation?: unknown;
  readonly managedToolNames?: ReadonlySet<string>;
  readonly managedEmailSend?: boolean;
}

type ExecutionBlock =
  | 'CAPABILITY_AUTHORITY_UNAVAILABLE'
  | 'CAPABILITY_RECEIPT_REQUIRED'
  | 'CAPABILITY_RECEIPT_MISMATCH'
  | 'CAPABILITY_RECONCILIATION_REQUIRED'
  | 'CAPABILITY_OPERATION_IN_PROGRESS'
  | 'CAPABILITY_RUN_REVOKED'
  | 'CAPABILITY_APPROVAL_REQUIRED'
  | 'CAPABILITY_CORRECTION_REQUIRED'
  | 'CAPABILITY_CALL_ALREADY_SETTLED'
  | 'CAPABILITY_EXECUTION_FAILED';

function enrollmentBlock(code: string): ExecutionBlock {
  switch (code) {
    case 'CAPABILITY_RECONCILIATION_REQUIRED':
    case 'CAPABILITY_OPERATION_IN_PROGRESS':
    case 'CAPABILITY_APPROVAL_REQUIRED':
    case 'CAPABILITY_RUN_REVOKED':
      return code;
    default:
      return 'CAPABILITY_AUTHORITY_UNAVAILABLE';
  }
}

/** Run-local cancellation reason; the durable Hub receipt remains outcome authority. */
export class CapabilityExecutionHaltError extends Error {
  constructor(readonly code: ExecutionBlock) {
    super(code);
    this.name = 'CapabilityExecutionHaltError';
  }
}

export function isCapabilityExecutionHalt(error: unknown): error is CapabilityExecutionHaltError {
  return error instanceof CapabilityExecutionHaltError;
}

function fingerprint(descriptor: CapabilityExecutionDescriptor, input: Record<string, unknown>) {
  const stable = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stable);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, v]) => [k, stable(v)]),
      );
    }
    return value;
  };
  return createHash('sha256')
    .update(
      JSON.stringify([
        descriptor.capabilityId,
        descriptor.revision,
        descriptor.operation,
        stable(input),
      ]),
    )
    .digest('hex');
}

/**
 * Consume Hub receipts at the existing SDK boundaries. The Hub still owns atomic admission,
 * dispatch and reconciliation, including writes already proposed in a parallel tool batch.
 */
export function createAgentCapabilityExecution(
  port: AgentCapabilityExecutionPort,
  halt?: (reason: CapabilityExecutionHaltError) => void,
): {
  before: HookCallback<'PreToolUse'>;
  after: HookCallback<'PostToolBatch'>;
  completed: HookCallback<'PostToolUse'>;
  failed: HookCallback<'PostToolUseFailure'>;
} {
  if (!port.requestId || !port.runId) throw new Error('CAPABILITY_CONTEXT_REQUIRED');
  if (typeof port.resolveEnrollment !== 'function')
    throw new Error('CAPABILITY_ENROLLMENT_REQUIRED');
  const rejectedInputs = new Set<string>();
  const admittedDescriptors = new Map<string, CapabilityExecutionDescriptor>();
  const settledCalls = new Set<string>();
  let blocked: ExecutionBlock | undefined;
  const stop = (code: ExecutionBlock) => {
    if (!blocked) {
      blocked = code;
      halt?.(new CapabilityExecutionHaltError(code));
    }
    return { preventContinuation: true, stopReason: blocked };
  };
  const resolve = (
    toolName: string,
    actor: string | undefined,
    input: Readonly<Record<string, unknown>>,
  ): Promise<CapabilityExecutionEnrollment> =>
    actor
      ? port.resolveEnrollment(toolName, actor, input)
      : Promise.resolve({ status: 'unavailable', code: 'CAPABILITY_AGENT_REQUIRED' });
  const matches = (
    receipt: CapabilityExecutionReceipt,
    descriptor: CapabilityExecutionDescriptor,
    toolCallId: string,
  ) =>
    receipt.requestId === port.requestId &&
    receipt.runId === port.runId &&
    receipt.toolCallId === toolCallId &&
    receipt.capabilityId === descriptor.capabilityId &&
    receipt.capabilityRevision === descriptor.revision &&
    receipt.operation === descriptor.operation &&
    receipt.attemptId.length > 0 &&
    receipt.operationId.length > 0;

  const control: {
    before: HookCallback<'PreToolUse'>;
    after: HookCallback<'PostToolBatch'>;
  } = {
    before: async (input) => {
      try {
        const enrollment = await resolve(
          input.toolName,
          input.executingAgentId ?? input.agentId,
          input.toolInput,
        );
        settledCalls.delete(input.toolUseId);
        admittedDescriptors.delete(input.toolUseId);
        if (enrollment.status === 'unchanged')
          return blocked ? { decision: 'deny', reason: blocked, ...stop(blocked) } : {};
        if (enrollment.status === 'unavailable') {
          return {
            decision: 'deny',
            reason: enrollment.code,
            ...stop(enrollmentBlock(enrollment.code)),
          };
        }
        const descriptor = enrollment.descriptor;
        if (descriptor.toolName !== input.toolName)
          return {
            decision: 'deny',
            reason: 'CAPABILITY_BINDING_CONFLICT',
            ...stop('CAPABILITY_AUTHORITY_UNAVAILABLE'),
          };
        admittedDescriptors.set(input.toolUseId, descriptor);
        // Recovery and cleanup retain their own live Hub authorization. They do not clear this latch.
        if (blocked && descriptor.effect !== 'read' && descriptor.executionRole === 'normal') {
          return { decision: 'deny', reason: blocked, ...stop(blocked) };
        }
        if (rejectedInputs.has(fingerprint(descriptor, input.toolInput))) {
          return {
            decision: 'deny',
            reason: 'CAPABILITY_CORRECTION_REQUIRED',
            ...stop('CAPABILITY_CORRECTION_REQUIRED'),
          };
        }
        const receipt = await port.readReceipt(input.toolUseId, input.toolName);
        if (receipt) {
          if (!matches(receipt, descriptor, input.toolUseId)) {
            return {
              decision: 'deny',
              reason: 'CAPABILITY_RECEIPT_MISMATCH',
              ...stop('CAPABILITY_RECEIPT_MISMATCH'),
            };
          }
          // Resumed calls may retain the SDK call ID. Hub must consume the exact persisted approval
          // or prove a pre-dispatch retry before admitting another attempt under the same operation.
          if (
            receipt.disposition.status === 'approval_required' ||
            receipt.disposition.status === 'retryable'
          ) {
            return {};
          }
          return {
            decision: 'deny',
            reason: 'CAPABILITY_CALL_ALREADY_SETTLED',
            ...stop('CAPABILITY_CALL_ALREADY_SETTLED'),
          };
        }
        return {};
      } catch {
        return {
          decision: 'deny',
          reason: 'CAPABILITY_AUTHORITY_UNAVAILABLE',
          ...stop('CAPABILITY_AUTHORITY_UNAVAILABLE'),
        };
      }
    },
    after: async (input) => {
      try {
        for (const entry of input.entries) {
          if (settledCalls.has(entry.toolUseId)) continue;
          let descriptor = admittedDescriptors.get(entry.toolUseId);
          if (!descriptor) {
            const enrollment = await resolve(
              entry.toolName,
              input.executingAgentId ?? input.agentId,
              entry.toolInput,
            );
            if (enrollment.status === 'unchanged') {
              settledCalls.add(entry.toolUseId);
              continue;
            }
            if (enrollment.status === 'unavailable') {
              stop(enrollmentBlock(enrollment.code));
              continue;
            }
            if (enrollment.status === 'enrolled') descriptor = enrollment.descriptor;
          }
          if (!descriptor || descriptor.toolName !== entry.toolName) {
            stop('CAPABILITY_AUTHORITY_UNAVAILABLE');
            continue;
          }
          const receipt = await port.readReceipt(entry.toolUseId, entry.toolName);
          // Receipts are immutable per attempt; per-call and batch hooks share this observation.
          // This does not replace the Hub's persistent admission or revocation checks.
          settledCalls.add(entry.toolUseId);
          if (!receipt) {
            // A read rejected before dispatch may have no receipt (for example, schema validation).
            if (entry.status === 'error' && descriptor.effect === 'read') {
              rejectedInputs.add(fingerprint(descriptor, entry.toolInput));
            } else {
              stop('CAPABILITY_RECEIPT_REQUIRED');
            }
            continue;
          }
          if (!matches(receipt, descriptor, entry.toolUseId)) {
            stop('CAPABILITY_RECEIPT_MISMATCH');
            continue;
          }
          const disposition = receipt.disposition;
          if (disposition.status === 'uncertain') {
            stop('CAPABILITY_RECONCILIATION_REQUIRED');
          } else if (disposition.status === 'approval_required') {
            stop('CAPABILITY_APPROVAL_REQUIRED');
          } else if (disposition.status === 'rejected' || disposition.status === 'failed') {
            rejectedInputs.add(fingerprint(descriptor, entry.toolInput));
            if (disposition.status === 'failed' && descriptor.effect !== 'read')
              stop('CAPABILITY_EXECUTION_FAILED');
          }
        }
        return blocked ? { preventContinuation: true, stopReason: blocked } : {};
      } catch {
        return stop('CAPABILITY_AUTHORITY_UNAVAILABLE');
      }
    },
  };
  return {
    ...control,
    // Direct tools also need per-call settlement; batch hooks alone cover event-dispatched tools.
    completed: (input, signal) =>
      control.after(
        {
          ...input,
          hook_event_name: 'PostToolBatch',
          entries: [
            {
              toolName: input.toolName,
              toolUseId: input.toolUseId,
              toolInput: input.toolInput,
              toolOutput: input.toolOutput,
              status: 'success',
            },
          ],
        },
        signal,
      ),
    failed: (input, signal) =>
      control.after(
        {
          ...input,
          hook_event_name: 'PostToolBatch',
          entries: [
            {
              toolName: input.toolName,
              toolUseId: input.toolUseId,
              toolInput: input.toolInput,
              error: input.error,
              status: 'error',
            },
          ],
        },
        signal,
      ),
  };
}
