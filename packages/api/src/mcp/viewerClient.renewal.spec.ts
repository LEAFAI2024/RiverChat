import axios from 'axios';
import { createBrowserViewerClient } from './viewerClient';

jest.mock('axios', () => ({
  __esModule: true,
  default: {
    post: jest.fn(),
    isAxiosError: (error: { isAxiosError?: boolean }) => error.isAxiosError === true,
  },
}));
jest.mock('~/auth/domain', () => ({ isMCPDomainAllowed: jest.fn().mockResolvedValue(true) }));
jest.mock('~/auth/agent', () => ({
  createSSRFSafeAgents: () => ({
    httpAgent: { destroy: jest.fn() },
    httpsAgent: { destroy: jest.fn() },
  }),
}));

it.each([
  [404, 'SESSION_NOT_FOUND'],
  [410, 'SESSION_NOT_RUNNING'],
])('treats Engine %s %s as an ended session when renewing', async (status, error) => {
  (axios.post as jest.Mock).mockRejectedValueOnce({
    isAxiosError: true,
    response: { status, data: { error } },
  });
  const session = {
    sourceRef: 'source',
    sessionId: 'session',
    runtime: { getViewerSource: () => ({ url: 'https://browser.test/mcp' }) },
  };
  await expect(
    createBrowserViewerClient({}).renewLease(
      session as never,
      'grant',
      new AbortController().signal,
    ),
  ).rejects.toThrow('BROWSER_SESSION_ENDED');
});

it('preserves other Engine errors instead of reporting that the session ended', async () => {
  const error = { isAxiosError: true, response: { status: 503, data: { error: 'UNAVAILABLE' } } };
  (axios.post as jest.Mock).mockRejectedValueOnce(error);
  const session = {
    sourceRef: 'source',
    sessionId: 'session',
    runtime: { getViewerSource: () => ({ url: 'https://browser.test/mcp' }) },
  };
  await expect(
    createBrowserViewerClient({}).renewLease(
      session as never,
      'grant',
      new AbortController().signal,
    ),
  ).rejects.toBe(error);
});
