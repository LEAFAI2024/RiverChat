import axios from 'axios';
import type { ParsedServerConfig } from '~/mcp/types';
import { createBrowserLifecycleStop, createBrowserRunLifecycleStop } from './browserLifecycleStop';
import { isMCPDomainAllowed } from '~/auth/domain';

jest.mock('axios', () => ({ __esModule: true, default: { post: jest.fn() } }));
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

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(isMCPDomainAllowed).mockResolvedValue(true);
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
    structuredContent: { cleanup },
  });
  expect(axios.post).toHaveBeenCalledWith(
    'http://camoufox-mcp:8325/v1/sessions/' + sessionId + '/stop',
    {},
    expect.objectContaining({
      maxRedirects: 0,
      proxy: false,
      headers: { 'X-Capability-Grant': 'grant' },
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
  await expect(cancel('grant', signal())).resolves.toEqual({ structuredContent: { cleanup } });
  jest.mocked(axios.post).mockResolvedValueOnce({
    status: 200,
    data: { status: 'cancelled_before_start', run_id: 'other' },
  });
  await expect(cancel('grant', signal())).rejects.toThrow('BROWSER_CLEANUP_UNVERIFIED');
});
