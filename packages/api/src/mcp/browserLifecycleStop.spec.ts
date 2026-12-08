import axios from 'axios';
import type { ParsedServerConfig } from '~/mcp/types';
import { createBrowserLifecycleStop, createBrowserRunLifecycleStop } from './browserLifecycleStop';
import { logBrowserLifecycle } from './browserLifecycleTelemetry';
import { isMCPDomainAllowed } from '~/auth/domain';

jest.mock('./browserLifecycleTelemetry', () => ({ logBrowserLifecycle: jest.fn() }));

jest.mock('axios', () => ({
  __esModule: true,
  default: {
    post: jest.fn(),
    isAxiosError: (error: { isAxiosError?: boolean }) => error?.isAxiosError === true,
  },
}));
jest.mock('~/auth/domain', () => ({ isMCPDomainAllowed: jest.fn() }));
jest.mock('~/auth/agent', () => ({
  createSSRFSafeAgents: () => ({
    httpAgent: { destroy: jest.fn() },
    httpsAgent: { destroy: jest.fn() },
  }),
}));

const sessionId = '12345678-1234-1234-1234-123456789abc';
const config = { url: 'http://camoufox-mcp:8325/mcp' } as ParsedServerConfig;
const input = { config, runId: 'run', sessionId, allowedAddresses: ['camoufox-mcp'] };
const signal = () => new AbortController().signal;

it('keeps an owned running session as an intermediate result only for explicit recovery', async () => {
  jest.mocked(axios.post).mockResolvedValue({
    status: 200,
    data: { status: 'running', run_id: 'run', session_id: sessionId, cleanup: { verified: true } },
  });
  await expect(createBrowserRunLifecycleStop(input)('grant', signal())).rejects.toThrow(
    'BROWSER_CLEANUP_UNVERIFIED',
  );
  await expect(
    createBrowserRunLifecycleStop({ ...input, includeActiveSession: true })('grant', signal()),
  ).resolves.toEqual({ structuredContent: { activeSession: { runId: 'run', sessionId } } });
});

it.each([
  { status: 'running', run_id: 'foreign-run', session_id: sessionId },
  { status: 'running', run_id: 'run', session_id: 'invalid-session' },
  { status: 'starting', run_id: 'run', session_id: sessionId },
])('rejects an invalid intermediate recovery response %j', async (data) => {
  jest.mocked(axios.post).mockResolvedValue({ status: 200, data });
  await expect(
    createBrowserRunLifecycleStop({ ...input, includeActiveSession: true })('grant', signal()),
  ).rejects.toThrow('BROWSER_CLEANUP_UNVERIFIED');
});

it.each([401, 403, 404, 503])('keeps HTTP %s close failures safe and retryable', async (status) => {
  jest.mocked(axios.post).mockRejectedValueOnce({
    isAxiosError: true,
    response: { status, data: { error: 'private content' } },
    config: { headers: { Authorization: 'private credential' } },
  });
  const stop = createBrowserLifecycleStop(input);
  await expect(stop('grant', signal())).rejects.toMatchObject({
    code: `BROWSER_CLEANUP_HTTP_${status}`,
  });
  jest.mocked(axios.post).mockResolvedValueOnce({
    status: 200,
    data: { status: 'closed', session_id: sessionId, run_id: 'run', cleanup: { verified: true } },
  });
  await expect(stop('fresh-grant', signal())).resolves.toEqual({
    structuredContent: { cleanup: { verified: true }, runId: 'run', sessionId },
  });
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(isMCPDomainAllowed).mockResolvedValue(true);
});

it('preserves the exact run and session identities on a closed run receipt', async () => {
  const cleanup = {
    verified: true,
    contextClosed: true,
    profileRemoved: true,
    processExitVerified: true,
    remainingPids: [],
  };
  jest.mocked(axios.post).mockResolvedValue({
    status: 200,
    data: { status: 'closed', run_id: 'run', session_id: sessionId, cleanup },
  });

  await expect(createBrowserRunLifecycleStop(input)('grant', signal())).resolves.toEqual({
    structuredContent: { cleanup, runId: 'run', sessionId },
  });
});

