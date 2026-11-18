import type { CapabilityHubMCPComposition } from './capabilityHubRuntime';
import type { CapabilityHubMCPRuntime } from './capabilityHubRuntime';
import { createCapabilityHubMCPRuntime } from './capabilityHubRuntime';
import { registerBrowserViewerRuntime } from './viewerRegistry';

type BrowserUiRun = {
  runtime: CapabilityHubMCPRuntime;
  tenantId: string;
  actorId: string;
  conversationId?: string;
  leaseExpiresAt: string;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  createCleanupSignal: CapabilityHubMCPComposition['createCleanupSignal'];
  unregisterViewer: () => void;
};

const runs = new Map<string, BrowserUiRun>();

function expireIn(
  run: BrowserUiRun,
  reason: 'revoked' | 'lease_expired',
  createCleanupSignal: CapabilityHubMCPComposition['createCleanupSignal'],
): void {
  if (runs.get(run.runtime.runId) !== run) return;
  runs.delete(run.runtime.runId);
  clearTimeout(run.timer);
  run.controller.abort();
  run.unregisterViewer();
  const cleanup = createCleanupSignal(reason);
  void run.runtime.endRun(reason, cleanup).catch((error: unknown) => {
    console.error(`[MCP Capability Hub] Browser run cleanup failed: ${String(error)}`);
  });
}

/** Starts a Browser-owned run using the Hub's run ID and lease. */
export async function beginBrowserUiRun(input: {
  composition: CapabilityHubMCPComposition;
  requestId: string;
  tenantId: string;
  actorId: string;
  conversationId?: string;
  signal: AbortSignal;
}): Promise<{ runId: string; leaseExpiresAt: string; policyRevision: string }> {
  const { composition } = input;
  const request = {
    requestId: input.requestId,
    tenantId: input.tenantId,
    actor: { kind: 'user' as const, id: input.actorId },
    ...(input.conversationId && { conversationId: input.conversationId }),
  };
  const decision = await composition.port.beginRun(request, { signal: input.signal });
  input.signal.throwIfAborted();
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
  const existing = runs.get(decision.runId);
  if (existing) {
    if (existing.tenantId !== input.tenantId || existing.actorId !== input.actorId) {
      throw new Error('CAPABILITY_CONTEXT_REQUIRED');
    }
    return {
      runId: decision.runId,
      leaseExpiresAt: existing.leaseExpiresAt,
      policyRevision: decision.policyRevision,
    };
  }
  const controller = new AbortController();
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
    leaseExpiresAt: decision.leaseExpiresAt,
    controller,
    createCleanupSignal: composition.createCleanupSignal,
    timer: setTimeout(() => expireIn(run, 'lease_expired', composition.createCleanupSignal), delay),
    unregisterViewer: () => undefined,
  } as BrowserUiRun;
  run.unregisterViewer = registerBrowserViewerRuntime(runtime, controller.signal);
  runs.set(runtime.runId, run);
  return {
    runId: runtime.runId,
    leaseExpiresAt: decision.leaseExpiresAt,
    policyRevision: decision.policyRevision,
  };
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
  if (!runtime) return false;
  const run = runs.get(input.runId)!;
  expireIn(run, 'revoked', run.createCleanupSignal);
  return true;
}
