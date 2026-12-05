import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  capabilityExecutionIdentitySchema,
  capabilityExecutionAgentOperationBindingSchema,
  capabilityExecutionWorkScopeSchema,
} from 'librechat-data-provider';
import type {
  CapabilityExecutionDescriptor,
  CapabilityExecutionReceipt,
  CapabilityExecutionWorkScope,
} from 'librechat-data-provider';
import type {
  CapabilityRegistrationMethods,
  CapabilityWorkTransactionMethods,
} from '@librechat/data-schemas';
import type {
  CapabilityArgumentResult,
  CapabilityExecutionEnrollment,
  CapabilityExecutionSelection,
  CapabilityUnchangedToolBinding,
} from './execution';
import { matchesDescriptor, sortCapabilityExecutionDescriptors } from './capabilityDescriptor';

type Arguments = Readonly<Record<string, unknown>>;
type Failure = { ok: false; code: string };
export class WorkSessionError extends Error {
  readonly code = 'CAPABILITY_AUTHORITY_UNAVAILABLE';
  constructor() {
    super('CAPABILITY_AUTHORITY_UNAVAILABLE');
    this.name = 'WorkSessionError';
  }
}

interface SourceCompletionEvidence {
  operationId: string;
  attemptId: string;
  toolCallId: string;
  outcomeEvidenceRef: string;
  rawEvidenceRef?: string;
}

/** Server adapter transport only. References are still verified by the original native authority. */
export class WorkSessionSourceEvidenceError extends Error {
  readonly evidence: Readonly<SourceCompletionEvidence>;

  constructor(evidence: SourceCompletionEvidence, options: { cause: unknown }) {
    super('CAPABILITY_SOURCE_EXECUTION_FAILED', options);
    this.name = 'WorkSessionSourceEvidenceError';
    this.evidence = Object.freeze({
      operationId: evidence.operationId,
      attemptId: evidence.attemptId,
      toolCallId: evidence.toolCallId,
      outcomeEvidenceRef: evidence.outcomeEvidenceRef,
      ...(evidence.rawEvidenceRef !== undefined && { rawEvidenceRef: evidence.rawEvidenceRef }),
    });
  }
}

/** A persistence failure must remain observable without replacing the source error with success. */
export class WorkSessionCompletionError extends Error {
  readonly code = 'CAPABILITY_COMPLETION_PERSISTENCE_FAILED';

  constructor(
    cause: unknown,
    readonly sourceCause: unknown,
  ) {
    super('CAPABILITY_COMPLETION_PERSISTENCE_FAILED', { cause });
    this.name = 'WorkSessionCompletionError';
  }
}
/** Native completion references must point to real source-owned evidence, never model output. */
export interface WorkSessionAdapter {
  descriptor: CapabilityExecutionDescriptor;
  parse(input: Arguments): CapabilityArgumentResult;
  authorize(input: {
    stage: 'publication' | 'invocation' | 'dispatch';
    executingAgentId: string;
    arguments?: Arguments;
    /** Server-only SDK/request context. Never place this value in arguments, logs, or persistence. */
    nativeInvocation?: unknown;
  }): Promise<boolean>;
  execute(input: {
    arguments: Arguments;
    /** Public server-enrolled WorkSession reference ID, not the private Mongo work-row hash. */
    workId: string;
    /** Digest of the exact parsed/canonical arguments admitted for this attempt. */
    argumentsDigest: string;
    operationId: string;
    attemptId: string;
    toolCallId: string;
    /** Server-resolved Agent that owns this SDK tool call. */
    executingAgentId: string;
    /** Opaque server-owned source context; excluded from argument digest and durable records. */
    nativeInvocation?: unknown;
    signal?: AbortSignal;
    /** Must await this fence before any provider/native side effect. */
    beforeDispatch(): Promise<void>;
  }): Promise<{ outcomeEvidenceRef: string; rawEvidenceRef: string; value?: unknown }>;
}
export interface WorkSessionOptions {
  /** Must be wired from capabilityHub.execution.enabled; omitted/false always blocks the factory. */
  executionEnabled: boolean;
  store: CapabilityWorkTransactionMethods;
  registry: Pick<CapabilityRegistrationMethods, 'listRegistrations' | 'getRegistration'>;
  scope: CapabilityExecutionWorkScope;
  requestId: string;
  adapters: readonly WorkSessionAdapter[];
  unchangedTools: readonly CapabilityUnchangedToolBinding[];
  /** Server-owned task selection is required and cannot grant native authority. */
  selection: CapabilityExecutionSelection;
}
export type WorkSessionAttemptStatus =
  | { status: 'absent' }
  | {
      status: 'not_dispatched';
      operationId: string;
      attemptId: string;
    }
  | {
      status: 'unresolved';
      operationId: string;
      attemptId: string;
      rawCompletion: 'pending' | 'complete';
    }
  | {
      status: 'terminal';
      receipt: CapabilityExecutionReceipt;
      completionSource?: 'native' | 'hub_pre_dispatch_release';
      rawCompletion: 'pending' | 'complete';
    };
