import axios from 'axios';
import type { ParsedServerConfig } from '~/mcp/types';
import {
  createCapabilityHubBrowserBindings,
  createCapabilityHubLocalPocProvider,
  createCapabilityHubSourceRef,
} from './capabilityHubLocalProvider';
import { createCapabilityHubMCPComposition } from './capabilityHubRuntime';
import { createCapabilitySourceIdentity } from './capabilityHub';
import { createBrowserRunRecovery } from './browserRunRecovery';

jest.mock('axios', () => ({
  __esModule: true,
  default: {
    post: jest.fn(),
    isAxiosError: (error: { isAxiosError?: boolean }) => error?.isAxiosError === true,
  },
}));
jest.mock('~/auth/domain', () => ({ isMCPDomainAllowed: jest.fn().mockResolvedValue(true) }));
jest.mock('~/auth/agent', () => ({
  createSSRFSafeAgents: () => ({
    httpAgent: { destroy: jest.fn() },
    httpsAgent: { destroy: jest.fn() },
  }),
}));
jest.mock('./browserLifecycleTelemetry', () => ({ logBrowserLifecycle: jest.fn() }));

const runId = '7c269c41-8170-43d3-af1b-f1dd9a0e8623';
const requestId = '5cc7243a-5c7f-4671-82a8-c6319dfe5945';
const cleanup = {
  verified: true,
  contextClosed: true,
  profileRemoved: true,
  processExitVerified: true,
  remainingPids: [],
};
const owner = () => ({
  runId,
  requestId,
  tenantId: 'tenant-1',
  actorId: 'owner-1',
  signal: new AbortController().signal,
});
const response = () => ({
  status: 200,
  data: {
    status: 'closed',
    run_id: runId,
    session_id: 'f10e8fb9-4022-476a-b7df-c156c4609664',
    cleanup,
  },
});

function fixture(
  issueSessionCleanup?: Parameters<typeof createBrowserRunRecovery>[0]['issueSessionCleanup'],
) {
  const provider = createCapabilityHubLocalPocProvider({
    enabled: true,
    profile: 'single-process-local',
    maxOutcomeRecords: 40,
  });
  const config: ParsedServerConfig = {
    source: 'yaml',
    type: 'streamable-http',
    startup: false,
    url: 'http://engine.example.test:8325/mcp',
  };
  const sourceRevision = 'source-1';
  const sourceRef = createCapabilityHubSourceRef();
  const { sourceRevision: _revision, ...sourceIdentity } = createCapabilitySourceIdentity({
    serverName: 'browser',
    config,
    sourceRevision,
  });
  const source = {
    tenantId: 'tenant-1',
    sourceRef,
    sourceRevision,
    enabled: true,
    sourceIdentity,
    bindings: createCapabilityHubBrowserBindings({ sourceRef, sourceRevision, sourceIdentity }),
  };
  provider.registerSource(source);
  const composition = createCapabilityHubMCPComposition({
    port: provider.port,
    resolveSourceRevision: provider.resolveSourceRevision,
    listBrowserServers: () => ['browser'],
    createCleanupSignal: () => new AbortController().signal,
  });
  const recover = createBrowserRunRecovery({
    composition,
    sources: [{ ...source, serverName: 'browser' }],
    resolveServerConfig: async () => config,
    allowedAddresses: ['engine.example.test:8325'],
    issueSessionCleanup,
  });
  const begin = jest.spyOn(provider.port, 'beginRun');
  const authorize = jest.spyOn(provider.port, 'authorize');
  const outcome = jest.spyOn(provider.port, 'recordOutcome');
  return { recover, provider, begin, authorize, outcome, composition, config, source };
}

beforeEach(() => jest.mocked(axios.post).mockReset());

