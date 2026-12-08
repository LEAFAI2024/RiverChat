import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type {
  BrowserRunCleanupRecovery,
  CapabilityHubMCPComposition,
} from './capabilityHubRuntime';
import type { CapabilityHubMCPRuntime } from './capabilityHubRuntime';
import type { VerifiedBrowserProjectScope } from './capabilityHub';
import { browserCleanupDiagnosticCodes } from './browserCleanupDiagnostics';
import { createCapabilityHubMCPRuntime } from './capabilityHubRuntime';
import { createBrowserLifecycleStop } from './browserLifecycleStop';
import { logBrowserLifecycle } from './browserLifecycleTelemetry';
import { registerBrowserViewerRuntime } from './viewerRegistry';
import { createBrowserViewerClient } from './viewerClient';

type BrowserUiRun = {
  runtime: CapabilityHubMCPRuntime;
  tenantId: string;
  actorId: string;
  conversationId?: string;
  projectId?: string;
  authorizeBrowserProject?: (operation: string) => Promise<boolean>;
  bound: boolean;
  agentManaged: boolean;
  closeStatus?: 'ending' | 'error';
  openedAt: string;
  sessionLifetime: 'until_closed';
  policyRevision: string;
  controller: AbortController;
  createCleanupSignal: CapabilityHubMCPComposition['createCleanupSignal'];
  unregisterViewer: () => void;
  mutation?: Promise<void>;
  viewerRetirementPending?: Promise<void>;
  revokeViewerAccess: (revision: number) => Promise<void>;
};

type BrowserUiRunReceipt = {
  runId: string;
  openedAt: string;
  sessionLifetime: 'until_closed';
  policyRevision: string;
  initialNavigationFailed?: boolean;
};
type BrowserUiRunScope = Pick<
  BrowserUiRun,
  'tenantId' | 'actorId' | 'conversationId' | 'projectId'
>;

const runs = new Map<string, BrowserUiRun>();

/** Mutation delivery considers only server-owned active Browser scopes. */
export function browserUiAccessTargets(
  actorIds: readonly string[],
): { tenantId: string; actorIds: string[] }[] {
  const requested = new Set(actorIds);
  const groups = new Map<string, Set<string>>();
  for (const run of runs.values()) {
    if (!requested.has(run.actorId)) continue;
    const actors = groups.get(run.tenantId) ?? new Set<string>();
    actors.add(run.actorId);
    groups.set(run.tenantId, actors);
  }
  return [...groups].map(([tenantId, actors]) => ({ tenantId, actorIds: [...actors] }));
}

/** Capture before asynchronous request authorization, so a concurrent revoke wins. */
export function captureBrowserUiViewerAuthorization(input: {
  runId: string;
  actorId: string;
}): number | undefined {
  const run = runs.get(input.runId);
  return run?.actorId === input.actorId ? run.runtime.getViewerAccessState().revision : undefined;
}

/** Called only after an authoritative RiverChat auth mutation has committed. */
export async function revokeBrowserUiAccess(input: {
  actorIds: readonly string[];
  tenantId?: string;
}): Promise<{ matched: number; revoked: number; failed: number }> {
  const actors = new Set(input.actorIds);
  const selected = [...runs.values()].filter(
    (run) =>
      actors.has(run.actorId) && (input.tenantId === undefined || input.tenantId === run.tenantId),
  );
  // All local fences are set synchronously, before any remote request can settle.
  const fenced = selected.map((run) => ({
    run,
    revision: run.runtime.revokeViewerAuthorization(),
  }));
  const results = await Promise.allSettled(
    fenced.map(async ({ run, revision }) => {
      if (!run.runtime.getActiveViewerSession()) return;
      await run.revokeViewerAccess(revision);
    }),
  );
  for (const [index, result] of results.entries()) {
    const { run } = fenced[index];
    logBrowserLifecycle({
      correlationId: run.runtime.diagnosticId,
      requestRef: run.runtime.requestId,
      stage:
        result.status === 'fulfilled' ? 'viewer_access_revoked' : 'viewer_access_revoke_failed',
      cause: 'scope_revoked',
      code: result.status === 'fulfilled' ? 'BROWSER_ACCESS_REVOKED' : 'BROWSER_VIEWER_UNAVAILABLE',
    });
  }
  const revoked = results.filter((result) => result.status === 'fulfilled').length;
  return { matched: selected.length, revoked, failed: selected.length - revoked };
}
const bindings = new Map<string, Promise<BrowserUiRunReceipt>>();
const allocationListeners = new Map<string, Set<(runId: string) => void>>();
const reservedConversationScopes = new Set<string>();
const pendingConversationBindings = new Map<
  string,
  { conversationId: string; result: Promise<boolean> }
