import { randomUUID } from 'crypto';
import type { GenerationJob } from '~/types/stream';
import { resolveBrowserViewerSession } from './viewerRegistry';

type Job = Pick<
  GenerationJob,
  'streamId' | 'status' | 'createdAt' | 'metadata' | 'abortController'
>;
type Session = NonNullable<ReturnType<typeof resolveBrowserViewerSession>>;
type Outcome = 'success' | 'failure' | 'cancelled';
type ViewerAccessMode = 'read_only' | 'interactive';

export class BrowserViewerExchangeError extends Error {
  constructor(
    code:
      | 'BROWSER_VIEWER_UNAVAILABLE'
      | 'BROWSER_VIEWER_AUDIT_FAILED' = 'BROWSER_VIEWER_UNAVAILABLE',
  ) {
    super(code);
    this.name = 'BrowserViewerExchangeError';
  }
}

/** The caller supplies trusted authority and source clients; no source identity comes from HTTP input. */
export function createBrowserViewerExchange<TAudit>(dependencies: {
  getJob: (streamId: string) => Promise<Job | undefined>;
  issueGrant: (
    session: Session,
    requestId: string,
    signal: AbortSignal,
  ) => Promise<{ grant?: string; audit: TAudit }>;
  issueTicket: (
    session: Session,
    grant: string,
    signal: AbortSignal,
  ) => Promise<{ ticket: string }>;
  redeemTicket: (
    session: Session,
    ticket: string,
    signal: AbortSignal,
  ) => Promise<{
    viewerToken: string;
    sessionId: string;
    expiresAt: string;
    accessMode: ViewerAccessMode;
  }>;
  recordOutcome: (audit: TAudit, outcome: Outcome, signal: AbortSignal) => Promise<void>;
  cleanupSignal: () => AbortSignal;
}) {
  return async (input: {
    streamId: string;
    expectedCreatedAt: number;
    user: { id?: string; tenantId?: string };
    signal: AbortSignal;
  }): Promise<{
    viewerToken: string;
    sessionId: string;
    expiresAt: string;
    accessMode: ViewerAccessMode;
  }> => {
    let authorized: { grant?: string; audit: TAudit } | undefined;
    let audited = false;
    let original: Session | undefined;
    const resolve = async () => {
      input.signal.throwIfAborted();
      const job = await dependencies.getJob(input.streamId);
      input.signal.throwIfAborted();
      // Chat Viewer requests use the conversation-scoped stream ID. Bind it to
      // the server's current job and its conversation before resolving a run.
      if (!job || job.streamId !== input.streamId || job.metadata.conversationId !== input.streamId)
        throw new BrowserViewerExchangeError();
      const session = resolveBrowserViewerSession({
        job,
        user: input.user,
        expectedCreatedAt: input.expectedCreatedAt,
      });
      if (
        !session ||
        (original &&
          (session.runtime !== original.runtime ||
            session.sourceRef !== original.sourceRef ||
            session.sessionId !== original.sessionId))
      ) {
        throw new BrowserViewerExchangeError();
      }
      return session;
    };
    try {
      if (!input.streamId || !Number.isSafeInteger(input.expectedCreatedAt))
        throw new BrowserViewerExchangeError();
      original = await resolve();
      authorized = await dependencies.issueGrant(original, randomUUID(), input.signal);
      if (!authorized.grant?.trim()) throw new BrowserViewerExchangeError();
      await resolve();
      const issued = await dependencies.issueTicket(original, authorized.grant, input.signal);
      if (!/^[A-Za-z0-9_-]{43}$/.test(issued.ticket)) throw new BrowserViewerExchangeError();
      // This outcome belongs to the one-use Hub grant for ticket issuance, not redemption.
      audited = true;
      try {
        await dependencies.recordOutcome(authorized.audit, 'success', dependencies.cleanupSignal());
      } catch {
        throw new BrowserViewerExchangeError('BROWSER_VIEWER_AUDIT_FAILED');
      }
      await resolve();
      const viewer = await dependencies.redeemTicket(original, issued.ticket, input.signal);
      if (
        !viewer.viewerToken?.trim() ||
        viewer.sessionId !== original.sessionId ||
        (viewer.accessMode !== 'read_only' && viewer.accessMode !== 'interactive') ||
        !Number.isFinite(Date.parse(viewer.expiresAt)) ||
        Date.parse(viewer.expiresAt) <= Date.now() ||
        Date.parse(viewer.expiresAt) > Date.now() + 15 * 60_000
      )
        throw new BrowserViewerExchangeError();
      await resolve();
      return {
        viewerToken: viewer.viewerToken,
        sessionId: viewer.sessionId,
        expiresAt: viewer.expiresAt,
        accessMode: viewer.accessMode,
      };
    } catch (error) {
      if (authorized && !audited) {
        try {
          await dependencies.recordOutcome(
            authorized.audit,
            input.signal.aborted ? 'cancelled' : 'failure',
            dependencies.cleanupSignal(),
          );
        } catch {
          throw new BrowserViewerExchangeError('BROWSER_VIEWER_AUDIT_FAILED');
        }
      }
      if (
        error instanceof BrowserViewerExchangeError &&
        error.message === 'BROWSER_VIEWER_AUDIT_FAILED'
      ) {
        throw error;
      }
      throw new BrowserViewerExchangeError();
    }
  };
}