it('closes an older Engine session only after its owner-bound run response and a second grant', async () => {
  const issueSessionCleanup = jest.fn().mockResolvedValue({ grant: 'fresh-session-close-grant' });
  const { recover, outcome, begin, authorize, source } = fixture(issueSessionCleanup);
  jest
    .mocked(axios.post)
    .mockResolvedValueOnce({
      status: 200,
      data: { status: 'running', run_id: runId, session_id: response().data.session_id },
    })
    .mockImplementationOnce(async () => {
      expect(outcome).not.toHaveBeenCalled();
      return response();
    });
  const receipt = await recover(owner());
  expect(receipt).toEqual({
    status: 'closed',
    runId,
    tenantId: 'tenant-1',
    actorId: 'owner-1',
    sourceRef: source.sourceRef,
    sourceRevision: 'source-1',
    sessionId: response().data.session_id,
    cleanup,
  });
  expect(issueSessionCleanup).toHaveBeenCalledWith(
    expect.objectContaining({
      runId,
      tenantId: 'tenant-1',
      actor: { kind: 'user', id: 'owner-1' },
    }),
    expect.objectContaining({
      sessionId: response().data.session_id,
      cleanupAuthorizationId: expect.any(String),
    }),
    expect.anything(),
  );
  expect(jest.mocked(axios.post).mock.calls[1]).toEqual([
    `http://engine.example.test:8325/v1/sessions/${response().data.session_id}/stop`,
    {},
    expect.objectContaining({
      headers: {
        'X-Capability-Grant': 'fresh-session-close-grant',
        'X-Browser-Cleanup-Id': expect.any(String),
      },
    }),
  ]);
  expect(begin).not.toHaveBeenCalled();
  expect(authorize).not.toHaveBeenCalled();
  expect(outcome).toHaveBeenCalledTimes(1);
  expect(outcome).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ outcome: 'success', cleanup }),
    expect.anything(),
  );
});

it('keeps second-step cleanup failure retryable instead of treating the running receipt as success', async () => {
  const issueSessionCleanup = jest.fn().mockResolvedValue({ grant: 'session-close-grant' });
  const { recover, outcome } = fixture(issueSessionCleanup);
  jest
    .mocked(axios.post)
    .mockResolvedValueOnce({
      status: 200,
      data: { status: 'running', run_id: runId, session_id: response().data.session_id },
    })
    .mockRejectedValueOnce({ isAxiosError: true, response: { status: 503 } });
  await expect(recover(owner())).rejects.toMatchObject({ code: 'BROWSER_CLEANUP_HTTP_503' });
  expect(outcome).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ outcome: 'cleanup_failure' }),
    expect.anything(),
  );
});

it('does not dispatch session stop when recovery is cancelled while signing the second grant', async () => {
  const controller = new AbortController();
  const issueSessionCleanup = jest.fn(async () => {
    controller.abort();
    return { grant: 'session-close-grant' };
  });
  const { recover } = fixture(issueSessionCleanup);
  jest.mocked(axios.post).mockResolvedValueOnce({
    status: 200,
    data: { status: 'running', run_id: runId, session_id: response().data.session_id },
  });
  await expect(recover({ ...owner(), signal: controller.signal })).rejects.toThrow();
  expect(axios.post).toHaveBeenCalledTimes(1);
});

it('recovers only terminal cleanup without creating an active run or operation authority', async () => {
  const { recover, begin, authorize, outcome } = fixture();
  jest.mocked(axios.post).mockResolvedValue(response());
  await recover(owner());
  expect(begin).not.toHaveBeenCalled();
  expect(authorize).not.toHaveBeenCalled();
  const [url, body, options] = jest.mocked(axios.post).mock.calls[0];
  expect(url).toBe(`http://engine.example.test:8325/v1/runs/${runId}/stop`);
  expect(body).toEqual({});
  const token = options?.headers?.['X-Capability-Grant'];
  const claims = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString());
  expect(claims).toMatchObject({
    token_use: 'browser_run_cancel_v1',
    action: 'close',
    tid: 'tenant-1',
    actor: { kind: 'user', id: 'owner-1' },
    run_id: runId,
    request_id: requestId,
  });
  expect(outcome).toHaveBeenLastCalledWith(
    expect.objectContaining({ runId, requestId }),
    expect.objectContaining({ outcome: 'success', cleanup }),
    expect.anything(),
  );
});

it('rejects incomplete cleanup and records a failure rather than a terminal success', async () => {
  const { recover, outcome } = fixture();
  jest.mocked(axios.post).mockResolvedValue({
    ...response(),
    data: { ...response().data, cleanup: { verified: true } },
  });
  await expect(recover(owner())).rejects.toThrow('CAPABILITY_CLEANUP_FAILED');
  expect(outcome).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ outcome: 'cleanup_failure' }),
    expect.anything(),
  );
});

it('retries failed HTTP cleanup with a fresh close-only token', async () => {
  const { recover, outcome } = fixture();
  jest
    .mocked(axios.post)
    .mockRejectedValueOnce({ isAxiosError: true, response: { status: 403 } })
    .mockResolvedValueOnce(response());
  await expect(recover(owner())).rejects.toMatchObject({ code: 'BROWSER_CLEANUP_HTTP_403' });
  await recover(owner());
  const tokens = jest
    .mocked(axios.post)
    .mock.calls.map((call) => call[2]?.headers?.['X-Capability-Grant']);
  expect(tokens[0]).not.toEqual(tokens[1]);
  expect(outcome.mock.calls.map((call) => call[1].outcome)).toEqual(['cleanup_failure', 'success']);
});

