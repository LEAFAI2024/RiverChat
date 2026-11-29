import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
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
import { logBrowserLifecycle } from './browserLifecycleTelemetry';
import { quiesceMCPRequestContext } from './request';

type Connection = ReturnType<CapabilityHubMCPRuntime['createBrowserConnection']>;
export type BrowserTransportDispatchAccess = Pick<
  BrowserRunTransportScheduler<Connection>,
  'withCurrent' | 'withCurrentForCleanup'
>;
type Lifecycle = Pick<
  BrowserTransportSchedulerDependencies<Connection>,
  'coordinateRunEnd' | 'onFailure' | 'closeForSuspend'
>;

type BrowserSessionCloseEvidence = Pick<
  CapabilityHubMCPRuntime,
  'runId' | 'hasVerifiedBrowserSessionClose'
>;

function containsErrorCode(error: unknown, code: string, seen = new Set<unknown>()): boolean {
  if (error == null || seen.has(error)) return false;
  seen.add(error);
  if (typeof error !== 'object') return false;
  if ('code' in error && error.code === code) return true;
  if ('cause' in error && containsErrorCode(error.cause, code, seen)) return true;
  return (
    'errors' in error &&
    Array.isArray(error.errors) &&
    error.errors.some((nested: unknown) => containsErrorCode(nested, code, seen))
  );
}

/**
 * A missing MCP transport is benign only after this same run/source has a verified Browser
 * session close receipt. A transport 404 by itself never proves that the Browser was stopped.
 */
export function isVerifiedClosedBrowserTransportNotFound(input: {
  error: unknown;
  reason: 'retired' | 'late_candidate' | 'suspended' | 'ended' | 'failed';
  runId: string;
  tenantId: string;
  actorId: string;
  sourceRef: string;
  runtime: BrowserSessionCloseEvidence;
}): boolean {
  return (
    input.reason === 'ended' &&
    input.runId === input.runtime.runId &&
    input.runtime.hasVerifiedBrowserSessionClose({
      runId: input.runId,
      tenantId: input.tenantId,
      actorId: input.actorId,
      sourceRef: input.sourceRef,
    }) &&
    containsErrorCode(input.error, 'MCP_SESSION_TERMINATION_HTTP_404')
  );
}

