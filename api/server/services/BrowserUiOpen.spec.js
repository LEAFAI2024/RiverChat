const {
  resolveBrowserUiRun,
  resolveCapabilityHubMCPTool,
  callCapabilityHubMCPTool,
  createCapabilityHubBrowserDispatch,
  isMCPDomainAllowed,
} = require('@librechat/api');
const { getMCPManager, getMCPServersRegistry } = require('~/config');
const { resolveConfigServers } = require('./MCP');
const { openBrowserUiRun, stopBrowserUiRun } = require('./BrowserUiOpen');

jest.mock('@librechat/data-schemas', () => ({ logger: { error: jest.fn() } }));
jest.mock('@librechat/api', () => ({
  resolveBrowserUiRun: jest.fn(),
  closeBrowserUiRun: jest.fn(),
  resolveCapabilityHubMCPTool: jest.fn(),
  callCapabilityHubMCPTool: jest.fn(),
  createCapabilityHubBrowserDispatch: jest.fn(),
  getOrCreateCoordinatedBrowserScheduler: jest.fn(),
  isMCPDomainAllowed: jest.fn(),
}));
jest.mock('librechat-data-provider', () => ({
  CacheKeys: { FLOWS: 'flows' },
  resolveMCPAppsPolicy: jest.fn(),
}));
jest.mock('~/config', () => ({
  getMCPManager: jest.fn(),
  getMCPServersRegistry: jest.fn(),
  getFlowStateManager: jest.fn(),
}));
jest.mock('~/cache', () => ({ getLogStores: jest.fn() }));
jest.mock('./MCP', () => ({ resolveConfigServers: jest.fn() }));

