import type { CapabilityHubMCPComposition } from './capabilityHubRuntime';
import type { CapabilityHubMCPRuntime } from './capabilityHubRuntime';
import { browserCleanupDiagnosticCodes } from './browserCleanupDiagnostics';
import { createBrowserLeaseCoordinator } from './browserLeaseCoordinator';
import { createCapabilityHubMCPRuntime } from './capabilityHubRuntime';
import { createBrowserLifecycleStop } from './browserLifecycleStop';
import { registerBrowserViewerRuntime } from './viewerRegistry';
import { createBrowserViewerClient } from './viewerClient';

type BrowserUiRun = {
  runtime: CapabilityHubMCPRuntime;
  tenantId: string;
  actorId: string;
  conversationId?: string;
  bound: boolean;
  leaseExpiresAt: string;
  policyRevision: string;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  createCleanupSignal: CapabilityHubMCPComposition['createCleanupSignal'];
  unregisterViewer: () => void;
  leaseCoordinator?: ReturnType<typeof createBrowserLeaseCoordinator>;
  reauthorize?: (signal: AbortSignal, conversationId?: string) => Promise<boolean>;
  leaseClient?: ReturnType<typeof createBrowserViewerClient>;
  renewalTimer?: ReturnType<typeof setTimeout>;
  renewalOptions?: Omit<Parameters<typeof renewBrowserUiRun>[0], 'signal'>;
  mutation?: Promise<void>;
  viewerRetirementPending?: Promise<void>;
};

type BrowserUiRunReceipt = {
  runId: string;
  leaseExpiresAt: string;
  policyRevision: string;
  initialNavigationFailed?: boolean;
};
type BrowserUiRunScope = Pick<BrowserUiRun, 'tenantId' | 'actorId' | 'conversationId'>;

const runs = new Map<string, BrowserUiRun>();
const bindings = new Map<string, Promise<BrowserUiRunReceipt>>();
const allocationListeners = new Map<string, Set<(runId: string) => void>>();
const reservedConversationScopes = new Set<string>();
const pendingConversationBindings = new Map<
  string,
  { conversationId: string; result: Promise<boolean> }
>();
const closedReceipts = new Map<string, { tenantId: string; actorId: string; expiresAt: number }>();
const failedCleanups = new Map<
  string,
  {
    tenantId: string;
    actorId: string;
    expiresAt: number;
    runtime: CapabilityHubMCPRuntime;
    reason: 'revoked' | 'lease_expired';
    createCleanupSignal: CapabilityHubMCPComposition['createCleanupSignal'];
  }
>();
const pendingCleanups = new Map<
  string,
  { tenantId: string; actorId: string; result: Promise<void> }
>();
const CLOSED_RECEIPT_MS = 60 * 60_000;
function pruneClosedReceipts() {
  for (const [id, receipt] of closedReceipts) {
    if (receipt.expiresAt <= Date.now()) closedReceipts.delete(id);
  }
  for (const [id, failure] of failedCleanups) {
    if (failure.expiresAt <= Date.now()) failedCleanups.delete(id);
  }
}
function rememberVerifiedClose(run: BrowserUiRun): void {
  if (!run.runtime.hasClosedBrowserSession()) return;
  pruneClosedReceipts();
  if (closedReceipts.size >= 10_000) closedReceipts.delete(closedReceipts.keys().next().value!);
  closedReceipts.set(run.runtime.runId, {
    tenantId: run.tenantId,
    actorId: run.actorId,
    expiresAt: Date.now() + CLOSED_RECEIPT_MS,
  });
}
const scopeKey = ({ tenantId, actorId, conversationId }: BrowserUiRunScope) =>
  JSON.stringify([tenantId, actorId, conversationId ?? null]);