>();
const closedReceipts = new Map<string, BrowserUiRunScope & { expiresAt: number }>();
const failedCleanups = new Map<
  string,
  BrowserUiRunScope & {
    runtime: CapabilityHubMCPRuntime;
    reason: 'completed' | 'failed';
    createCleanupSignal: CapabilityHubMCPComposition['createCleanupSignal'];
    recovery?: Promise<void>;
  }
>();
const pendingCleanups = new Map<string, BrowserUiRunScope & { result: Promise<void> }>();
const startingScopes = new Map<string, BrowserUiRunScope>();
const CLOSED_RECEIPT_MS = 60 * 60_000;
function pruneClosedReceipts() {
  for (const [id, receipt] of closedReceipts) {
    if (receipt.expiresAt <= Date.now()) closedReceipts.delete(id);
  }
}
function rememberVerifiedClose(run: BrowserUiRun): boolean {
  if (!run.runtime.hasClosedBrowserSession()) return false;
  pruneClosedReceipts();
  if (closedReceipts.size >= 10_000) closedReceipts.delete(closedReceipts.keys().next().value!);
  closedReceipts.set(run.runtime.runId, {
    tenantId: run.tenantId,
    actorId: run.actorId,
    conversationId: run.conversationId,
    projectId: run.projectId,
    expiresAt: Date.now() + CLOSED_RECEIPT_MS,
  });
  return true;
}
const scopeKey = ({ tenantId, actorId, conversationId }: BrowserUiRunScope) =>
  JSON.stringify([tenantId, actorId, conversationId ?? null]);
const matchesConversationScope = (scope: BrowserUiRunScope, input: BrowserUiRunScope) =>
  scope.tenantId === input.tenantId &&
  scope.actorId === input.actorId &&
  scope.conversationId === input.conversationId &&
  (input.projectId === undefined || scope.projectId === input.projectId);

function trackBrowserUiRunStart(input: BeginInput): () => void {
  const scope: BrowserUiRunScope = {
    tenantId: input.tenantId,
    actorId: input.actorId,
    conversationId: input.conversationId,
    projectId: input.projectId,
  };
  const key = scopeKey(scope);
  startingScopes.set(key, scope);
  return () => {
    if (startingScopes.get(key) === scope) startingScopes.delete(key);
  };
}

/** Resolve only the authenticated conversation's bound opening; never select another run. */
export function findBoundBrowserUiRun(input: {
  tenantId: string;
  actorId: string;
  conversationId?: string;
  projectId?: string;
}): string | undefined {
  const matches = [...runs.values()].filter(
    (run) =>
      run.bound &&
      scopeKey(run) === scopeKey(input) &&
      (input.projectId === undefined || run.projectId === input.projectId) &&
      !run.controller.signal.aborted,
  );
  return matches.length === 1 ? matches[0].runtime.runId : undefined;
}

function withRunMutation<T>(
  run: BrowserUiRun,
  signal: AbortSignal,
  action: () => Promise<T>,
): Promise<T> {
  const previous = run.mutation;
  const result = (async () => {
    await previous;
    signal.throwIfAborted();
    if (runs.get(run.runtime.runId) !== run || run.controller.signal.aborted) {
      throw new Error('BROWSER_RUN_UNAVAILABLE');
    }
    return action();
  })();
  const settled = result.then(
    () => undefined,
    () => undefined,
  );
  run.mutation = settled;
  void settled.then(() => {
    if (run.mutation === settled) run.mutation = undefined;
  });
  return result;
}