describe('openBrowserUiRun', () => {
  const runId = 'browser-run';
  const sessionId = 'browser-session';
  const url = 'https://example.com/start';
  const binding = { sourceRef: 'registered-browser', sourceRevision: 'revision-1' };
  const serverConfig = { type: 'streamable-http', url: 'https://browser.example.com/mcp' };
  const openSchema = { type: 'object', required: ['task_id'] };
  const actSchema = { type: 'object', required: ['session_id', 'action_id', 'action'] };
  const manifest = {
    sourceRevision: binding.sourceRevision,
    tools: [
      { name: 'browser_open', inputSchema: openSchema },
      { name: 'browser_act', inputSchema: actSchema },
    ],
  };
  const browserTransport = { id: 'run-scoped-transport' };
  const callTool = jest.fn();
  const getServerConfig = jest.fn();
  let activeSession;
  let req;
  let signal;

  beforeEach(() => {
    jest.resetAllMocks();
    activeSession = undefined;
    signal = new AbortController().signal;
    req = {
      user: { id: 'browser-user', tenantId: 'browser-tenant' },
      config: { mcpSettings: { allowedDomains: ['browser.example.com'], allowedAddresses: [] } },
      app: {
        locals: {
          capabilityHubMCPComposition: {
            listBrowserServers: jest.fn(() => ['browser']),
            resolveBrowserManifest: jest.fn(() => ({ manifest })),
            browserSchedulerOptions: {},
          },
        },
      },
    };
    resolveBrowserUiRun.mockReturnValue({ getActiveViewerSession: () => activeSession });
    resolveConfigServers.mockResolvedValue({ browser: serverConfig });
    getServerConfig.mockResolvedValue(serverConfig);
    getMCPServersRegistry.mockReturnValue({ getServerConfig });
    getMCPManager.mockReturnValue({ callTool });
    isMCPDomainAllowed.mockResolvedValue(true);
    resolveCapabilityHubMCPTool.mockResolvedValue({ binding, bindings: [binding] });
    createCapabilityHubBrowserDispatch.mockImplementation(({ dispatch }) => dispatch);
    callCapabilityHubMCPTool.mockImplementation(
      async ({ operation, arguments: args, signal, dispatch }) => {
        const result = await dispatch({
          operation,
          arguments: args,
          signal,
          browserTransport,
          capabilityGrant: `grant-for-${operation}`,
        });
        if (
          operation === 'browser_open' &&
          !result.isError &&
          result.structuredContent?.session_id
        ) {
          activeSession = { sessionId: result.structuredContent.session_id };
        }
        return result;
      },
    );
    callTool.mockImplementation(async ({ toolName, onBrowserToolResult }) => {
      onBrowserToolResult(
        toolName === 'browser_open'
          ? { structuredContent: { session_id: sessionId } }
          : { isError: false },
      );
      return ['formatted model output'];
    });
  });

  it('opens for the authenticated owner and navigates the exact session created by Browser', async () => {
    await expect(openBrowserUiRun(req, runId, url, signal)).resolves.toBeUndefined();
    expect(resolveBrowserUiRun).toHaveBeenCalledWith({
      runId,
      tenantId: req.user.tenantId,
      actorId: req.user.id,
    });
    expect(getServerConfig).toHaveBeenCalledWith('browser', req.user.id, { browser: serverConfig });
    expect(resolveCapabilityHubMCPTool).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        operation: 'browser_open',
        parameters: openSchema,
      }),
    );
    expect(resolveCapabilityHubMCPTool).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        operation: 'browser_act',
        parameters: actSchema,
      }),
    );
    expect(callTool).toHaveBeenCalledTimes(2);
    expect(callTool).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        toolName: 'browser_open',
        toolArguments: { task_id: expect.any(String) },
        capabilityGrant: 'grant-for-browser_open',
        browserTransport,
      }),
    );
    expect(callTool).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        toolName: 'browser_act',
        toolArguments: {
          session_id: sessionId,
          action_id: expect.any(String),
          action: { kind: 'navigate', url },
        },
        capabilityGrant: 'grant-for-browser_act',
        browserTransport,
        options: { signal },
      }),
    );
  });

  it('navigates a second URL in the same session without opening another session', async () => {
    await openBrowserUiRun(req, runId, url, signal);
    const nextUrl = 'https://example.com/next';
    await expect(openBrowserUiRun(req, runId, nextUrl, signal)).resolves.toBeUndefined();

    expect(callTool.mock.calls.map(([call]) => call.toolName)).toEqual([
      'browser_open',
      'browser_act',
      'browser_act',
    ]);
    expect(callTool).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        toolArguments: {
          session_id: sessionId,
          action_id: expect.any(String),
          action: { kind: 'navigate', url: nextUrl },
        },
        browserTransport,
      }),
    );
  });

  it.each(['browser_open', 'browser_act'])('reports a raw %s tool failure', async (failedTool) => {
    callTool.mockImplementation(async ({ toolName, onBrowserToolResult }) => {
      onBrowserToolResult(
        toolName === failedTool
          ? { isError: true }
          : { structuredContent: { session_id: sessionId } },
      );
      return ['formatted model output'];
    });
    await expect(openBrowserUiRun(req, runId, url, signal)).rejects.toThrow(
      'BROWSER_RUN_UNAVAILABLE',
    );
    expect(callTool).toHaveBeenCalledTimes(failedTool === 'browser_open' ? 1 : 2);
  });

  it('does not navigate when Browser does not bind a session', async () => {
    callTool.mockImplementation(async ({ onBrowserToolResult }) => {
      onBrowserToolResult({ isError: false });
      return ['formatted model output'];
    });
    await expect(openBrowserUiRun(req, runId, url, signal)).rejects.toThrow(
      'BROWSER_RUN_UNAVAILABLE',
    );
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it('does not claim an unconfirmed browser was stopped without its session identity', async () => {
    await expect(stopBrowserUiRun(req, runId, signal)).rejects.toThrow(
      'BROWSER_OPEN_RESULT_UNCONFIRMED',
    );
    expect(callTool).not.toHaveBeenCalled();
  });

  it('rejects a source revision that does not match the registered manifest before dispatch', async () => {
    resolveCapabilityHubMCPTool.mockResolvedValue({
      binding: { ...binding, sourceRevision: 'wrong' },
    });
    await expect(openBrowserUiRun(req, runId, url, signal)).rejects.toThrow(
      'BROWSER_RUN_UNAVAILABLE',
    );
    expect(callCapabilityHubMCPTool).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
  });

  it('rejects an MCP endpoint outside the configured allowlist before dispatch', async () => {
    isMCPDomainAllowed.mockResolvedValue(false);
    await expect(openBrowserUiRun(req, runId, url, signal)).rejects.toThrow(
      'BROWSER_RUN_UNAVAILABLE',
    );
    expect(isMCPDomainAllowed).toHaveBeenCalledWith(serverConfig, ['browser.example.com'], []);
    expect(resolveCapabilityHubMCPTool).not.toHaveBeenCalled();
    expect(callTool).not.toHaveBeenCalled();
  });
});
