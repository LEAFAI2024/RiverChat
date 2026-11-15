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
  ): Promise<{ grant?: string; audit: string }>;
  recordViewerOutcome(
    audit: string,
    outcome: 'success' | 'failure' | 'cancelled',
    signal: AbortSignal,
  ): Promise<void>;
}

const runs = new Map<string, Set<BrowserViewerRuntime>>();

/** Register only a server-created job runtime; terminal cleanup removes it. */
export function registerBrowserViewerRuntime(runtime: BrowserViewerRuntime): () => void {
  const runId = runtime.runId;
  let entries = runs.get(runId);
  if (!entries) {
    entries = new Set();
    runs.set(runId, entries);
  }
  entries.add(runtime);
  const registered = entries;
  return () => {
    registered.delete(runtime);
    if (registered.size === 0 && runs.get(runId) === registered) runs.delete(runId);
  };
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
  const candidates = [...(runs.get(capabilityHubRunId) ?? [])].flatMap((runtime) => {
    const scope = runtime.browserRunScope;
    if (scope.tenantId !== tenantId || scope.actor.kind !== 'user' || scope.actor.id !== userId)
      return [];
    const session = runtime.getActiveViewerSession();
    return session ? [{ runtime, ...session }] : [];
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}
