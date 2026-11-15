import type { TMCPAppsPolicy } from 'librechat-data-provider';
import type { IUser } from '@librechat/data-schemas';
import type {
  BrowserTransportSchedulerDependencies,
  BrowserTransportSchedulerOptions,
} from './browserTransportScheduler';
import type { BrowserRunTerminalCoordinatorDependencies } from './browserRunTerminalCoordinator';
import type { CapabilityBinding, CapabilityRunEndReason } from './capabilityHub';
import type { CapabilityHubMCPRuntime } from './capabilityHubRuntime';
import type { ParsedServerConfig } from './types';
import type { MCPManager } from './MCPManager';
import { BrowserRunTerminalCoordinator } from './browserRunTerminalCoordinator';
import { BrowserRunTransportScheduler } from './browserTransportScheduler';
import { resolveMCPClientCapabilityProfile } from './capabilities';
import { quiesceMCPRequestContext } from './request';

type Connection = ReturnType<CapabilityHubMCPRuntime['createBrowserConnection']>;
type Lifecycle = Pick<
  BrowserTransportSchedulerDependencies<Connection>,
  'coordinateRunEnd' | 'onFailure' | 'closeForSuspend'
>;

/** Creates the run-owned scheduler; the caller owns startup and job-terminal coordination. */
export function createCapabilityHubBrowserScheduler(input: {
  runtime: CapabilityHubMCPRuntime;
  manager: Pick<MCPManager, 'initializeBrowserTransport'>;
  serverName: string;
  serverConfig: ParsedServerConfig;
  binding: CapabilityBinding;
  user: IUser;
  mcpApps?: TMCPAppsPolicy;
  options: BrowserTransportSchedulerOptions;
  lifecycle: Lifecycle;
}): BrowserRunTransportScheduler<Connection> {
  const { runtime, serverName, serverConfig, binding } = input;
  const scope = runtime.browserRunScope;
  if (
    scope.actor.kind !== 'user' ||
    scope.actor.id !== input.user.id ||
    !input.lifecycle.coordinateRunEnd
  ) {
    throw new Error('CAPABILITY_CONTEXT_REQUIRED');
  }
  const sourceRevision = runtime.getBrowserSourceRevision(serverName, serverConfig);
  return new BrowserRunTransportScheduler(
    { ...scope, sourceRef: binding.sourceRef, sourceRevision },
    {
      issueTransport: () =>
        runtime.issueBrowserTransport({
          serverName,
          config: serverConfig,
          binding,
          runId: scope.runId,
          fresh: true,
        }),
      initialize: async (_scope, issued, control) => {
        const connection = runtime.createBrowserConnection(issued);
        try {
          await input.manager.initializeBrowserTransport({
            serverName,
            serverConfig,
            sourceRevision,
            binding,
            user: input.user,
            browserTransport: connection,
            signal: control.signal,
            mcpApps: input.mcpApps,
          });
          return connection;
        } catch (error) {
          await quiesceMCPRequestContext(connection.connections);
          throw error;
        }
      },
      dispose: async (_scope, session) => quiesceMCPRequestContext(session.connection.connections),
      endRun: async () => {
        throw new Error('CAPABILITY_CLEANUP_FAILED');
      },
      ...input.lifecycle,
    },
    input.options,
  );
}

/** Install one terminal owner before any scheduled transport is started. */
export function createCoordinatedBrowserScheduler(
  input: Omit<Parameters<typeof createCapabilityHubBrowserScheduler>[0], 'lifecycle'> & {
    failJob: BrowserRunTerminalCoordinatorDependencies['failJob'];
    cleanupSignal: (reason: CapabilityRunEndReason) => AbortSignal;
    reportFailure: () => void;
    closeForSuspend: Lifecycle['closeForSuspend'];
  },
): BrowserRunTransportScheduler<Connection> {
  const scheduler = createCapabilityHubBrowserScheduler({
    ...input,
    lifecycle: {
      closeForSuspend: input.closeForSuspend,
      onFailure: (_scope, error) => {
        void coordinator.notifyJobFailure(error).catch(input.reportFailure);
      },
      coordinateRunEnd: async (_scope, reason) => {
        await coordinator.finish(reason, input.cleanupSignal(reason));
      },
    },
  });
  const coordinator = new BrowserRunTerminalCoordinator({
    scheduler,
    runtime: input.runtime,
    failJob: input.failJob,
  });
  input.runtime.registerBrowserTerminal(async (reason, signal) => {
    await coordinator.finish(reason, signal);
  });
  return scheduler;
}

