import { randomUUID } from 'crypto';
import { resolveBrowserUiViewerSession } from './viewerRegistry';
type Session = NonNullable<ReturnType<typeof resolveBrowserUiViewerSession>>;
type Outcome = 'success' | 'failure' | 'cancelled';
type ViewerAccessMode = 'read_only' | 'interactive';

export class BrowserViewerExchangeError extends Error {
  constructor(
    code:
      | 'BROWSER_VIEWER_UNAVAILABLE'
      | 'BROWSER_VIEWER_AUDIT_FAILED'
      | 'BROWSER_SESSION_ENDED' = 'BROWSER_VIEWER_UNAVAILABLE',
  ) {
    super(code);
    this.name = 'BrowserViewerExchangeError';
  }
}

/** The caller supplies trusted authority and source clients; no source identity comes from HTTP input. */
export function createBrowserViewerExchange<TAudit>(dependencies: {
  resolveSession: (input: {
    runId: string;
    user: { id?: string; tenantId?: string };
  }) => Session | undefined;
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
    browserRunId: string;
    user: { id?: string; tenantId?: string };
    signal: AbortSignal;
    requestId?: string;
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
      const session = dependencies.resolveSession({
        runId: input.browserRunId,
        user: input.user,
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
      if (typeof input.browserRunId !== 'string' || !input.browserRunId.trim())
        throw new BrowserViewerExchangeError();
      original = await resolve();
      authorized = await dependencies.issueGrant(
        original,
        input.requestId ?? randomUUID(),
        input.signal,
      );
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
        (error.message === 'BROWSER_VIEWER_AUDIT_FAILED' ||
          error.message === 'BROWSER_SESSION_ENDED')
      ) {
        throw error;
      }
      throw new BrowserViewerExchangeError();
    }
  };
}
