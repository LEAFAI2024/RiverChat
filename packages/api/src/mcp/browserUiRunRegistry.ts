import type { CapabilityHubMCPComposition } from './capabilityHubRuntime';
import type { CapabilityHubMCPRuntime } from './capabilityHubRuntime';
import { createCapabilityHubMCPRuntime } from './capabilityHubRuntime';
import { registerBrowserViewerRuntime } from './viewerRegistry';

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
const closedReceipts = new Map<string, { tenantId: string; actorId: string; expiresAt: number }>();
const CLOSED_RECEIPT_MS = 60 * 60_000;
function pruneClosedReceipts() {
  for (const [id, receipt] of closedReceipts) {
    if (receipt.expiresAt <= Date.now()) closedReceipts.delete(id);
  }
}
const scopeKey = ({ tenantId, actorId, conversationId }: BrowserUiRunScope) =>
  JSON.stringify([tenantId, actorId, conversationId ?? null]);

function expireIn(
  run: BrowserUiRun,
  reason: 'revoked' | 'lease_expired',
  createCleanupSignal: CapabilityHubMCPComposition['createCleanupSignal'],
): void {
  if (runs.get(run.runtime.runId) !== run) return;
  if (run.runtime.hasClosedBrowserSession()) {
    pruneClosedReceipts();
    if (closedReceipts.size >= 10_000) closedReceipts.delete(closedReceipts.keys().next().value!);
    closedReceipts.set(run.runtime.runId, {
      tenantId: run.tenantId,
      actorId: run.actorId,
      expiresAt: Date.now() + CLOSED_RECEIPT_MS,
    });
  }
  runs.delete(run.runtime.runId);
  if (run.bound) bindings.delete(scopeKey(run));
  clearTimeout(run.timer);
  run.controller.abort();
  run.unregisterViewer();
  const cleanup = createCleanupSignal(reason);
  void run.runtime.endRun(reason, cleanup).catch((error: unknown) => {
    console.error(`[MCP Capability Hub] Browser run cleanup failed: ${String(error)}`);
  });
}

type BeginInput = {
  composition: CapabilityHubMCPComposition;
  requestId: string;
  tenantId: string;
  actorId: string;
  conversationId?: string;
  signal: AbortSignal;
  bindToConversation?: boolean;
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
  for (const run of runs.values()) {
    if (
      run.bound &&
      scopeKey(run) === key &&
      (Date.parse(run.leaseExpiresAt) <= Date.now() || run.runtime.hasClosedBrowserSession())
    ) {
      expireIn(run, 'revoked', run.createCleanupSignal);
    }
  }
  const existing = bindings.get(key);
  if (existing) return existing;
  const unconfirmed = [...runs.values()].find((run) => run.bound && scopeKey(run) === key);
  const operation = unconfirmed
    ? initializeBrowserUiRun(unconfirmed, input.initialize)
    : createBrowserUiRun(input);
  bindings.set(key, operation);
  void operation.catch(() => {
    if (bindings.get(key) === operation) bindings.delete(key);
  });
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
  if (input.conversationId) {
    if (run.conversationId && run.conversationId !== input.conversationId) return undefined;
    if (!run.conversationId && run.bound) {
      const previous = scopeKey(run);
      const next = scopeKey({ ...run, conversationId: input.conversationId });
      const operation = bindings.get(previous);
      if (!operation || bindings.has(next)) return undefined;
      run.conversationId = input.conversationId;
      bindings.set(next, operation);
      bindings.delete(previous);
    }
    run.conversationId ??= input.conversationId;
  }
  return run.runtime;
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