/** Resolve only the authenticated conversation's bound opening; never select another run. */
export function findBoundBrowserUiRun(input: {
  tenantId: string;
  actorId: string;
  conversationId?: string;
}): string | undefined {
  const matches = [...runs.values()].filter(
    (run) =>
      run.bound &&
      scopeKey(run) === scopeKey(input) &&
      !run.controller.signal.aborted &&
      Date.parse(run.leaseExpiresAt) > Date.now(),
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

function expireIn(
  run: BrowserUiRun,
  reason: 'revoked' | 'lease_expired',
  createCleanupSignal: CapabilityHubMCPComposition['createCleanupSignal'],
): void {
  if (runs.get(run.runtime.runId) !== run) return;
  runs.delete(run.runtime.runId);
  if (run.bound) bindings.delete(scopeKey(run));
  clearTimeout(run.timer);
  if (run.renewalTimer) clearTimeout(run.renewalTimer);
  run.controller.abort();
  run.unregisterViewer();
  const cleanup = createCleanupSignal(reason);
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
    rememberVerifiedClose(run);
  })();
  pendingCleanups.set(run.runtime.runId, { tenantId: run.tenantId, actorId: run.actorId, result });
  void result
    .catch((error: unknown) => {
      pruneClosedReceipts();
      if (failedCleanups.size >= 10_000) failedCleanups.delete(failedCleanups.keys().next().value!);
      failedCleanups.set(run.runtime.runId, {
        tenantId: run.tenantId,
        actorId: run.actorId,
        expiresAt: Date.now() + CLOSED_RECEIPT_MS,
        runtime: run.runtime,
        reason,
        createCleanupSignal,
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
          expiresAt: Date.now() + CLOSED_RECEIPT_MS,
        });
      });
    pendingCleanups.set(input.runId, { tenantId: input.tenantId, actorId: input.actorId, result });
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

type BeginInput = {
  composition: CapabilityHubMCPComposition;
  requestId: string;
  tenantId: string;
  actorId: string;
  conversationId?: string;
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
  if (!input.initialize && !input.bindToConversation) return createBrowserUiRun(input);
  const key = scopeKey(input);
  if (reservedConversationScopes.has(key)) throw new Error('BROWSER_RUN_UNAVAILABLE');
  for (const run of runs.values()) {
    if (
      run.bound &&
      scopeKey(run) === key &&
      (Date.parse(run.leaseExpiresAt) <= Date.now() || run.runtime.hasClosedBrowserSession())
    ) {
      expireIn(run, 'revoked', run.createCleanupSignal);
    }
  }
  const current = [...runs.values()].find((run) => run.bound && scopeKey(run) === key);
  if (current) input.onRunAllocated?.(current.runtime.runId);
  if (input.onRunAllocated && !current) {
    const listeners = allocationListeners.get(key) ?? new Set();
    listeners.add(input.onRunAllocated);
    allocationListeners.set(key, listeners);
  }
  const existing = bindings.get(key);
  const operation =
    existing ??
    (current ? initializeBrowserUiRun(current, input.initialize) : createBrowserUiRun(input));
  if (!existing) bindings.set(key, operation);
  void operation.catch(() => {
    if (bindings.get(key) === operation) bindings.delete(key);
  });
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
  const request = {
    requestId: input.requestId,
    tenantId: input.tenantId,
    actor: { kind: 'user' as const, id: input.actorId },
    ...(input.conversationId && { conversationId: input.conversationId }),
  };
  const controller = new AbortController();
  const decision = await composition.port.beginRun(request, { signal: controller.signal });
  if (decision.decision !== 'allow') throw new Error(decision.code);
  const expiry = Date.parse(decision.leaseExpiresAt);
  if (
    decision.source !== 'browser_ui' ||
    !decision.runId.trim() ||
    !decision.policyRevision.trim() ||
    !Number.isFinite(expiry) ||
    expiry <= Date.now()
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
    conversationId: input.conversationId,
    signal: controller.signal,
    deadlineAt: decision.leaseExpiresAt,
  });
  if (!runtime) throw new Error('CAPABILITY_AUTHORITY_UNAVAILABLE');
  const delay = Math.min(expiry - Date.now(), 2_147_000_000);
  const run = {
    runtime,
    tenantId: input.tenantId,
    actorId: input.actorId,
    conversationId: input.conversationId,
    bound: Boolean(input.initialize || input.bindToConversation),
    leaseExpiresAt: decision.leaseExpiresAt,
    policyRevision: decision.policyRevision,
    controller,
    createCleanupSignal: composition.createCleanupSignal,
    timer: setTimeout(() => expireIn(run, 'lease_expired', composition.createCleanupSignal), delay),
    unregisterViewer: () => undefined,
  } as BrowserUiRun;
  run.unregisterViewer = registerBrowserViewerRuntime(runtime, controller.signal);
  runs.set(runtime.runId, run);
  if (run.bound) {
    const listeners = allocationListeners.get(scopeKey(run));
    allocationListeners.delete(scopeKey(run));
    for (const listener of listeners ?? []) listener(runtime.runId);
  } else {
    input.onRunAllocated?.(runtime.runId);
  }
  if (composition.reauthorizeBrowserOwner) {
    const authorizeOwner = composition.reauthorizeBrowserOwner;
    runtime.observeBrowserSessionOpened(() => {
      if (runs.get(runtime.runId) !== run || run.controller.signal.aborted) return;
      const session = runtime.getActiveViewerSession();
      const policy = session && runtime.getBrowserRenewalPolicy(session.sourceRef);
      if (!session || !policy) return;
      activateBrowserUiRenewal({
        runId: runtime.runId,
        tenantId: run.tenantId,
        actorId: run.actorId,
        ...policy,
        reauthorize: async (signal, conversationId) => {
          signal.throwIfAborted();
          const allowed = await authorizeOwner(run.actorId, run.tenantId, conversationId);
          signal.throwIfAborted();
          return allowed;
        },
      });
    });
  }
  return initializeBrowserUiRun(run, input.initialize);
}

