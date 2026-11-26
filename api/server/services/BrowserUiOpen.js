const { randomUUID } = require('node:crypto');
const { logger } = require('@librechat/data-schemas');
const {
  resolveBrowserUiRun,
  closeBrowserUiRun,
  resolveCapabilityHubMCPTool,
  callCapabilityHubMCPTool,
  createCapabilityHubBrowserDispatch,
  getOrCreateCoordinatedBrowserScheduler,
  isMCPDomainAllowed,
} = require('@librechat/api');
const { CacheKeys } = require('librechat-data-provider');
const { getMCPManager, getMCPServersRegistry, getFlowStateManager } = require('~/config');
const { getLogStores } = require('~/cache');
const { resolveConfigServers } = require('./MCP');

/** Open a user-owned Browser run through the configured Hub source. */
async function executeBrowserUiOperation(req, runId, signal, { url, close = false }, trustedTenantId) {
  const composition = req.app.locals.capabilityHubMCPComposition;
  const user = req.user;
  const tenantId = trustedTenantId ?? user.tenantId;
  if (!tenantId) throw new Error('BROWSER_RUN_UNAVAILABLE');
  const browserUser = { ...user, tenantId };
  const runtime = resolveBrowserUiRun({
    runId,
    tenantId,
    actorId: user.id,
    allowClosing: close,
  });
  const names = composition?.listBrowserServers?.(tenantId) ?? [];
  if (!runtime || names.length !== 1 || !composition.browserSchedulerOptions) {
    throw new Error('BROWSER_RUN_UNAVAILABLE');
  }
  const serverName = names[0];
  const manifest = composition.resolveBrowserManifest?.({
    tenantId,
    serverName,
  })?.manifest;
  const configServers = await resolveConfigServers(req);
  const serverConfig = await getMCPServersRegistry().getServerConfig(
    serverName,
    user.id,
    configServers,
  );
  if (
    !manifest ||
    !serverConfig ||
    !(await isMCPDomainAllowed(
      serverConfig,
      req.config?.mcpSettings?.allowedDomains,
      req.config?.mcpSettings?.allowedAddresses,
    ))
  )
    throw new Error('BROWSER_RUN_UNAVAILABLE');
  const manager = getMCPManager();
  const flowManager = getFlowStateManager(getLogStores(CacheKeys.FLOWS));
  let openingDispatched = false;
  const invoke = async (operation, args) => {
    const schema = manifest.tools.find((tool) => tool.name === operation)?.inputSchema;
    const selected = await resolveCapabilityHubMCPTool({
      runtime,
      serverName,
      serverConfig,
      operation,
      parameters: schema,
    });
    if (!selected || selected.binding.sourceRevision !== manifest.sourceRevision)
      throw new Error('BROWSER_RUN_UNAVAILABLE');
    const getScheduler = () =>
      getOrCreateCoordinatedBrowserScheduler({
        runtime,
        manager,
        serverName,
        serverConfig,
        binding: selected.binding,
        user: browserUser,
        options: composition.browserSchedulerOptions,
        cleanupSignal: composition.createCleanupSignal,
        failJob: async () => {
          closeBrowserUiRun({ runId, tenantId, actorId: user.id });
        },
        reportFailure: () => logger.error('[Browser] Run cleanup failed'),
        closeForSuspend: async () => {
          throw new Error('CAPABILITY_CLEANUP_FAILED');
        },
      });
    return callCapabilityHubMCPTool({
      runtime,
      serverName,
      serverConfig,
      operation,
      arguments: args,
      runId,
      signal,
      binding: selected.binding,
      bindings: selected.bindings,
      lifecyclePolicy: {
        allowedDomains: req.config?.mcpSettings?.allowedDomains,
        allowedAddresses: req.config?.mcpSettings?.allowedAddresses,
      },
      dispatch: createCapabilityHubBrowserDispatch({
        runtime,
        serverName,
        serverConfig,
        binding: selected.binding,
        runId,
        getScheduler,
        dispatch: async ({
          operation: name,
          arguments: toolArguments,
          signal: callSignal,
          capabilityGrant,
          browserTransport,
        }) => {
          let raw;
          if (name === 'browser_open') openingDispatched = true;
          await manager.callTool({
            user: browserUser,
            serverName,
            serverConfig,
            toolName: name,
            toolArguments,
            flowManager,
            provider: 'openai',
            options: { signal: callSignal },
            capabilityGrant,
            browserTransport,
            onBrowserToolResult: (value) => {
              raw = value;
            },
          });
          if (!raw) throw new Error('BROWSER_RUN_UNAVAILABLE');
          return raw;
        },
      }),
    });
  };
  let sessionId = runtime.getActiveViewerSession()?.sessionId;
  if (close) {
    if (sessionId) await invoke('browser_close', { session_id: sessionId });
    return;
  }
  if (!sessionId) {
    let opened;
    try {
      opened = await invoke('browser_open', { task_id: runId });
    } catch (error) {
      signal.throwIfAborted();
      if (!openingDispatched) throw error;
      throw new Error('BROWSER_OPEN_RESULT_UNCONFIRMED');
    }
    if (opened?.isError) throw new Error('BROWSER_RUN_UNAVAILABLE');
    sessionId = runtime.getActiveViewerSession()?.sessionId;
  }
  if (!sessionId) throw new Error('BROWSER_RUN_UNAVAILABLE');
  if (url === undefined) return;
  const navigated = await invoke('browser_act', {
    session_id: sessionId,
    action_id: randomUUID(),
    action: { kind: 'navigate', url },
  });
  if (navigated?.isError) throw new Error('BROWSER_RUN_UNAVAILABLE');
}

const openBrowserUiRun = (req, runId, url, signal, tenantId) =>
  executeBrowserUiOperation(req, runId, signal, { url }, tenantId);

const stopBrowserUiRun = (req, runId, signal, tenantId) =>
  executeBrowserUiOperation(req, runId, signal, { close: true }, tenantId);

module.exports = { openBrowserUiRun, stopBrowserUiRun };