export interface WorkSession {
  requestId: string;
  runId: string;
  projectTools(executingAgentId: string): Promise<CapabilityExecutionDescriptor[]>;
  resolveEnrollment(
    toolName: string,
    executingAgentId: string,
    input: Arguments,
  ): Promise<CapabilityExecutionEnrollment>;
  readReceipt(toolCallId: string): Promise<CapabilityExecutionReceipt | null>;
  /** Distinguishes absence, pre-dispatch admission, unresolved dispatch, and terminal receipt. */
  readAttemptStatus(toolCallId: string): Promise<WorkSessionAttemptStatus>;
  invoke(input: {
    toolName: string;
    toolCallId: string;
    arguments: Arguments;
    executingAgentId: string;
    /** Trusted SDK/server context only; never copy model arguments into this field. */
    nativeInvocation?: unknown;
    signal?: AbortSignal;
  }): Promise<{ ok: true; receipt: CapabilityExecutionReceipt; value?: unknown } | Failure>;
}
export function canonicalArguments(input: Arguments): { args: Arguments; argumentsDigest: string } {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new Error('CAPABILITY_ARGUMENTS_INVALID');
  const parents = new Set<object>();
  function canonical(value: unknown, depth = 0): string {
    if (depth > 64) throw new Error('CAPABILITY_ARGUMENTS_INVALID');
    if (value === null || typeof value === 'string' || typeof value === 'boolean')
      return JSON.stringify(value);
    if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
    if (typeof value !== 'object' || parents.has(value))
      throw new Error('CAPABILITY_ARGUMENTS_INVALID');
    parents.add(value);
    let result: string;
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype)
        throw new Error('CAPABILITY_ARGUMENTS_INVALID');
      for (let index = 0; index < value.length; index++)
        if (!Object.prototype.hasOwnProperty.call(value, index))
          throw new Error('CAPABILITY_ARGUMENTS_INVALID');
      result = `[${value.map((item) => canonical(item, depth + 1)).join(',')}]`;
    } else {
      if (
        Object.getPrototypeOf(value) !== Object.prototype &&
        Object.getPrototypeOf(value) !== null
      )
        throw new Error('CAPABILITY_ARGUMENTS_INVALID');
      result = `{${Object.keys(value)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonical(Reflect.get(value, key), depth + 1)}`)
        .join(',')}}`;
    }
    parents.delete(value);
    return result;
  }
  const value = canonical(input);
  if (Buffer.byteLength(value) > 1_048_576) throw new Error('CAPABILITY_ARGUMENTS_INVALID');
  let args: Arguments;
  try {
    args = JSON.parse(value) as Arguments;
  } catch {
    throw new Error('CAPABILITY_ARGUMENTS_INVALID');
  }
  return { args: freeze(args), argumentsDigest: createHash('sha256').update(value).digest('hex') };
}
const key = (value: CapabilityExecutionDescriptor) =>
  JSON.stringify([value.capabilityId, value.operation]);
const hasId = (value: string) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= 256 &&
  value.trim() === value &&
  !/\p{Cc}/u.test(value);
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

/** One server-bound work session. Native dispatch remains behind the transactional permit. */
export async function createWorkSession(options: WorkSessionOptions): Promise<WorkSession> {
  if (
    !options ||
    options.executionEnabled !== true ||
    typeof options.selection !== 'function' ||
    !options.store ||
    typeof options.store.reserveOperation !== 'function' ||
    typeof options.store.releaseUndispatched !== 'function' ||
    typeof options.store.readDispatchPermit !== 'function'
  )
    throw new WorkSessionError();
  const scope = freeze(capabilityExecutionWorkScopeSchema.parse(options.scope));
  const requestId = options.requestId;
  const store = options.store;
  const registry = options.registry;
  const selection = options.selection;
  const isSelected = (
    descriptor: CapabilityExecutionDescriptor,
    executingAgentId: string,
    phase: 'publication' | 'invocation',
  ) => selection({ descriptor: structuredClone(descriptor), executingAgentId, phase }) === true;
  if (!hasId(requestId)) throw new Error('CAPABILITY_CONTEXT_REQUIRED');
  const adapters = new Map<string, WorkSessionAdapter>();
  for (const adapter of options.adapters) {
    const current = structuredClone(adapter.descriptor);
    if (adapters.has(key(current))) throw new Error('CAPABILITY_BINDING_CONFLICT');
    adapters.set(key(current), { ...adapter, descriptor: current });
  }
  const unchanged = structuredClone(options.unchangedTools);
  if (!Array.isArray(unchanged)) throw new Error('CAPABILITY_BINDING_CONFLICT');
  for (const binding of unchanged) {
    if (
      !hasId(binding.executingAgentId) ||
      !hasId(binding.toolName) ||
      !hasId(binding.sourceRef) ||
      !hasId(binding.sourceRevision) ||
      (binding.invocation === 'direct' && binding.toolName === 'leaf_capability_invoke') ||
      (binding.invocation !== 'direct' &&
        (!binding.invocation ||
          !hasId(binding.invocation.capabilityId) ||
          !Number.isSafeInteger(binding.invocation.revision) ||
          binding.invocation.revision < 1))
    )
      throw new Error('CAPABILITY_BINDING_CONFLICT');
    if (
      [...adapters.values()].some(
        ({ descriptor }) =>
          descriptor.sourceRef === binding.sourceRef ||
          (binding.invocation === 'direct'
            ? descriptor.toolName === binding.toolName
            : descriptor.capabilityId === binding.invocation.capabilityId),
      )
    )
      throw new Error('CAPABILITY_BINDING_CONFLICT');
  }
  const begun = await store.begin(scope);
  if (!begun.ok) throw new Error(begun.error.code);
  async function select(toolName: string, agentId: string, input: Arguments) {
    const matches = [...adapters.values()].filter(
      (adapter) => adapter.descriptor.toolName === toolName && adapter.parse(input).ok,
    );
    const deferred = unchanged.filter(
      (item) =>
        item.executingAgentId === agentId &&
        item.toolName === toolName &&
        (item.invocation === 'direct' ||
          (input.capabilityId === item.invocation.capabilityId &&
            input.revision === item.invocation.revision)),
    );
    if (matches.length > 1 || deferred.length > 1 || (matches.length && deferred.length))
      return { status: 'unavailable', code: 'CAPABILITY_BINDING_CONFLICT' } as const;
    if (!matches.length) {
      if (!deferred.length)
        return {
          status: 'unavailable',
          code: [...adapters.values()].some((a) => a.descriptor.toolName === toolName)
            ? 'CAPABILITY_ARGUMENTS_INVALID'
            : 'CAPABILITY_NOT_REGISTERED',
        } as const;
      const barrier = await store.readBarrier(scope);
      if (!barrier.ok) return { status: 'unavailable', code: barrier.error.code } as const;
      return barrier.value.status === 'blocked'
        ? ({ status: 'unavailable', code: barrier.value.code } as const)
        : ({ status: 'unchanged' } as const);
    }
    const adapter = matches[0];
    const current = await registry.getRegistration(
      scope.tenantId,
      adapter.descriptor.capabilityId,
      adapter.descriptor.operation,
    );
    if (
      !current ||
      !matchesDescriptor(current.descriptor, adapter.descriptor) ||
      !(await adapter.authorize({ stage: 'publication', executingAgentId: agentId })) ||
      !isSelected(adapter.descriptor, agentId, 'publication')
    )
      return { status: 'unavailable', code: 'CAPABILITY_NOT_REGISTERED' } as const;
    return { status: 'enrolled', adapter } as const;
  }
  return {
    requestId,
    runId: scope.runId,
    async projectTools(executingAgentId: string): Promise<CapabilityExecutionDescriptor[]> {
      if (!hasId(executingAgentId)) throw new Error('CAPABILITY_AGENT_REQUIRED');
      const rows = await registry.listRegistrations(scope.tenantId, [
        ...new Set([...adapters.values()].map(({ descriptor }) => descriptor.toolName)),
      ]);
      const visible: CapabilityExecutionDescriptor[] = [];
      for (const descriptor of rows) {
        const adapter = adapters.get(key(descriptor));
        if (
          adapter &&
          matchesDescriptor(adapter.descriptor, descriptor) &&
          (await adapter.authorize({ stage: 'publication', executingAgentId })) &&
          isSelected(descriptor, executingAgentId, 'publication')
        )
          visible.push(structuredClone(descriptor));
      }
      return sortCapabilityExecutionDescriptors(visible);
    },
    async resolveEnrollment(
      toolName: string,
      executingAgentId: string,
      input: Arguments,
    ): Promise<CapabilityExecutionEnrollment> {
      if (!hasId(executingAgentId))
        return { status: 'unavailable', code: 'CAPABILITY_AGENT_REQUIRED' };
      const selected = await select(toolName, executingAgentId, input);
      return selected.status === 'enrolled'
        ? { status: 'enrolled', descriptor: structuredClone(selected.adapter.descriptor) }
        : selected;
    },
    async readReceipt(toolCallId: string): Promise<CapabilityExecutionReceipt | null> {
      if (!hasId(toolCallId)) throw new Error('CAPABILITY_CONTEXT_REQUIRED');
      const found = await store.readAttemptByCall(scope, requestId, toolCallId);
      if (!found.ok) throw new Error(found.error.code);
      return found.value?.receipt ?? null;
    },
    async readAttemptStatus(toolCallId: string): Promise<WorkSessionAttemptStatus> {
      if (!hasId(toolCallId)) throw new Error('CAPABILITY_CONTEXT_REQUIRED');
      const found = await store.readAttemptByCall(scope, requestId, toolCallId);
      if (!found.ok) throw new Error(found.error.code);
      const attempt = found.value;
      if (!attempt) return { status: 'absent' };
      if (attempt.receipt) {
        return {
          status: 'terminal',
          receipt: structuredClone(attempt.receipt),
          ...(attempt.completionSource && { completionSource: attempt.completionSource }),
          rawCompletion: attempt.rawCompletion.state,
        };
      }
      if (!attempt.dispatched) {
        return {
          status: 'not_dispatched',
          operationId: attempt.operationId,
          attemptId: attempt.attemptId,
        };
      }
      return {
        status: 'unresolved',
        operationId: attempt.operationId,
        attemptId: attempt.attemptId,
        rawCompletion: attempt.rawCompletion.state,
      };
    },
    async invoke(input: {
      toolName: string;
      toolCallId: string;
      arguments: Arguments;
      executingAgentId: string;
      nativeInvocation?: unknown;
      signal?: AbortSignal;
    }): Promise<{ ok: true; receipt: CapabilityExecutionReceipt; value?: unknown } | Failure> {
      const { toolName, toolCallId, executingAgentId, nativeInvocation, signal } = input;
      if (!hasId(executingAgentId) || !hasId(toolCallId) || !hasId(toolName))
        return { ok: false, code: 'CAPABILITY_CONTEXT_REQUIRED' };
      const sourceArguments = canonicalArguments(input.arguments).args;
      const selected = await select(toolName, executingAgentId, sourceArguments);
      if (selected.status !== 'enrolled')
        return {
          ok: false,
          code: selected.status === 'unavailable' ? selected.code : 'CAPABILITY_NOT_REGISTERED',
        };
      const adapter = selected.adapter;
      const parsed = adapter.parse(sourceArguments);
      if (!parsed.ok) return parsed;
      const { args, argumentsDigest } = canonicalArguments(parsed.value);

      const existingCallResult = async (
        operationId: string,
      ): Promise<
        { ok: true; receipt: CapabilityExecutionReceipt; value?: unknown } | Failure | undefined
      > => {
        const existing = await store.readAttemptByCall(scope, requestId, toolCallId);
        if (!existing.ok) return { ok: false, code: existing.error.code };
        const current = existing.value;
        if (!current) return undefined;
        if (current.operationId !== operationId || current.argumentsDigest !== argumentsDigest)
          return { ok: false, code: 'CAPABILITY_WORK_ATTEMPT_CONFLICT' };
        if (current.receipt) return { ok: false, code: 'CAPABILITY_CALL_ALREADY_SETTLED' };
        if (current.dispatched) return { ok: false, code: 'CAPABILITY_RECONCILIATION_REQUIRED' };
        const released = await store.releaseUndispatched(scope, current.attemptId);
        if (released.ok) return { ok: true, receipt: released.value };
        if (released.error.code === 'CAPABILITY_EXECUTION_FENCE_LOST')
          return { ok: false, code: 'CAPABILITY_RECONCILIATION_REQUIRED' };
        if (
          released.error.code === 'CAPABILITY_OPERATION_IN_PROGRESS' ||
          released.error.code === 'CAPABILITY_WORK_BINDING_UNAVAILABLE'
        )
          return { ok: false, code: 'CAPABILITY_OPERATION_IN_PROGRESS' };
        return { ok: false, code: released.error.code };
      };
      if (
        !(await adapter.authorize({
          stage: 'invocation',
          executingAgentId,
          arguments: args,
          nativeInvocation,
        }))
      )
        return { ok: false, code: 'CAPABILITY_EXECUTION_DENIED' };
      if (!isSelected(adapter.descriptor, executingAgentId, 'invocation'))
        return { ok: false, code: 'CAPABILITY_TASK_SELECTION_DENIED' };
      const reservation = await store.reserveOperation(scope, {
        requestId,
        toolCallId,
        executingAgentId,
        descriptor: structuredClone(adapter.descriptor),
      });
      if (!reservation.ok) return { ok: false, code: reservation.error.code };
      const operation = capabilityExecutionAgentOperationBindingSchema.parse(reservation.value);
      if (operation.executingAgentId !== executingAgentId)
        return { ok: false, code: 'CAPABILITY_OPERATION_BINDING_CONFLICT' };
      const {
        description: _description,
        inputSchema: _input,
        outputSchema: _output,
        usage: _usage,
        ...identity
      } = adapter.descriptor;
      if (
        !isDeepStrictEqual(operation.descriptor, capabilityExecutionIdentitySchema.parse(identity))
      )
        return { ok: false, code: 'CAPABILITY_OPERATION_BINDING_CONFLICT' };
      const prior = await existingCallResult(operation.operationId);
      if (prior) return prior;
      const admission = await store.admit(scope, {
        operationId: operation.operationId,
        requestId,
        toolCallId,
        argumentsDigest,
      });
      if (!admission.ok) return { ok: false, code: admission.error.code };
      if (admission.value.dispatched || admission.value.receipt)
        return {
          ok: false,
          code: admission.value.receipt
            ? 'CAPABILITY_CALL_ALREADY_SETTLED'
            : 'CAPABILITY_RECONCILIATION_REQUIRED',
        };
      const dispatchPermit = await store.readDispatchPermit(scope, {
        requestId,
        toolCallId,
        argumentsDigest,
      });
      if (!dispatchPermit.ok) return { ok: false, code: dispatchPermit.error.code };
      if (
        dispatchPermit.value.attemptId !== admission.value.attemptId ||
        !hasId(dispatchPermit.value.invocationToken)
      )
        return { ok: false, code: 'CAPABILITY_WORK_ATTEMPT_CONFLICT' };
      const invocationToken = dispatchPermit.value.invocationToken;
      let started = false;
      let result: Awaited<ReturnType<WorkSessionAdapter['execute']>>;
      try {
        result = await adapter.execute({
          arguments: args,
          workId: scope.work.reference.referenceId,
          argumentsDigest,
          operationId: operation.operationId,
          attemptId: admission.value.attemptId,
          toolCallId,
          executingAgentId,
          nativeInvocation,
          signal,
          beforeDispatch: async () => {
            if (started || signal?.aborted) throw new Error('CAPABILITY_EXECUTION_DENIED');
            started = true;
            const current = await registry.getRegistration(
              scope.tenantId,
              adapter.descriptor.capabilityId,
              adapter.descriptor.operation,
            );
            if (
              !current ||
              !matchesDescriptor(current.descriptor, adapter.descriptor) ||
              !(await adapter.authorize({
                stage: 'dispatch',
                executingAgentId,
                arguments: args,
                nativeInvocation,
              })) ||
              !isSelected(adapter.descriptor, executingAgentId, 'invocation')
            )
              throw new Error('CAPABILITY_EXECUTION_DENIED');
            if (signal?.aborted) throw new Error('CAPABILITY_EXECUTION_DENIED');
            if (!isSelected(adapter.descriptor, executingAgentId, 'invocation'))
              throw new Error('CAPABILITY_EXECUTION_DENIED');
            const permit = await store.markDispatched(
              scope,
              admission.value.attemptId,
              invocationToken,
            );
            if (!permit.ok) throw new Error(permit.error.code);
          },
        });
      } catch (error) {
        const sourceEvidenceError =
          error instanceof WorkSessionSourceEvidenceError ? error : undefined;
        const sourceCause = sourceEvidenceError?.cause ?? error;
        let sourceReceiptSaved = false;
        if (sourceEvidenceError) {
          const evidence = sourceEvidenceError.evidence;
          if (
            evidence.operationId === operation.operationId &&
            evidence.attemptId === admission.value.attemptId &&
            evidence.toolCallId === toolCallId &&
            hasId(evidence.outcomeEvidenceRef)
          ) {
            try {
              const completed = await store.complete(
                scope,
                admission.value.attemptId,
                evidence.outcomeEvidenceRef,
              );
              if (!completed.ok) throw new Error(completed.error.code);
              const rawEvidenceRef = evidence.rawEvidenceRef;
              if (rawEvidenceRef !== undefined && hasId(rawEvidenceRef)) {
                const raw = await store.completeRaw(
                  scope,
                  admission.value.attemptId,
                  rawEvidenceRef,
                );
                if (!raw.ok) throw new Error(raw.error.code);
              }
              sourceReceiptSaved = true;
            } catch (completionError) {
              throw new WorkSessionCompletionError(completionError, sourceCause);
            }
          }
        }
        if (!sourceReceiptSaved) {
          try {
            const released = await store.releaseUndispatched(
              scope,
              admission.value.attemptId,
              invocationToken,
            );
            if (
              !released.ok &&
              released.error.code !== 'CAPABILITY_EXECUTION_FENCE_LOST' &&
              released.error.code !== 'CAPABILITY_OPERATION_IN_PROGRESS'
            )
              throw new Error(released.error.code);
          } catch (releaseError) {
            throw new WorkSessionCompletionError(releaseError, sourceCause);
          }
        }
        throw sourceCause;
      }
      if (!hasId(result.outcomeEvidenceRef)) throw new Error('CAPABILITY_EVIDENCE_REQUIRED');
      const completed = await store.complete(
        scope,
        admission.value.attemptId,
        result.outcomeEvidenceRef,
      );
      if (!completed.ok) return { ok: false, code: completed.error.code };
      if (!hasId(result.rawEvidenceRef)) throw new Error('CAPABILITY_EVIDENCE_REQUIRED');
      const raw = await store.completeRaw(scope, admission.value.attemptId, result.rawEvidenceRef);
      if (!raw.ok) return { ok: false, code: raw.error.code };
      return {
        ok: true,
        receipt: completed.value,
        ...(completed.value.disposition.status === 'succeeded' &&
          result.value !== undefined && {
            value: result.value,
          }),
      };
    },
  };
}