async function initializeBrowserUiRun(run: BrowserUiRun, initialize: BeginInput['initialize']) {
  const { runtime, controller, leaseExpiresAt, policyRevision } = run;
  try {
    const initialized = await initialize?.(runtime.runId, controller.signal);
    controller.signal.throwIfAborted();
    return {
      runId: runtime.runId,
      leaseExpiresAt,
      policyRevision,
      ...initialized,
    };
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'BROWSER_OPEN_RESULT_UNCONFIRMED') {
      expireIn(run, 'revoked', run.createCleanupSignal);
    }
    throw error;
  }
}

/** Browser run IDs select server-owned state; the authenticated owner is always checked. */
export function resolveBrowserUiRun(input: {
  runId: string;
  tenantId: string;
  actorId: string;
  conversationId?: string;
}): CapabilityHubMCPRuntime | undefined {
  const run = runs.get(input.runId);
  if (!run) return undefined;
  if (Date.parse(run.leaseExpiresAt) <= Date.now()) {
    expireIn(run, 'lease_expired', run.createCleanupSignal);
    return undefined;
  }
  if (run.tenantId !== input.tenantId || run.actorId !== input.actorId) return undefined;
  if (input.conversationId && run.conversationId !== input.conversationId) return undefined;
  return run.runtime;
}

