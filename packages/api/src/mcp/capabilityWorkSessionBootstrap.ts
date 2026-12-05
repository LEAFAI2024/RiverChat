import { capabilityWorkExecutionConfigSchema } from 'librechat-data-provider';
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

  const parsed = capabilityWorkExecutionConfigSchema.safeParse(execution);
  if (!parsed.success) throw new Error('CAPABILITY_WORK_CONFIG_INVALID');

  const config = parsed.data;
  const runtime = input.createRuntime({
    maxRuns: config.maxRunBindingsPerWork,
    maxOperations: config.maxOperationsPerWork,
    maxAttempts: config.maxAttemptsPerWork,
    cleanupReserve: config.cleanupReserve,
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