type CoordinatedSchedulerInput = Parameters<typeof createCoordinatedBrowserScheduler>[0];
type SchedulerEntry = {
  sourceRef: string;
  serverName: string;
  sourceRevision: string;
  capabilityProfile: ReturnType<typeof resolveMCPClientCapabilityProfile>;
  appsPolicy: string;
  scheduler: Promise<BrowserRunTransportScheduler<Connection>>;
};
const runSchedulers = new WeakMap<CapabilityHubMCPRuntime, SchedulerEntry>();

/** A run owns one Browser source and one single-flight scheduler. */
export function getOrCreateCoordinatedBrowserScheduler(
  input: CoordinatedSchedulerInput,
): Promise<BrowserRunTransportScheduler<Connection>> {
  input.runtime.assertBrowserBinding(input.serverName, input.serverConfig, input.binding);
  const revision = input.runtime.getBrowserSourceRevision(input.serverName, input.serverConfig);
  const capabilityProfile = resolveMCPClientCapabilityProfile(input.mcpApps);
  const appsPolicy = JSON.stringify(input.mcpApps ?? null);
  const existing = runSchedulers.get(input.runtime);
  if (existing) {
    if (
      existing.sourceRef !== input.binding.sourceRef ||
      existing.serverName !== input.serverName ||
      existing.sourceRevision !== revision ||
      existing.capabilityProfile !== capabilityProfile ||
      existing.appsPolicy !== appsPolicy ||
      input.runtime.browserRunScope.actor.id !== input.user.id
    ) {
      return Promise.reject(new Error('CAPABILITY_CONTEXT_REQUIRED'));
    }
    return existing.scheduler;
  }
  const scheduler = createCoordinatedBrowserScheduler(input);
  const started = Promise.resolve().then(async () => {
    await scheduler.start();
    return scheduler;
  });
  runSchedulers.set(input.runtime, {
    sourceRef: input.binding.sourceRef,
    serverName: input.serverName,
    sourceRevision: revision,
    capabilityProfile,
    appsPolicy,
    scheduler: started,
  });
  return started;
}

/** Bind a managed Browser tool to the server-owned job and configured scheduler policy. */
export function createBrowserSchedulerProvider(input: {
  runtime: CapabilityHubMCPRuntime;
  manager: Pick<MCPManager, 'initializeBrowserTransport'>;
  serverName: string;
  serverConfig: ParsedServerConfig;
  binding: CapabilityBinding;
  user?: IUser | null;
  mcpApps?: TMCPAppsPolicy;
  options?: BrowserTransportSchedulerOptions;
  streamId?: string | null;
  jobCreatedAt?: number;
  cleanupSignal?: (reason: CapabilityRunEndReason) => AbortSignal;
  failJob: (streamId: string, createdAt: number) => Promise<boolean>;
  reportFailure: () => void;
}): () => Promise<BrowserRunTransportScheduler<Connection>> {
  return async () => {
    const { user, options, streamId, jobCreatedAt, cleanupSignal } = input;
    if (
      !user ||
      !options ||
      !streamId ||
      typeof jobCreatedAt !== 'number' ||
      !Number.isSafeInteger(jobCreatedAt) ||
      !cleanupSignal
    ) {
      throw new Error('CAPABILITY_CONTEXT_REQUIRED');
    }
    return getOrCreateCoordinatedBrowserScheduler({
      ...input,
      user,
      options,
      cleanupSignal,
      failJob: async () => {
        if (!(await input.failJob(streamId, jobCreatedAt))) {
          throw new Error('CAPABILITY_RUN_REVOKED');
        }
      },
      closeForSuspend: async () => {
        throw new Error('CAPABILITY_CLEANUP_FAILED');
      },
    });
  };
}