/** Only call after freshly checking conversation ownership for the authenticated actor. */
export function bindBrowserUiRunConversation(input: {
  runId: string;
  tenantId: string;
  actorId: string;
  conversationId: string;
  signal: AbortSignal;
}): Promise<boolean> {
  const run = runs.get(input.runId);
  if (
    !run ||
    run.tenantId !== input.tenantId ||
    run.actorId !== input.actorId ||
    run.controller.signal.aborted ||
    run.runtime.hasClosedBrowserSession() ||
    !run.runtime.getActiveViewerSession() ||
    Date.parse(run.leaseExpiresAt) <= Date.now()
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
    if (run.leaseCoordinator?.hasPending()) {
      await run.leaseCoordinator.renew(bindSignal);
    }
    const operation = run.bound ? bindings.get(previous) : undefined;
    if ((run.bound && !operation) || bindings.has(next)) return false;
    if (
      !(await run.runtime.bindBrowserConversation(
        input.conversationId,
        run.leaseExpiresAt,
        run.policyRevision,
        bindSignal,
      ))
    )
      return false;
    if (
      runs.get(input.runId) !== run ||
      input.signal.aborted ||
      run.conversationId ||
      Date.parse(run.leaseExpiresAt) <= Date.now() ||
      bindings.has(next)
    )
      return false;
    run.conversationId = input.conversationId;
    if (operation) {
      bindings.set(next, operation);
      bindings.delete(previous);
    }
    armBrowserUiRenewal(run);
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

/** Renew only the authenticated owner's already-bound live session. */
export async function renewBrowserUiRun(input: {
  runId: string;
  tenantId: string;
  actorId: string;
  signal: AbortSignal;
  reauthorize: (signal: AbortSignal, conversationId?: string) => Promise<boolean>;
  allowedDomains?: string[] | null;
  allowedAddresses?: string[] | null;
}): Promise<string> {
  const runtime = resolveBrowserUiRun(input);
  const run = runs.get(input.runId);
  if (!runtime || !run) throw new Error('BROWSER_RUN_UNAVAILABLE');
  run.reauthorize = input.reauthorize;
  run.leaseClient = createBrowserViewerClient(input);
  run.leaseCoordinator ??= createBrowserLeaseCoordinator({
    current: () => {
      const source = run.runtime.getBrowserLeaseSource();
      if (runs.get(input.runId) !== run || !source) return undefined;
      return {
        runId: input.runId,
        ...source,
        leaseExpiresAt: run.leaseExpiresAt,
        policyRevision: run.policyRevision,
        conversationId: run.conversationId,
      };
    },
    reauthorize: (signal) =>
      run.reauthorize ? run.reauthorize(signal, run.conversationId) : Promise.resolve(false),
    issue: (request, signal) => run.runtime.issueBrowserLeaseRenewal(request, signal),
    send: async (grant, sessionId, signal) => {
      const source = run.runtime.getBrowserLeaseSource();
      if (!source || source.sessionId !== sessionId || !run.leaseClient)
        throw new Error('BROWSER_RUN_UNAVAILABLE');
      return run.leaseClient.renewLease({ runtime: run.runtime, ...source }, grant, signal);
    },
    commit: (oldLease, expiry, policyRevision) => {
      if (
        runs.get(input.runId) !== run ||
        run.leaseExpiresAt !== oldLease.leaseExpiresAt ||
        run.policyRevision !== oldLease.policyRevision ||
        !run.runtime.commitBrowserLease(oldLease.leaseExpiresAt, expiry)
      )
        return false;
      clearTimeout(run.timer);
      run.leaseExpiresAt = expiry;
      run.policyRevision = policyRevision;
      if (run.bound) {
        const key = scopeKey(run);
        const previousReceipt = bindings.get(key);
        if (previousReceipt) {
          bindings.set(
            key,
            previousReceipt.then((receipt) => ({
              ...receipt,
              leaseExpiresAt: expiry,
              policyRevision,
            })),
          );
        }
      }
      run.timer = setTimeout(
        () => expireIn(run, 'lease_expired', run.createCleanupSignal),
        Math.min(Date.parse(expiry) - Date.now(), 2_147_000_000),
      );
      return true;
    },
  });
  const remaining = Date.parse(run.leaseExpiresAt) - Date.now();
  if (remaining <= 0) throw new Error('BROWSER_LEASE_EXPIRED');
  const signal = AbortSignal.any([
    input.signal,
    run.controller.signal,
    AbortSignal.timeout(Math.max(1, Math.min(remaining, 15_000))),
  ]);
  return withRunMutation(run, signal, () => run.leaseCoordinator!.renew(signal));
}

export function browserUiRunNeedsRenewal(input: {
  runId: string;
  tenantId: string;
  actorId: string;
}): boolean {
  const runtime = resolveBrowserUiRun(input);
  const run = runs.get(input.runId);
  return Boolean(runtime && run && Date.parse(run.leaseExpiresAt) - Date.now() <= 20 * 60_000);
}

/** Keep authorization fresh without counting passive Viewer traffic as Browser activity. */
function armBrowserUiRenewal(run: BrowserUiRun, retry = false): void {
  if (run.renewalTimer) clearTimeout(run.renewalTimer);
  if (!run.renewalOptions || run.controller.signal.aborted) return;
  const remaining = Date.parse(run.leaseExpiresAt) - Date.now();
  if (remaining <= 0) return;
  const delay = retry
    ? Math.max(100, Math.min(30_000, remaining / 3))
    : Math.max(1_000, remaining - Math.min(20 * 60_000, remaining / 3));
  run.renewalTimer = setTimeout(() => {
    run.renewalTimer = undefined;
    if (!run.renewalOptions || runs.get(run.runtime.runId) !== run) return;
    void renewBrowserUiRun({ ...run.renewalOptions, signal: run.controller.signal })
      .then(() => armBrowserUiRenewal(run))
      .catch((error: unknown) => {
        if (runs.get(run.runtime.runId) !== run || run.controller.signal.aborted) return;
        if (
          error instanceof Error &&
          (error.message === 'BROWSER_RUN_FORBIDDEN' || error.message === 'BROWSER_SESSION_ENDED')
        ) {
          expireIn(run, 'revoked', run.createCleanupSignal);
          return;
        }
        console.error('[MCP Capability Hub] Browser lease renewal failed; retrying');
        armBrowserUiRenewal(run, true);
      });
  }, delay);
}

export function activateBrowserUiRenewal(
  input: Omit<Parameters<typeof renewBrowserUiRun>[0], 'signal'>,
): void {
  const runtime = resolveBrowserUiRun(input);
  const run = runs.get(input.runId);
  if (!runtime || !run || run.renewalOptions) return;
  const session = runtime.getActiveViewerSession();
  if (!session) return;
  const config = runtime.getViewerSource(session);
  runtime.registerBrowserLifecycleCloser(
    session,
    createBrowserLifecycleStop({
      config,
      allowedDomains: input.allowedDomains,
      allowedAddresses: input.allowedAddresses,
      runId: input.runId,
      sessionId: session.sessionId,
    }),
  );
  run.renewalOptions = input;
  armBrowserUiRenewal(run);
}

export function closeBrowserUiRun(input: {
  runId: string;
  tenantId: string;
  actorId: string;
}): boolean {
  const runtime = resolveBrowserUiRun(input);
  if (!runtime) {
    pruneClosedReceipts();
    const receipt = closedReceipts.get(input.runId);
    return receipt?.tenantId === input.tenantId && receipt.actorId === input.actorId;
  }
  const run = runs.get(input.runId)!;
  expireIn(run, 'revoked', run.createCleanupSignal);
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
  if (!run.runtime.hasPendingBrowserClose) {
    closeBrowserUiRun(input);
    return Promise.resolve();
  }
  if (run.viewerRetirementPending) return run.viewerRetirementPending;
  run.viewerRetirementPending = run.runtime.waitForBrowserCloses().then(() => {
    if (runs.get(input.runId) === run) closeBrowserUiRun(input);
  });
  return run.viewerRetirementPending;
}
