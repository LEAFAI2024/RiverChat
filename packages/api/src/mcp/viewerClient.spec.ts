import axios from 'axios';
import type { BrowserViewerRuntime } from './viewerRegistry';
import { createBrowserViewerExchange } from './browserUiViewerExchange';
import { createBrowserViewerClient } from './viewerClient';

jest.mock('axios');

it.each([
  [404, 'SESSION_NOT_FOUND'],
  [410, 'SESSION_NOT_RUNNING'],
])(
  'keeps Viewer HTTP %s/%s unavailable instead of inventing a closed receipt',
  async (status, code) => {
    const sessionId = 'session';
    const runtime: BrowserViewerRuntime = {
      runId: 'run',
      browserRunScope: { tenantId: 'tenant', actor: { kind: 'user', id: 'owner' }, runId: 'run' },
      getActiveViewerSession: () => ({ sourceRef: 'source', sessionId }),
      getViewerSource: () => ({
        type: 'streamable-http',
        source: 'yaml',
        url: 'https://browser.example.test/mcp',
      }),
      issueViewerGrant: async () => ({ grant: 'test-grant', audit: 'test-audit' }),
      recordViewerOutcome: async () => undefined,
    };
    const session = { runtime, sourceRef: 'source', sessionId };
    const recordOutcome = jest.fn().mockResolvedValue(undefined);
    const client = createBrowserViewerClient({ allowedDomains: ['browser.example.test'] });
    jest.mocked(axios.post).mockRejectedValueOnce(
      Object.assign(new Error('fixture upstream state'), {
        isAxiosError: true,
        response: { status, data: { error: code } },
      }),
    );
    const exchange = createBrowserViewerExchange({
      resolveSession: () => session,
      issueGrant: () => runtime.issueViewerGrant('test-request', new AbortController().signal),
      issueTicket: client.issueTicket,
      redeemTicket: client.redeemTicket,
      recordOutcome,
      cleanupSignal: () => new AbortController().signal,
    });
    await expect(
      exchange({
        browserRunId: 'run',
        user: { id: 'owner', tenantId: 'tenant' },
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ message: 'BROWSER_VIEWER_UNAVAILABLE' });
    expect(axios.post).toHaveBeenCalled();
    expect(recordOutcome).toHaveBeenCalledWith('test-audit', 'failure', expect.any(AbortSignal));
    expect(runtime.getActiveViewerSession()?.sessionId).toBe(sessionId);
  },
);
