import type { BrowserViewerRuntime } from './viewerRegistry';
import type { GenerationJob } from '~/types/stream';
import { createBrowserViewerExchange } from './viewerExchange';
import { createBrowserViewerClient } from './viewerClient';

/** Compose the active-job authority with the registered Browser source; inputs never choose a tenant. */
export function createBrowserViewerService(options: {
  getJob: (streamId: string) => Promise<GenerationJob | undefined>;
  allowedDomains?: string[] | null;
  allowedAddresses?: string[] | null;
  cleanupSignal: () => AbortSignal;
}) {
  const client = createBrowserViewerClient(options);
  return createBrowserViewerExchange<{ runtime: BrowserViewerRuntime; id: string }>({
    getJob: options.getJob,
    issueGrant: async (session, requestId, signal) => {
      const result = await session.runtime.issueViewerGrant(requestId, signal);
      return { grant: result.grant, audit: { runtime: session.runtime, id: result.audit } };
    },
    issueTicket: client.issueTicket,
    redeemTicket: client.redeemTicket,
    recordOutcome: (audit, outcome, signal) =>
      audit.runtime.recordViewerOutcome(audit.id, outcome, signal),
    cleanupSignal: options.cleanupSignal,
  });
}
