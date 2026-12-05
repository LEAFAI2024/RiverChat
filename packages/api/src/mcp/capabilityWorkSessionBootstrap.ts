import type { CapabilityWorkSessionRuntimePort } from '~/agents/emailCapabilityExecution';

export type CapabilityWorkSessionRuntimeLimits = {
  maxRuns: number;
  maxOperations: number;
  maxAttempts: number;
  cleanupReserve: number;
};

type ExecutionConfig = {
  enabled?: boolean;
  maxRunBindingsPerWork?: number;
  maxOperationsPerWork?: number;
  maxAttemptsPerWork?: number;
  cleanupReserve?: number;
};

type Bootstrap = { initialize(): Promise<void> };

function positiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

/** Creates the replica-set WorkSession runtime only when the operator enables Hub execution. */
export function createCapabilityWorkSessionBootstrap(input: {
  app: { locals: Record<string, unknown> };
  appConfig?: { config?: { capabilityHub?: { execution?: ExecutionConfig } } };
  createRuntime(limits: CapabilityWorkSessionRuntimeLimits): CapabilityWorkSessionRuntimePort & {
    initializeIndexes(): Promise<void>;
  };
  createEmailReadEvidence: Parameters<
    typeof import('~/leaf/email/workSessionReadServices').createPrivateEmailWorkSessionReadServices
  >[0]['createEvidence'];
}): Bootstrap {
  const execution = input.appConfig?.config?.capabilityHub?.execution;
  if (execution?.enabled !== true) return { initialize: async () => undefined };

  const limits = {
    maxRuns: execution.maxRunBindingsPerWork,
    maxOperations: execution.maxOperationsPerWork,
    maxAttempts: execution.maxAttemptsPerWork,
    cleanupReserve: execution.cleanupReserve,
  };
  if (
    !positiveInteger(limits.maxRuns) ||
    !positiveInteger(limits.maxOperations) ||
    !positiveInteger(limits.maxAttempts) ||
    !positiveInteger(limits.cleanupReserve)
  )
    throw new Error('CAPABILITY_WORK_CONFIG_INVALID');

  const runtime = input.createRuntime({
    maxRuns: limits.maxRuns,
    maxOperations: limits.maxOperations,
    maxAttempts: limits.maxAttempts,
    cleanupReserve: limits.cleanupReserve,
  });
  if (
    !runtime ||
    typeof runtime.initializeIndexes !== 'function' ||
    typeof runtime.createRequestStore !== 'function' ||
    !runtime.registry
  )
    throw new Error('CAPABILITY_WORK_RUNTIME_UNAVAILABLE');

  input.app.locals.capabilityHubWorkSessionRuntime = runtime;
  input.app.locals.createCapabilityHubEmailReadEvidence = input.createEmailReadEvidence;
  return { initialize: () => runtime.initializeIndexes() };
}