it('rejects a closed run receipt without an exact session UUID', async () => {
  jest.mocked(axios.post).mockResolvedValue({
    status: 200,
    data: { status: 'closed', run_id: 'run', session_id: 'not-a-session', cleanup: {} },
  });

  await expect(createBrowserRunLifecycleStop(input)('grant', signal())).rejects.toThrow(
    'BROWSER_CLEANUP_UNVERIFIED',
  );
});

it('returns cleanup evidence only for the original closed session and run', async () => {
  const cleanup = {
    verified: true,
    contextClosed: true,
    profileRemoved: true,
    processExitVerified: true,
    remainingPids: [],
  };
  jest.mocked(axios.post).mockResolvedValue({
    status: 200,
    data: { status: 'closed', session_id: sessionId, run_id: 'run', cleanup },
  });
  await expect(createBrowserLifecycleStop(input)('grant', signal())).resolves.toEqual({
    structuredContent: { cleanup, runId: 'run', sessionId },
  });
  expect(axios.post).toHaveBeenCalledWith(
    'http://camoufox-mcp:8325/v1/sessions/' + sessionId + '/stop',
    {},
    expect.objectContaining({
      maxRedirects: 0,
      proxy: false,
      headers: { 'X-Capability-Grant': 'grant', 'X-Browser-Cleanup-Id': expect.any(String) },
    }),
  );
  const requestId = jest.mocked(axios.post).mock.calls[0][2]?.headers?.['X-Browser-Cleanup-Id'];
  expect(requestId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  expect(logBrowserLifecycle).toHaveBeenCalledWith(
    expect.objectContaining({
      requestRef: requestId,
      stage: 'lifecycle_stop_started',
    }),
  );
  expect(logBrowserLifecycle).toHaveBeenCalledWith(
    expect.objectContaining({
      requestRef: requestId,
      stage: 'lifecycle_stop_responded',
      httpStatus: 200,
    }),
  );
});

it('rejects a close response for another run or an unverified endpoint', async () => {
  jest.mocked(axios.post).mockResolvedValue({
    status: 200,
    data: { status: 'closed', session_id: sessionId, run_id: 'other' },
  });
  await expect(createBrowserLifecycleStop(input)('grant', signal())).rejects.toThrow(
    'BROWSER_CLEANUP_UNVERIFIED',
  );
  jest.mocked(isMCPDomainAllowed).mockResolvedValue(false);
  await expect(createBrowserLifecycleStop(input)('grant', signal())).rejects.toThrow(
    'BROWSER_CLEANUP_UNAVAILABLE',
  );
  expect(axios.post).toHaveBeenCalledTimes(1);
});

it('distinguishes a fenced unopened run from verified browser cleanup', async () => {
  const cancel = createBrowserRunLifecycleStop({
    config,
    runId: 'run',
    allowedAddresses: ['camoufox-mcp'],
  });
  jest.mocked(axios.post).mockResolvedValueOnce({
    status: 200,
    data: { status: 'cancelled_before_start', run_id: 'run' },
  });
  await expect(cancel('grant', signal())).resolves.toEqual({
    structuredContent: { runCancellation: { status: 'cancelled_before_start', runId: 'run' } },
  });
  const cleanup = {
    verified: true,
    contextClosed: true,
    profileRemoved: true,
    processExitVerified: true,
    remainingPids: [],
  };
  jest.mocked(axios.post).mockResolvedValueOnce({
    status: 200,
    data: { status: 'closed', run_id: 'run', session_id: sessionId, cleanup },
  });
  await expect(cancel('grant', signal())).resolves.toEqual({
    structuredContent: { cleanup, runId: 'run', sessionId },
  });
  jest.mocked(axios.post).mockResolvedValueOnce({
    status: 200,
    data: { status: 'cancelled_before_start', run_id: 'other' },
  });
  await expect(cancel('grant', signal())).rejects.toThrow('BROWSER_CLEANUP_UNVERIFIED');
});