function retireRun(
  run: BrowserUiRun,
  reason: 'completed' | 'failed',
  createCleanupSignal: CapabilityHubMCPComposition['createCleanupSignal'],
  diagnosticCause:
    | 'owner_close_requested'
    | 'engine_session_closed_observed'
    | 'initialization_failed',
): void {
  if (runs.get(run.runtime.runId) !== run) return;
  runs.delete(run.runtime.runId);
  if (run.bound) bindings.delete(scopeKey(run));
  run.controller.abort();
  run.unregisterViewer();
  const cleanup = createCleanupSignal(reason);
  const cleanupStartedAt = performance.now();
  logBrowserLifecycle({
    correlationId: run.runtime.diagnosticId,
    requestRef: run.runtime.requestId,
    stage: 'cleanup_started',
    cause: diagnosticCause,
    ownerBound: run.bound,
  });
  const result = (async () => {
    let cancellationFailure: unknown;
    try {
      await run.runtime.cancelUnconfirmedBrowserOpen(reason, cleanup);
    } catch (error) {
      cancellationFailure = error;
    }
    try {
      await run.runtime.endRun(reason, cleanup);
    } catch (error) {
      throw cancellationFailure
        ? new AggregateError([cancellationFailure, error], 'BROWSER_CLEANUP_FAILED')
        : error;
    }
    const verifiedClose = rememberVerifiedClose(run);
    logBrowserLifecycle({
      correlationId: run.runtime.diagnosticId,
      requestRef: run.runtime.requestId,
      stage: verifiedClose ? 'cleanup_verified' : 'cleanup_unverified',
      cause: diagnosticCause,
      ...(!verifiedClose && { code: 'BROWSER_CLEANUP_NOT_VERIFIED' as const }),
      durationMs: performance.now() - cleanupStartedAt,
      ownerBound: run.bound,
    });
    if (!verifiedClose) throw new Error('BROWSER_CLEANUP_UNVERIFIED');
  })();
  pendingCleanups.set(run.runtime.runId, {
    tenantId: run.tenantId,
    actorId: run.actorId,
    conversationId: run.conversationId,
    projectId: run.projectId,
    result,
  });
  void result
    .catch((error: unknown) => {
      pruneClosedReceipts();
      failedCleanups.set(run.runtime.runId, {
        tenantId: run.tenantId,
        actorId: run.actorId,
        conversationId: run.conversationId,
        projectId: run.projectId,
        runtime: run.runtime,
        reason,
        createCleanupSignal,
      });
      logBrowserLifecycle({
        correlationId: run.runtime.diagnosticId,
        requestRef: run.runtime.requestId,
        stage: 'cleanup_failed',
        cause: diagnosticCause,
        code: 'BROWSER_CLEANUP_FAILED',
        durationMs: performance.now() - cleanupStartedAt,
        ownerBound: run.bound,
      });
      console.error(
        `[MCP Capability Hub] Browser run cleanup failed: ${browserCleanupDiagnosticCodes(error).join(',')}`,
      );
    })
    .finally(() => {
      if (pendingCleanups.get(run.runtime.runId)?.result === result)
        pendingCleanups.delete(run.runtime.runId);
    });
}

/** Await only the exact owner's in-flight cleanup; no success is inferred from absence. */
export function waitForBrowserUiCleanup(input: {
  runId: string;
  tenantId: string;
  actorId: string;
}): Promise<void> | undefined {
  const pending = pendingCleanups.get(input.runId);
  if (pending?.tenantId === input.tenantId && pending.actorId === input.actorId)
    return pending.result;
  pruneClosedReceipts();
  const failed = failedCleanups.get(input.runId);
  if (failed?.tenantId === input.tenantId && failed.actorId === input.actorId) {
    const startedAt = performance.now();
    logBrowserLifecycle({
      correlationId: failed.runtime.diagnosticId,
      requestRef: failed.runtime.requestId,
      stage: 'cleanup_started',
      cause: 'owner_close_requested',
    });
    const result = failed.runtime
      .retryBrowserTerminalCleanup(failed.createCleanupSignal(failed.reason))
      .then(() => {
        if (!failed.runtime.hasClosedBrowserSession())
          throw new Error('BROWSER_CLEANUP_UNVERIFIED');
        failedCleanups.delete(input.runId);
        pruneClosedReceipts();
        if (closedReceipts.size >= 10_000)
          closedReceipts.delete(closedReceipts.keys().next().value!);
        closedReceipts.set(input.runId, {
          tenantId: input.tenantId,
          actorId: input.actorId,
          conversationId: failed.conversationId,
          projectId: failed.projectId,
          expiresAt: Date.now() + CLOSED_RECEIPT_MS,
        });
        logBrowserLifecycle({
          correlationId: failed.runtime.diagnosticId,
          requestRef: failed.runtime.requestId,
          stage: 'cleanup_verified',
          cause: 'owner_close_requested',
          durationMs: performance.now() - startedAt,
        });
      })
      .catch((error: unknown) => {
        logBrowserLifecycle({
          correlationId: failed.runtime.diagnosticId,
          requestRef: failed.runtime.requestId,
          stage: 'cleanup_failed',
          cause: 'owner_close_requested',
          code: 'BROWSER_CLEANUP_FAILED',
          durationMs: performance.now() - startedAt,
        });
        console.error(
          `[MCP Capability Hub] Browser run cleanup failed: ${browserCleanupDiagnosticCodes(error).join(',')}`,
        );
        throw error;
      });
    pendingCleanups.set(input.runId, {
      tenantId: input.tenantId,
      actorId: input.actorId,
      conversationId: failed.conversationId,
      projectId: failed.projectId,
      result,
    });
    void result
      .finally(() => {
        if (pendingCleanups.get(input.runId)?.result === result)
          pendingCleanups.delete(input.runId);
      })
      .catch(() => {});
    return result;
  }
  return undefined;
}