/** Creates the run-owned scheduler; the caller owns startup and job-terminal coordination. */
export function createCapabilityHubBrowserScheduler(input: {
  runtime: CapabilityHubMCPRuntime;
  manager: Pick<MCPManager, 'initializeBrowserTransport'>;
  serverName: string;
  serverConfig: ParsedServerConfig;
  binding: CapabilityBinding;
  user: IUser;
  options: BrowserTransportSchedulerOptions;
  lifecycle: Lifecycle;
}): BrowserRunTransportScheduler<Connection> {
  const { runtime, serverName, serverConfig, binding } = input;
  const scope = runtime.browserRunScope;
  const transportDiagnostics = new Map<string, string>();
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
      issueTransport: async () => {
        const issued = await runtime.issueBrowserTransport({
          serverName,
          config: serverConfig,
          binding,
          runId: scope.runId,
          fresh: true,
        });
        const transportCorrelationId = randomUUID();
        transportDiagnostics.set(issued.jti, transportCorrelationId);
        logBrowserLifecycle({
          correlationId: runtime.diagnosticId,
          requestRef: runtime.requestId,
          transportCorrelationId,
          stage: 'transport_grant_issued',
        });
        return issued;
      },
      initialize: async (_scope, issued, control) => {
        const transportCorrelationId = transportDiagnostics.get(issued.jti) ?? randomUUID();
        const startedAt = performance.now();
        logBrowserLifecycle({
          correlationId: runtime.diagnosticId,
          requestRef: runtime.requestId,
          transportCorrelationId,
          stage: 'transport_initialize_started',
        });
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
          });
          logBrowserLifecycle({
            correlationId: runtime.diagnosticId,
            requestRef: runtime.requestId,
            transportCorrelationId,
            stage: 'transport_initialized',
            durationMs: performance.now() - startedAt,
          });
          return connection;
        } catch (error) {
          try {
            await quiesceMCPRequestContext(connection.connections);
          } finally {
            logBrowserLifecycle({
              correlationId: runtime.diagnosticId,
              requestRef: runtime.requestId,
              transportCorrelationId,
              stage: 'transport_initialize_failed',
              code: 'BROWSER_TRANSPORT_INITIALIZE_FAILED',
              durationMs: performance.now() - startedAt,
            });
          }
          throw error;
        }
      },
      dispose: async (disposeScope, session, reason) => {
        const transportCorrelationId = transportDiagnostics.get(session.jti) ?? randomUUID();
        const startedAt = performance.now();
        logBrowserLifecycle({
          correlationId: runtime.diagnosticId,
          requestRef: runtime.requestId,
          transportCorrelationId,
          stage: 'transport_dispose_started',
        });
        try {
          await quiesceMCPRequestContext(session.connection.connections);
        } catch (error) {
          if (
            !isVerifiedClosedBrowserTransportNotFound({
              error,
              reason,
              runId: disposeScope.runId,
              tenantId: disposeScope.tenantId,
              actorId: disposeScope.actor.id,
              sourceRef: disposeScope.sourceRef,
              runtime,
            })
          ) {
            logBrowserLifecycle({
              correlationId: runtime.diagnosticId,
              requestRef: runtime.requestId,
              transportCorrelationId,
              stage: 'transport_dispose_failed',
              code: 'BROWSER_TRANSPORT_DISPOSE_FAILED',
              durationMs: performance.now() - startedAt,
            });
            throw error;
          }
        } finally {
          transportDiagnostics.delete(session.jti);
        }
        logBrowserLifecycle({
          correlationId: runtime.diagnosticId,
          requestRef: runtime.requestId,
          transportCorrelationId,
          stage: 'transport_disposed',
          durationMs: performance.now() - startedAt,
        });
      },
      persistentConnection:
        runtime.browserRunSource === 'browser_ui' &&
        runtime.browserSessionLifetime === 'until_closed',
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
    reportFailure: (error: unknown) => void;
    closeForSuspend: Lifecycle['closeForSuspend'];
  },
): BrowserRunTransportScheduler<Connection> {
  const scheduler = createCapabilityHubBrowserScheduler({
    ...input,
    lifecycle: {
      closeForSuspend: input.closeForSuspend,
      onFailure: (_scope, error) => {
        input.reportFailure(error);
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
  input.runtime.registerBrowserTerminal(
    async (reason, signal) => {
      await coordinator.finish(reason, signal);
    },
    async (reason, signal) => coordinator.finishRecoveredCleanup(reason, signal),
  );
  return scheduler;
}

type CoordinatedSchedulerInput = Parameters<typeof createCoordinatedBrowserScheduler>[0];
type SchedulerEntry = {
  sourceRef: string;
  serverName: string;
  sourceRevision: string;
  scheduler: Promise<BrowserRunTransportScheduler<Connection>>;
};
const runSchedulers = new WeakMap<CapabilityHubMCPRuntime, SchedulerEntry>();

/** A run owns one Browser source and one single-flight scheduler. */
export function getOrCreateCoordinatedBrowserScheduler(
  input: CoordinatedSchedulerInput,
): Promise<BrowserTransportDispatchAccess> {
  input.runtime.assertBrowserBinding(input.serverName, input.serverConfig, input.binding);
  const revision = input.runtime.getBrowserSourceRevision(input.serverName, input.serverConfig);
  const existing = runSchedulers.get(input.runtime);
  if (existing) {
    if (
      existing.sourceRef !== input.binding.sourceRef ||
      existing.serverName !== input.serverName ||
      existing.sourceRevision !== revision ||
      input.runtime.browserRunScope.actor.id !== input.user.id
    ) {
      return Promise.reject(new Error('BROWSER_TRANSPORT_SCOPE_MISMATCH'));
    }
    return existing.scheduler.then(createBrowserTransportDispatchAccess);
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
    scheduler: started,
  });
  return started.then(createBrowserTransportDispatchAccess);
}

function createBrowserTransportDispatchAccess(
  scheduler: BrowserRunTransportScheduler<Connection>,
): BrowserTransportDispatchAccess {
  return Object.freeze({
    withCurrent: scheduler.withCurrent.bind(scheduler),
    withCurrentForCleanup: scheduler.withCurrentForCleanup.bind(scheduler),
  });
}

/** Bind a managed Browser tool to the server-owned job and configured scheduler policy. */
export function createBrowserSchedulerProvider(input: {
  runtime: CapabilityHubMCPRuntime;
  manager: Pick<MCPManager, 'initializeBrowserTransport'>;
  serverName: string;
  serverConfig: ParsedServerConfig;
  binding: CapabilityBinding;
  user?: IUser | null;
  options?: BrowserTransportSchedulerOptions;
  streamId?: string | null;
  jobCreatedAt?: number;
  cleanupSignal?: (reason: CapabilityRunEndReason) => AbortSignal;
  failJob: (streamId: string, createdAt: number) => Promise<boolean>;
  reportFailure: (error: unknown) => void;
}): () => Promise<BrowserTransportDispatchAccess> {
  return async () => {
    const { user, options, streamId, jobCreatedAt, cleanupSignal } = input;
    if (input.runtime.browserRunSource === 'browser_ui') {
      if (!user || !options || !cleanupSignal) {
        throw new Error('BROWSER_SHARED_TRANSPORT_CONFIGURATION_REQUIRED');
      }
      return getOrCreateCoordinatedBrowserScheduler({
        ...input,
        user,
        options,
        cleanupSignal,
        failJob: async () => undefined,
        closeForSuspend: async () => {
          throw new Error('CAPABILITY_CLEANUP_FAILED');
        },
      });
    }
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
