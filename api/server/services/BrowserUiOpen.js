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
const { CacheKeys, resolveMCPAppsPolicy } = require('librechat-data-provider');
const { getMCPManager, getMCPServersRegistry, getFlowStateManager } = require('~/config');
const { getLogStores } = require('~/cache');
const { resolveConfigServers } = require('./MCP');

/** Open a user-owned Browser run through the configured Hub source. */
async function openBrowserUiRun(req, runId, url, signal) {
  const composition = req.app.locals.capabilityHubMCPComposition;
  const user = req.user;
  const runtime = resolveBrowserUiRun({ runId, tenantId: user.tenantId, actorId: user.id });
  const names = composition?.listBrowserServers?.(user.tenantId) ?? [];
  if (!runtime || names.length !== 1 || !composition.browserSchedulerOptions) {
    throw new Error('BROWSER_RUN_UNAVAILABLE');
  }
  const serverName = names[0];
  const manifest = composition.resolveBrowserManifest?.({
    tenantId: user.tenantId,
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
  const cfg = req.config;
  const mcpApps = resolveMCPAppsPolicy(
    cfg?.mcpSettings?.apps,
    undefined,
    cfg?.mcpAppSandbox?.maxPersistedAppBytes,
    cfg?.mcpAppSandbox?.maxAdmissionRequestsPerMinute,
    cfg?.mcpAppSandbox?.url,
    cfg?.mcpAppSandbox?.maxActiveViews,
    cfg?.mcpAppSandbox?.maxActionPreviewChars,
    cfg?.mcpAppSandbox?.operationLimits,
  );
  const flowManager = getFlowStateManager(getLogStores(CacheKeys.FLOWS));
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
        user,
        mcpApps,
        options: composition.browserSchedulerOptions,
        cleanupSignal: composition.createCleanupSignal,
        failJob: async () => {
          closeBrowserUiRun({ runId, tenantId: user.tenantId, actorId: user.id });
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
          await manager.callTool({
            user,
            serverName,
            serverConfig,
            toolName: name,
            toolArguments,
            flowManager,
            provider: 'openai',
            mcpApps,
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
  if (!sessionId) {
    const opened = await invoke('browser_open', { task_id: randomUUID() });
    if (opened?.isError) throw new Error('BROWSER_RUN_UNAVAILABLE');
    sessionId = runtime.getActiveViewerSession()?.sessionId;
  }
  if (!sessionId) throw new Error('BROWSER_RUN_UNAVAILABLE');
  const navigated = await invoke('browser_act', {
    session_id: sessionId,
    action_id: randomUUID(),
    action: { kind: 'navigate', url },
  });
  if (navigated?.isError) throw new Error('BROWSER_RUN_UNAVAILABLE');
}

module.exports = { openBrowserUiRun };