/** Recover a failed local terminal attempt from an exact persisted Engine cleanup receipt. */
export function recoverFailedBrowserUiCleanup(input: {
  runId: string;
  tenantId: string;
  actorId: string;
  signal: AbortSignal;
  recover: BrowserRunCleanupRecovery;
}): Promise<void> | undefined {
  const failed = failedCleanups.get(input.runId);
  if (!failed || failed.tenantId !== input.tenantId || failed.actorId !== input.actorId) {
    return undefined;
  }
  if (failed.recovery) return failed.recovery;

  const startedAt = performance.now();
  const result = (async () => {
    const receipt = await input.recover({
      runId: input.runId,
      tenantId: input.tenantId,
      actorId: input.actorId,
      requestId: randomUUID(),
      signal: input.signal,
    });
    const cleanupSignal = failed.createCleanupSignal(failed.reason);
    await failed.runtime.adoptRecoveredBrowserClose({ receipt, signal: cleanupSignal });
    await failed.runtime.retryBrowserTerminalCleanup(failed.createCleanupSignal(failed.reason));
    if (!failed.runtime.hasClosedBrowserSession()) throw new Error('BROWSER_CLEANUP_UNVERIFIED');
    if (failedCleanups.get(input.runId) === failed) failedCleanups.delete(input.runId);
    pruneClosedReceipts();
    if (closedReceipts.size >= 10_000) closedReceipts.delete(closedReceipts.keys().next().value!);
    closedReceipts.set(input.runId, {
      tenantId: input.tenantId,
      actorId: input.actorId,
      conversationId: failed.conversationId,
      projectId: failed.projectId,
      expiresAt: Date.now() + CLOSED_RECEIPT_MS,
    });
    logBrowserLifecycle({
      correlationId: failed.runtime.diagnosticId,
      requestRef: failed.runtime.requestId,
      stage: 'cleanup_verified',
      cause: 'owner_close_requested',
      durationMs: performance.now() - startedAt,
    });
  })().catch((error: unknown) => {
    logBrowserLifecycle({
      correlationId: failed.runtime.diagnosticId,
      requestRef: failed.runtime.requestId,
      stage: 'cleanup_failed',
      cause: 'owner_close_requested',
      code: 'BROWSER_CLEANUP_FAILED',
      durationMs: performance.now() - startedAt,
    });
    console.error(
      `[MCP Capability Hub] Browser run cleanup failed: ${browserCleanupDiagnosticCodes(error).join(',')}`,
    );
    throw error;
  });
  failed.recovery = result;
  pendingCleanups.set(input.runId, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    conversationId: failed.conversationId,
    projectId: failed.projectId,
    result,
  });
  void result.then(
    () => {
      if (pendingCleanups.get(input.runId)?.result === result) pendingCleanups.delete(input.runId);
      if (failed.recovery === result) failed.recovery = undefined;
    },
    () => {
      if (pendingCleanups.get(input.runId)?.result === result) pendingCleanups.delete(input.runId);
      if (failed.recovery === result) failed.recovery = undefined;
    },
  );
  return result;
}

type BeginInput = {
  composition: CapabilityHubMCPComposition;
  requestId: string;
  tenantId: string;
  actorId: string;
  conversationId?: string;
  projectId?: string;
  authorizeBrowserProject?: (operation: string) => Promise<boolean>;
  projectAuthorization?: VerifiedBrowserProjectScope;
  allowedDomains?: string[] | null;
  allowedAddresses?: string[] | null;
  signal: AbortSignal;
  bindToConversation?: boolean;
  onRunAllocated?: (runId: string) => void;
  initialize?: (
    runId: string,
    signal: AbortSignal,
  ) => Promise<{ initialNavigationFailed?: boolean }>;
};

/** Browser creation belongs to the authenticated scope, including while the first Viewer is gone. */
export function beginBrowserUiRun(input: BeginInput): Promise<BrowserUiRunReceipt> {
  input.signal.throwIfAborted();
  const key = scopeKey(input);
  if (reservedConversationScopes.has(key)) throw new Error('BROWSER_RUN_UNAVAILABLE');
  const cleanupMatchesScope = (entry: BrowserUiRunScope) => scopeKey(entry) === key;
  if ([...pendingCleanups.values(), ...failedCleanups.values()].some(cleanupMatchesScope)) {
    throw new Error('BROWSER_RUN_ENDING');
  }
  if (!input.initialize && !input.bindToConversation) {
    if ([...runs.values()].some((run) => scopeKey(run) === key && run.closeStatus === 'ending'))
      throw new Error('BROWSER_RUN_ENDING');
    return createBrowserUiRun(input);
  }
  const currentRuns = [...runs.values()].filter((run) => scopeKey(run) === key);
  if (currentRuns.some((run) => run.projectId !== input.projectId))
    throw new Error('BROWSER_RUN_ENDING');
  if (currentRuns.some((run) => run.closeStatus === 'ending'))
    throw new Error('BROWSER_RUN_ENDING');
  let retiredRun = false;
  for (const run of currentRuns) {
    if (run.runtime.hasClosedBrowserSession()) {
      retireRun(run, 'completed', run.createCleanupSignal, 'engine_session_closed_observed');
      retiredRun = true;
    }
  }
  if (retiredRun) throw new Error('BROWSER_RUN_ENDING');
  const current = [...runs.values()].find((run) => scopeKey(run) === key);
  if (current) input.onRunAllocated?.(current.runtime.runId);
  if (input.onRunAllocated && !current) {
    const listeners = allocationListeners.get(key) ?? new Set();
    listeners.add(input.onRunAllocated);
    allocationListeners.set(key, listeners);
  }
  const existing = bindings.get(key);
  let operation = existing;
  if (!operation) {
    if (!current) operation = createBrowserUiRun(input);
    else if (current.agentManaged) operation = Promise.resolve(toReceipt(current));
    else
      operation = initializeBrowserUiRun(
        current,
        input.initialize,
        Boolean(current.runtime.getActiveViewerSession()),
      );
  }
  if (!existing) bindings.set(key, operation);
  const releaseBinding = () => {
    if (bindings.get(key) === operation) bindings.delete(key);
  };
  void operation.then(releaseBinding, releaseBinding);
  if (input.onRunAllocated) {
    const listener = input.onRunAllocated;
    const removeListener = () => {
      const listeners = allocationListeners.get(key);
      listeners?.delete(listener);
      if (listeners?.size === 0) allocationListeners.delete(key);
    };
    void operation.then(removeListener, removeListener);
  }
  return operation;
}

