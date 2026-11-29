import type { BrowserViewerRuntime } from './viewerRegistry';
import { createBrowserViewerExchange } from './browserUiViewerExchange';
import { resolveBrowserUiViewerSession } from './viewerRegistry';
import { createBrowserViewerClient } from './viewerClient';

/** Compose the active-job authority with the registered Browser source; inputs never choose a tenant. */
export function createBrowserUiViewerService(options: {
  allowedDomains?: string[] | null;
  allowedAddresses?: string[] | null;
  cleanupSignal: () => AbortSignal;
  viewerAccessRevision?: number;
}) {
  const client = createBrowserViewerClient(options);
  return createBrowserViewerExchange<{ runtime: BrowserViewerRuntime; id: string }>({
    resolveSession: resolveBrowserUiViewerSession,
    issueGrant: async (session, requestId, signal) => {
      const result = await session.runtime.issueViewerGrant(
        requestId,
        signal,
        options.viewerAccessRevision,
      );
      return { grant: result.grant, audit: { runtime: session.runtime, id: result.audit } };
    },
    issueTicket: client.issueTicket,
    redeemTicket: client.redeemTicket,
    recordOutcome: (audit, outcome, signal) =>
      audit.runtime.recordViewerOutcome(audit.id, outcome, signal),
    cleanupSignal: options.cleanupSignal,
  });
}
