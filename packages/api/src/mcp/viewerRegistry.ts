import type { ParsedServerConfig } from '~/mcp/types';
import type { GenerationJob } from '~/types/stream';

type ViewerJob = Pick<GenerationJob, 'status' | 'createdAt' | 'metadata' | 'abortController'>;
type ViewerUser = { id?: string; tenantId?: string };

export interface BrowserViewerRuntime {
  readonly runId: string;
  readonly browserRunScope: {
    tenantId: string;
    actor: { kind: 'user' | 'service'; id: string };
    runId: string;
  };
  getActiveViewerSession(): { sourceRef: string; sessionId: string } | undefined;
  getViewerSource(expected: { sourceRef: string; sessionId: string }): ParsedServerConfig;
  issueViewerGrant(
    requestId: string,
    signal: AbortSignal,
    authorizedRevision?: number,
  ): Promise<{ grant?: string; audit: string }>;
  recordViewerOutcome(
    audit: string,
    outcome: 'success' | 'failure' | 'cancelled',
    signal: AbortSignal,
  ): Promise<void>;
}

type RegisteredRuntime = {
  runtime: BrowserViewerRuntime;
  signal: AbortSignal;
};

const runs = new Map<string, Set<RegisteredRuntime>>();

/** Register only a server-created job runtime; terminal cleanup removes it. */
export function registerBrowserViewerRuntime(
  runtime: BrowserViewerRuntime,
  signal: AbortSignal,
): () => void {
  const runId = runtime.runId;
  let entries = runs.get(runId);
  if (!entries) {
    entries = new Set();
    runs.set(runId, entries);
  }
  const registration = { runtime, signal };
  entries.add(registration);
  const registered = entries;
  return () => {
    registered.delete(registration);
    if (registered.size === 0 && runs.get(runId) === registered) runs.delete(runId);
  };
}

/** Reuse a paused generation's runtime only when its exact job owner still matches. */
export function resolveBrowserViewerRuntime(input: {
  runId: string;
  signal: AbortSignal;
  tenantId: string;
  actorId: string;
}): BrowserViewerRuntime | undefined {
  const entries = [...(runs.get(input.runId) ?? [])].filter(({ runtime, signal }) => {
    const scope = runtime.browserRunScope;
    return (
      signal === input.signal &&
      !signal.aborted &&
      scope.runId === input.runId &&
      scope.tenantId === input.tenantId &&
      scope.actor.kind === 'user' &&
      scope.actor.id === input.actorId
    );
  });
  return entries.length === 1 ? entries[0].runtime : undefined;
}

/** Resolve a Browser UI-owned run independently of a GenerationJob lifecycle. */
export function resolveBrowserUiViewerSession(input: {
  runId: string;
  user: ViewerUser;
}): { runtime: BrowserViewerRuntime; sourceRef: string; sessionId: string } | undefined {
  if (!input.user.id || !input.user.tenantId) return undefined;
  const candidates = [...(runs.get(input.runId) ?? [])].flatMap(({ runtime, signal }) => {
    const scope = runtime.browserRunScope;
    if (
      signal.aborted ||
      scope.runId !== input.runId ||
      scope.tenantId !== input.user.tenantId ||
      scope.actor.kind !== 'user' ||
      scope.actor.id !== input.user.id
    ) {
      return [];
    }
    const session = runtime.getActiveViewerSession();
    return session ? [{ runtime, ...session }] : [];
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

export function hasBrowserViewerRuntime(runId: string): boolean {
  return (runs.get(runId)?.size ?? 0) > 0;
}

/** Resolve only from the authenticated owner and exact active generation epoch. */
export function resolveBrowserViewerSession(input: {
  job: ViewerJob;
  user: ViewerUser;
  expectedCreatedAt: number;
}): { runtime: BrowserViewerRuntime; sourceRef: string; sessionId: string } | undefined {
  const { job, user, expectedCreatedAt } = input;
  const { userId, tenantId, capabilityHubRunId } = job.metadata;
  if (
    !user.id ||
    !user.tenantId ||
    !tenantId ||
    user.id !== userId ||
    user.tenantId !== tenantId ||
    !Number.isSafeInteger(expectedCreatedAt) ||
    job.createdAt !== expectedCreatedAt ||
    (job.status !== 'running' && job.status !== 'requires_action') ||
    job.abortController.signal.aborted ||
    !capabilityHubRunId
  )
    return undefined;
  const candidates = [...(runs.get(capabilityHubRunId) ?? [])].flatMap(({ runtime, signal }) => {
    const scope = runtime.browserRunScope;
    if (
      signal !== job.abortController.signal ||
      scope.tenantId !== tenantId ||
      scope.actor.kind !== 'user' ||
      scope.actor.id !== userId
    )
      return [];
    const session = runtime.getActiveViewerSession();
    return session ? [{ runtime, ...session }] : [];
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}