async function createBrowserUiRun(input: BeginInput): Promise<BrowserUiRunReceipt> {
  const { composition } = input;
  const projectAuthorizationMatches =
    input.projectAuthorization?.tenantId === input.tenantId &&
    input.projectAuthorization?.actorId === input.actorId &&
    input.projectAuthorization?.conversationId === input.conversationId &&
    input.projectAuthorization?.projectId === input.projectId;
  if (
    (input.projectId != null && !input.authorizeBrowserProject) ||
    (input.projectAuthorization && !projectAuthorizationMatches) ||
    (input.authorizeBrowserProject &&
      !projectAuthorizationMatches &&
      (!input.conversationId ||
        !input.projectId ||
        !(await input.authorizeBrowserProject('browser_open'))))
  ) {
    throw new Error('CAPABILITY_RUN_REVOKED');
  }
  const request = {
    requestId: input.requestId,
    tenantId: input.tenantId,
    actor: { kind: 'user' as const, id: input.actorId },
    ...(input.conversationId && { conversationId: input.conversationId }),
    ...(input.projectId && { groupId: input.projectId, projectId: input.projectId }),
  };
  const controller = new AbortController();
  const untrackStart = trackBrowserUiRunStart(input);
  try {
    const decision = await composition.port.beginRun(request, { signal: controller.signal });
    if (decision.decision !== 'allow') throw new Error(decision.code);
    if (
      decision.source !== 'browser_ui' ||
      decision.sessionLifetime !== 'until_closed' ||
      !decision.runId.trim() ||
      !decision.policyRevision.trim()
    ) {
      throw new Error('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
    if (runs.has(decision.runId)) throw new Error('CAPABILITY_CONTEXT_REQUIRED');
    const runtime = createCapabilityHubMCPRuntime({
      port: composition.port,
      resolveSourceRevision: composition.resolveSourceRevision,
      requestId: input.requestId,
      tenantId: input.tenantId,
      actorId: input.actorId,
      actorKind: 'user',
      runId: decision.runId,
      source: 'browser_ui',
      sessionLifetime: decision.sessionLifetime,
      conversationId: input.conversationId,
      projectId: input.projectId,
      authorizeBrowserProject: input.authorizeBrowserProject,
      signal: controller.signal,
    });
    if (!runtime) throw new Error('CAPABILITY_AUTHORITY_UNAVAILABLE');
    const run = {
      runtime,
      tenantId: input.tenantId,
      actorId: input.actorId,
      conversationId: input.conversationId,
      ...(input.projectId && { projectId: input.projectId }),
      ...(input.authorizeBrowserProject && {
        authorizeBrowserProject: input.authorizeBrowserProject,
      }),
      bound: Boolean(input.conversationId || input.bindToConversation),
      agentManaged: Boolean(input.bindToConversation && !input.initialize),
      revokeViewerAccess: async (revision: number) => {
        const signal = composition.createCleanupSignal('revoked');
        const issued = await runtime.issueViewerRevocationGrant(revision, signal);
        await createBrowserViewerClient(input).revokeAccess(
          { runtime, ...issued.session },
          issued.grant,
          signal,
        );
      },
      openedAt: new Date().toISOString(),
      sessionLifetime: decision.sessionLifetime,
      policyRevision: decision.policyRevision,
      controller,
      createCleanupSignal: composition.createCleanupSignal,
      unregisterViewer: () => undefined,
    } as BrowserUiRun;
    run.unregisterViewer = registerBrowserViewerRuntime(runtime, controller.signal);
    runs.set(runtime.runId, run);
    logBrowserLifecycle({
      correlationId: runtime.diagnosticId,
      requestRef: runtime.requestId,
      stage: 'run_created',
      ownerBound: run.bound,
    });
    untrackStart();
    if (run.bound) {
      const listeners = allocationListeners.get(scopeKey(run));
      allocationListeners.delete(scopeKey(run));
      for (const listener of listeners ?? []) listener(runtime.runId);
    } else {
      input.onRunAllocated?.(runtime.runId);
    }
    runtime.observeBrowserSessionOpened(() => {
      if (runs.get(runtime.runId) !== run || run.controller.signal.aborted) return;
      logBrowserLifecycle({
        correlationId: runtime.diagnosticId,
        requestRef: runtime.requestId,
        stage: 'session_opened',
        ownerBound: run.bound,
      });
      run.openedAt = new Date().toISOString();
      const session = runtime.getActiveViewerSession();
      if (!session) return;
      const config = runtime.getViewerSource(session);
      runtime.registerBrowserLifecycleCloser(
        session,
        createBrowserLifecycleStop({
          config,
          allowedDomains: input.allowedDomains,
          allowedAddresses: input.allowedAddresses,
          runId: runtime.runId,
          sessionId: session.sessionId,
          diagnosticId: runtime.diagnosticId,
        }),
      );
    });
    return initializeBrowserUiRun(run, input.initialize);
  } finally {
    untrackStart();
  }
}

async function initializeBrowserUiRun(
  run: BrowserUiRun,
  initialize: BeginInput['initialize'],
  preserveExistingSession = false,
) {
  const { runtime, controller, sessionLifetime, policyRevision } = run;
  try {
    const initialized = await initialize?.(runtime.runId, controller.signal);
    controller.signal.throwIfAborted();
    return {
      ...initialized,
      runId: runtime.runId,
      openedAt: run.openedAt,
      sessionLifetime,
      policyRevision,
    };
  } catch (error) {
    if (
      !preserveExistingSession &&
      (!(error instanceof Error) || error.message !== 'BROWSER_OPEN_RESULT_UNCONFIRMED')
    ) {
      retireRun(run, 'failed', run.createCleanupSignal, 'initialization_failed');
    }
    throw error;
  }
}

function toReceipt(run: BrowserUiRun): BrowserUiRunReceipt {
  return {
    runId: run.runtime.runId,
    openedAt: run.openedAt,
    sessionLifetime: run.sessionLifetime,
    policyRevision: run.policyRevision,
  };
}

/** Browser run IDs select server-owned state; the authenticated owner is always checked. */
export function resolveBrowserUiRun(input: {
  runId: string;
  tenantId: string;
  actorId: string;
  conversationId?: string;
  projectId?: string;
  allowClosing?: boolean;
}): CapabilityHubMCPRuntime | undefined {
  const run = runs.get(input.runId);
  if (!run) return undefined;
  if (run.tenantId !== input.tenantId || run.actorId !== input.actorId) return undefined;
  if (input.conversationId && run.conversationId !== input.conversationId) return undefined;
  if (input.projectId && run.projectId !== input.projectId) return undefined;
  if (run.closeStatus === 'ending') return input.allowClosing ? run.runtime : undefined;
  return run.runtime;
}

/** Scope is resolved only from a run already owned by the authenticated actor. */
export function getBrowserUiRunProjectScopeForActor(input: { runId: string; actorId: string }):
  | {
      tenantId: string;
      conversationId: string;
      projectId: string;
      authorizeBrowserProject: (operation: string) => Promise<boolean>;
    }
  | undefined {
  const run = runs.get(input.runId);
  if (
    !run ||
    run.actorId !== input.actorId ||
    !run.conversationId ||
    !run.projectId ||
    !run.authorizeBrowserProject
  ) {
    return undefined;
  }
  return {
    tenantId: run.tenantId,
    conversationId: run.conversationId,
    projectId: run.projectId,
    authorizeBrowserProject: run.authorizeBrowserProject,
  };
}

/** Find a run tenant for owner cleanup without trusting a caller-supplied tenant. */
export function getBrowserUiRunOwnerForActor(input: { runId: string; actorId: string }):
  | {
      tenantId: string;
      actorId: string;
      conversationId?: string;
      projectId?: string;
    }
  | undefined {
  pruneClosedReceipts();
  const run = runs.get(input.runId);
  if (run?.actorId === input.actorId)
    return {
      tenantId: run.tenantId,
      actorId: run.actorId,
      ...(run.conversationId != null && { conversationId: run.conversationId }),
      ...(run.projectId != null && { projectId: run.projectId }),
    };
  const pending = pendingCleanups.get(input.runId);
  if (pending?.actorId === input.actorId)
    return {
      tenantId: pending.tenantId,
      actorId: pending.actorId,
      ...(pending.conversationId != null && { conversationId: pending.conversationId }),
      ...(pending.projectId != null && { projectId: pending.projectId }),
    };
  const failed = failedCleanups.get(input.runId);
  if (failed?.actorId === input.actorId)
    return {
      tenantId: failed.tenantId,
      actorId: failed.actorId,
      ...(failed.conversationId != null && { conversationId: failed.conversationId }),
      ...(failed.projectId != null && { projectId: failed.projectId }),
    };
  const receipt = closedReceipts.get(input.runId);
  if (receipt?.actorId === input.actorId)
    return {
      tenantId: receipt.tenantId,
      actorId: receipt.actorId,
      ...(receipt.conversationId != null && { conversationId: receipt.conversationId }),
      ...(receipt.projectId != null && { projectId: receipt.projectId }),
    };
  return undefined;
}

/** Status derived from the server-owned run, not from a stale Browser panel atom. */
export function getBoundBrowserUiRunStatus(input: {
  tenantId: string;
  actorId: string;
  conversationId?: string;
  projectId?: string;
}): 'idle' | 'connecting' | 'session-open' | 'ending' | 'error' | 'ended' {
  if (input.conversationId) {
    return getBrowserUiConversationStatus({
      tenantId: input.tenantId,
      actorId: input.actorId,
      conversationId: input.conversationId,
      projectId: input.projectId,
    });
  }
  const runId = findBoundBrowserUiRun(input);
  if (!runId) return 'idle';
  const run = runs.get(runId);
  if (!run) return 'idle';
  if (run.closeStatus === 'ending' && !run.runtime.hasClosedBrowserSession()) return 'ending';
  if (run.runtime.hasClosedBrowserSession()) {
    logBrowserLifecycle({
      correlationId: run.runtime.diagnosticId,
      requestRef: run.runtime.requestId,
      stage: 'session_end_observed',
      cause: 'engine_session_closed_observed',
      ownerBound: run.bound,
    });
    return 'ended';
  }
  if (run.runtime.getViewerAccessState().revoked) return 'error';
  if (run.closeStatus) return run.closeStatus;
  return run.runtime.getActiveViewerSession() ? 'session-open' : 'connecting';
}

/** The authenticated conversation's lifecycle, including starts and verified cleanup. */
export function getBrowserUiConversationStatus(input: {
  tenantId: string;
  actorId: string;
  conversationId: string;
  projectId?: string;
}): 'idle' | 'connecting' | 'session-open' | 'ending' | 'error' | 'ended' {
  pruneClosedReceipts();
  for (const run of runs.values()) {
    if (
      !run.bound ||
      run.tenantId !== input.tenantId ||
      run.actorId !== input.actorId ||
      run.conversationId !== input.conversationId ||
      (input.projectId !== undefined && run.projectId !== input.projectId)
    )
      continue;
    if (run.closeStatus === 'ending' && !run.runtime.hasClosedBrowserSession()) return 'ending';
    if (run.runtime.hasClosedBrowserSession()) {
      logBrowserLifecycle({
        correlationId: run.runtime.diagnosticId,
        requestRef: run.runtime.requestId,
        stage: 'session_end_observed',
        cause: 'engine_session_closed_observed',
        ownerBound: run.bound,
      });
      return 'ended';
    }
    if (run.runtime.getViewerAccessState().revoked) return 'error';
    if (run.closeStatus) return run.closeStatus;
    return run.runtime.getActiveViewerSession() ? 'session-open' : 'connecting';
  }
  if ([...startingScopes.values()].some((scope) => matchesConversationScope(scope, input)))
    return 'connecting';
  if ([...failedCleanups.values()].some((scope) => matchesConversationScope(scope, input)))
    return 'error';
  if ([...closedReceipts.values()].some((scope) => matchesConversationScope(scope, input)))
    return 'ended';
  if ([...pendingCleanups.values()].some((scope) => matchesConversationScope(scope, input)))
    return 'ending';
  return 'idle';
}

/** Read the authenticated actor's status without repeating conversation or Project authorization. */
export function getBrowserUiConversationStatusForActor(input: {
  actorId: string;
  tenantId?: string;
  conversationId: string;
}): 'idle' | 'connecting' | 'session-open' | 'ending' | 'error' | 'ended' {
  const scopes = [
    ...runs.values(),
    ...startingScopes.values(),
    ...failedCleanups.values(),
    ...closedReceipts.values(),
    ...pendingCleanups.values(),
  ].filter(
    (scope) =>
      scope.actorId === input.actorId &&
      scope.conversationId === input.conversationId &&
      (input.tenantId === undefined || scope.tenantId === input.tenantId),
  );
  const tenants = new Set(scopes.map((scope) => scope.tenantId));
  if (tenants.size > 1) return 'idle';
  const tenantId = tenants.values().next().value ?? input.tenantId;
  if (!tenantId) return 'idle';
  return getBrowserUiConversationStatus({ ...input, tenantId });
}

/** Track an explicit owner close request until the server verifies completion. */
export function setBrowserUiRunCloseStatus(input: {
  runId: string;
  tenantId: string;
  actorId: string;
  status: 'ending' | 'error';
}): boolean {
  const run = runs.get(input.runId);
  if (!run || run.tenantId !== input.tenantId || run.actorId !== input.actorId) return false;
  run.closeStatus = input.status;
  return true;
}

/** Clear a prior close failure only after a later Browser operation succeeds. */
export function clearBrowserUiRunCloseError(input: {
  runId: string;
  tenantId: string;
  actorId: string;
}): boolean {
  const run = runs.get(input.runId);
  if (
    !run ||
    run.tenantId !== input.tenantId ||
    run.actorId !== input.actorId ||
    run.closeStatus !== 'error'
  )
    return false;
  run.closeStatus = undefined;
  return true;
}

/** Only call after freshly checking conversation ownership for the authenticated actor. */
export function bindBrowserUiRunConversation(input: {
  runId: string;
  tenantId: string;
  actorId: string;
  conversationId: string;
  projectId?: string;
  signal: AbortSignal;
}): Promise<boolean> {
  const run = runs.get(input.runId);
  if (
    !run ||
    run.tenantId !== input.tenantId ||
    run.actorId !== input.actorId ||
    (run.projectId != null && run.projectId !== input.projectId) ||
    (input.projectId != null && run.projectId !== input.projectId) ||
    run.controller.signal.aborted ||
    run.runtime.hasClosedBrowserSession() ||
    run.closeStatus === 'ending'
  )
    return Promise.resolve(false);
  if (run.conversationId) return Promise.resolve(run.conversationId === input.conversationId);
  const pending = pendingConversationBindings.get(input.runId);
  if (pending)
    return pending.conversationId === input.conversationId
      ? pending.result
      : Promise.resolve(false);
  const previous = scopeKey(run);
  const next = scopeKey({ ...run, conversationId: input.conversationId });
  if (
    (run.bound && !bindings.has(previous)) ||
    bindings.has(next) ||
    reservedConversationScopes.has(next)
  )
    return Promise.resolve(false);
  reservedConversationScopes.add(next);
  const result = withRunMutation(run, input.signal, async () => {
    const bindSignal = AbortSignal.any([
      input.signal,
      run.controller.signal,
      AbortSignal.timeout(15_000),
    ]);
    const operation = run.bound ? bindings.get(previous) : undefined;
    if ((run.bound && !operation) || bindings.has(next)) return false;
    if (
      !(await run.runtime.bindBrowserConversation(
        input.conversationId,
        run.policyRevision,
        bindSignal,
      ))
    )
      return false;
    if (
      runs.get(input.runId) !== run ||
      input.signal.aborted ||
      run.conversationId ||
      bindings.has(next)
    )
      return false;
    run.conversationId = input.conversationId;
    run.bound = true;
    if (operation) {
      bindings.set(next, operation);
      bindings.delete(previous);
    }
    return true;
  });
  pendingConversationBindings.set(input.runId, { conversationId: input.conversationId, result });
  void result
    .finally(() => {
      pendingConversationBindings.delete(input.runId);
      reservedConversationScopes.delete(next);
    })
    .catch(() => {});
  return result;
}

export function closeBrowserUiRun(input: {
  runId: string;
  tenantId: string;
  actorId: string;
}): boolean {
  const runtime = resolveBrowserUiRun({ ...input, allowClosing: true });
  if (!runtime) {
    pruneClosedReceipts();
    const receipt = closedReceipts.get(input.runId);
    return receipt?.tenantId === input.tenantId && receipt.actorId === input.actorId;
  }
  const run = runs.get(input.runId)!;
  retireRun(run, 'completed', run.createCleanupSignal, 'owner_close_requested');
  return true;
}

/** Viewer detects Engine termination before an explicit close may finish recording its receipt. */
export function retireBrowserUiRunFromViewer(input: {
  runId: string;
  tenantId: string;
  actorId: string;
}): Promise<void> {
  const run = runs.get(input.runId);
  if (!run || run.tenantId !== input.tenantId || run.actorId !== input.actorId)
    return Promise.resolve();
  const retire = () => {
    if (runs.get(input.runId) === run) {
      retireRun(run, 'completed', run.createCleanupSignal, 'engine_session_closed_observed');
    }
  };
  if (!run.runtime.hasPendingBrowserClose) {
    retire();
    return Promise.resolve();
  }
  if (run.viewerRetirementPending) return run.viewerRetirementPending;
  run.viewerRetirementPending = run.runtime.waitForBrowserCloses().then(retire);
  return run.viewerRetirementPending;
}