it('accepts only the Engine-confirmed exact-run cancellation fence', async () => {
  const { recover, outcome } = fixture();
  jest
    .mocked(axios.post)
    .mockResolvedValue({ status: 200, data: { status: 'cancelled_before_start', run_id: runId } });
  const receipt = await recover(owner());
  expect(receipt).toMatchObject({
    status: 'cancelled_before_start',
    runId,
    tenantId: 'tenant-1',
    actorId: 'owner-1',
  });
  expect(receipt).not.toHaveProperty('sessionId');
  expect(outcome).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({
      outcome: 'success',
      runCancellation: { runId, status: 'cancelled_before_start' },
    }),
    expect.anything(),
  );
});

it('does not mint a recovery receipt if the Hub cannot persist its successful cleanup outcome', async () => {
  const { recover, provider } = fixture();
  jest.mocked(axios.post).mockResolvedValue(response());
  jest.spyOn(provider.port, 'recordOutcome').mockRejectedValueOnce(new Error('store unavailable'));

  await expect(recover(owner())).rejects.toThrow('store unavailable');
});

it('rejects a receipt for another run', async () => {
  const { recover, outcome } = fixture();
  jest
    .mocked(axios.post)
    .mockResolvedValue({ ...response(), data: { ...response().data, run_id: requestId } });
  await expect(recover(owner())).rejects.toMatchObject({ code: 'BROWSER_CLEANUP_UNVERIFIED' });
  expect(outcome).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ outcome: 'cleanup_failure' }),
    expect.anything(),
  );
});

it('never treats a still-active persistent session response as completed cleanup', async () => {
  const { recover, outcome } = fixture();
  jest.mocked(axios.post).mockResolvedValue({
    status: 200,
    data: { status: 'active', run_id: runId, session_id: response().data.session_id },
  });
  await expect(recover(owner())).rejects.toMatchObject({ code: 'BROWSER_CLEANUP_UNVERIFIED' });
  expect(outcome).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ outcome: 'cleanup_failure' }),
    expect.anything(),
  );
});

it.each([{ actorId: '' }, { tenantId: '' }, { runId: 'untrusted/path' }])(
  'rejects missing or invalid authenticated scope %j',
  async (scope) => {
    const { recover } = fixture();
    await expect(recover({ ...owner(), ...scope })).rejects.toThrow('CAPABILITY_CONTEXT_REQUIRED');
    expect(axios.post).not.toHaveBeenCalled();
  },
);

it('rejects source configuration drift before issuing or sending cleanup', async () => {
  const { composition, config, source } = fixture();
  const issue = jest.spyOn(composition.port, 'recoverBrowserRunCleanup');
  const recover = createBrowserRunRecovery({
    composition,
    sources: [{ ...source, serverName: 'browser' }],
    resolveServerConfig: async () => ({ ...config, url: 'http://different.example.test/mcp' }),
  });
  await expect(recover(owner())).rejects.toThrow('CAPABILITY_REVISION_MISMATCH');
  expect(issue).not.toHaveBeenCalled();
  expect(axios.post).not.toHaveBeenCalled();
});

it('can clean up a disabled registered source without rediscovery or granting actions', async () => {
  const { recover, provider, source, authorize, outcome } = fixture();
  const discover = jest.spyOn(provider.port, 'listAvailable');
  provider.setSourceEnabled('tenant-1', source.sourceRef, false);
  jest.mocked(axios.post).mockResolvedValue(response());
  await recover(owner());
  expect(discover).not.toHaveBeenCalled();
  expect(authorize).not.toHaveBeenCalled();
  expect(outcome).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.objectContaining({ outcome: 'success' }),
    expect.anything(),
  );
});

it('keeps the verified endpoint snapshot if source config changes while issuing the grant', async () => {
  const { recover, composition, config } = fixture();
  const original = composition.port.recoverBrowserRunCleanup!;
  jest.spyOn(composition.port, 'recoverBrowserRunCleanup').mockImplementation(async (...args) => {
    const issued = await original(...args);
    config.url = 'http://different.example.test/mcp';
    return issued;
  });
  jest.mocked(axios.post).mockResolvedValue(response());
  await recover(owner());
  expect(axios.post).toHaveBeenCalledWith(
    `http://engine.example.test:8325/v1/runs/${runId}/stop`,
    {},
    expect.anything(),
  );
});
