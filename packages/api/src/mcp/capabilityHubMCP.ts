import { Constants, normalizeServerName, stripServerNamePrefixes } from 'librechat-data-provider';
import type { JsonSchemaType } from '@librechat/data-schemas';
import type {
  CapabilityHubBrowserManifest,
  CapabilityHubBrowserManifestResolver,
  CapabilityHubMCPRuntime,
} from './capabilityHubRuntime';
import type { CapabilityBinding, VerifiedBrowserProjectScope } from './capabilityHub';
import type { LCAvailableTools, ParsedServerConfig } from '~/mcp/types';
import {
  CAPABILITY_HUB_BROWSER_OPERATIONS,
  constrainCapabilityToolSchema,
  selectCapabilityHubBinding,
  isCapabilityHubBrowserConfig,
} from './capabilityHubRuntime';
import { createBrowserLifecycleStop, createBrowserRunLifecycleStop } from './browserLifecycleStop';
import { normalizeJsonSchema, resolveJsonSchemaRefs } from './zod';
import { CapabilityHubError } from './capabilityHub';
import { isMCPDomainAllowed } from '~/auth/domain';

export type CapabilityHubMCPToolSelection = {
  binding: CapabilityBinding;
  bindings: CapabilityBinding[];
  parameters: Record<string, unknown>;
};

export function isCapabilityHubMCPToolOperation(operation: string): boolean {
  return CAPABILITY_HUB_BROWSER_OPERATIONS.has(operation);
}

/** Add registered Browser sources as ordinary server expansions for a trusted run. */
export function addCapabilityHubBrowserTools(input: {
  tools?: string[];
  runId?: string;
  tenantId?: string;
  listServers?: (tenantId: string) => string[];
}): string[] | undefined {
  if (!input.runId || !input.tenantId || !input.listServers) return input.tools;
  const existing = input.tools ?? [];
  const additions = input
    .listServers(input.tenantId)
    .map((serverName) => `${Constants.mcp_all}${Constants.mcp_delimiter}${serverName}`);
  return [...new Set([...existing, ...additions])];
}

/** Build a run-local catalog; never publish Hub-filtered tools into a shared cache. */
export async function buildCapabilityHubBrowserCatalog(input: {
  runtime: CapabilityHubMCPRuntime;
  serverName: string;
  serverConfig: ParsedServerConfig;
  manifest: CapabilityHubBrowserManifest;
}): Promise<LCAvailableTools> {
  if (
    !input.manifest ||
    typeof input.manifest.sourceRevision !== 'string' ||
    !input.manifest.sourceRevision.trim() ||
    !Array.isArray(input.manifest.tools)
  ) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  const names = new Set<string>();
  for (const tool of input.manifest.tools) {
    if (
      !tool ||
      typeof tool.name !== 'string' ||
      !tool.name.trim() ||
      names.has(tool.name) ||
      typeof tool.description !== 'string' ||
      !tool.inputSchema ||
      typeof tool.inputSchema !== 'object' ||
      Array.isArray(tool.inputSchema)
    ) {
      throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
    names.add(tool.name);
  }
  const normalizedServer = normalizeServerName(input.serverName);
  const normalizedNames = stripServerNamePrefixes(
    input.manifest.tools.map((tool) => tool.name),
    normalizedServer,
  );
  const result: LCAvailableTools = {};
  for (const tool of input.manifest.tools) {
    if (!isCapabilityHubMCPToolOperation(tool.name)) continue;
    const selected = await resolveCapabilityHubMCPTool({
      runtime: input.runtime,
      serverName: input.serverName,
      serverConfig: input.serverConfig,
      operation: tool.name,
      parameters: tool.inputSchema,
    });
    if (!selected) continue;
    if (selected.binding.sourceRevision !== input.manifest.sourceRevision) {
      throw new CapabilityHubError('CAPABILITY_REVISION_MISMATCH');
    }
    const shortName = normalizedNames.get(tool.name) ?? tool.name;
    const name = `${shortName}${Constants.mcp_delimiter}${normalizedServer}`;
    if (result[name]) throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    const active =
      input.runtime.browserRunSource === 'browser_ui'
        ? input.runtime.getActiveViewerSession()
        : undefined;
    const sessionContext =
      active?.sourceRef === selected.binding.sourceRef
        ? `\nCurrent authenticated browser session_id: ${active.sessionId}. Use this current ID for this browser, not IDs from old conversation history. browser_open resolves this same session without creating another.`
        : '';
    result[name] = {
      type: 'function',
      ...(shortName !== tool.name && { serverToolName: tool.name }),
      function: {
        name,
        description: tool.description + sessionContext,
        parameters: normalizeJsonSchema(
          resolveJsonSchemaRefs(selected.parameters),
        ) as JsonSchemaType,
      },
    };
  }
  return result;
}

/** Keep registered Browser discovery on its pinned run-local manifest. */
export function withCapabilityHubBrowserCatalog(input: {
  runtime?: CapabilityHubMCPRuntime;
  resolveManifest?: CapabilityHubBrowserManifestResolver;
  tenantId?: string;
  getServerConfig: (userId: string, serverName: string) => Promise<ParsedServerConfig | undefined>;
  resolveAllowlists: (
    userId: string,
  ) => Promise<{ allowedDomains?: string[] | null; allowedAddresses?: string[] | null }>;
  capture: (serverName: string, config: ParsedServerConfig) => void;
  remember: (serverName: string, tools: LCAvailableTools) => void;
  fallback: (userId: string, serverName: string) => Promise<LCAvailableTools | null>;
}): (userId: string, serverName: string) => Promise<LCAvailableTools | null> {
  return async (userId, serverName) => {
    const resolved = input.resolveManifest?.({ tenantId: input.tenantId, serverName });
    if (!resolved?.managed) return input.fallback(userId, serverName);
    if (!input.runtime || !resolved.manifest) return null;
    const serverConfig = await input.getServerConfig(userId, serverName);
    if (!serverConfig || !isCapabilityHubBrowserConfig(serverConfig)) return null;
    const { allowedDomains, allowedAddresses } = await input.resolveAllowlists(userId);
    if (!(await isMCPDomainAllowed(serverConfig, allowedDomains, allowedAddresses))) return null;
    input.capture(serverName, serverConfig);
    const catalog = await buildCapabilityHubBrowserCatalog({
      runtime: input.runtime,
      serverName,
      serverConfig,
      manifest: resolved.manifest,
    });
    input.remember(serverName, catalog);
    return Object.keys(catalog).length ? catalog : null;
  };
}

/** Managed Browser sources never use generic shared or credential-less discovery. */
export async function reconnectUnlessHubBrowser<T>(input: {
  resolveManifest?: CapabilityHubBrowserManifestResolver;
  tenantId?: string;
  serverName: string;
  reconnect: () => Promise<T | null>;
}): Promise<T | null> {
  if (
    input.resolveManifest?.({ tenantId: input.tenantId, serverName: input.serverName })?.managed
  ) {
    return null;
  }
  return input.reconnect();
}

/** An old OAuth flow must not reconnect a source now managed by Capability Hub. */
export function excludeHubBrowserServers(input: {
  serverNames: Iterable<string>;
  tenantId?: string;
  resolveManifest?: CapabilityHubBrowserManifestResolver;
}): string[] {
  return [...input.serverNames].filter(
    (serverName) => !input.resolveManifest?.({ tenantId: input.tenantId, serverName })?.managed,
  );
}

/** Resolve one model-visible Browser tool using the current run's Hub snapshot. */
export async function resolveCapabilityHubMCPTool(input: {
  runtime?: CapabilityHubMCPRuntime;
  serverName?: string;
  serverConfig?: ParsedServerConfig;
  operation: string;
  parameters?: unknown;
}): Promise<CapabilityHubMCPToolSelection | undefined> {
  if (!isCapabilityHubMCPToolOperation(input.operation)) {
    return undefined;
  }
  if (!input.runtime || !input.serverName || !input.serverConfig) {
    return undefined;
  }

  let bindings: CapabilityBinding[];
  try {
    bindings = await input.runtime.discover(input.serverName, input.serverConfig, [
      ...CAPABILITY_HUB_BROWSER_OPERATIONS,
    ]);
  } catch (error) {
    if (error instanceof CapabilityHubError && error.code === 'CAPABILITY_NOT_REGISTERED') {
      return undefined;
    }
    throw error;
  }
  const binding = selectCapabilityHubBinding(bindings, input.operation);
  const closeBinding = selectCapabilityHubBinding(bindings, 'browser_close');
  if (!binding || !closeBinding) {
    return undefined;
  }
  if (closeBinding.sourceRef !== binding.sourceRef) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  return {
    binding,
    bindings,
    parameters: constrainCapabilityToolSchema(input.operation, input.parameters, binding),
  };
}

export type CapabilityHubMCPDispatch = (input: {
  operation: string;
  arguments: unknown;
  signal?: AbortSignal;
  capabilityGrant?: string;
  cleanup?: boolean;
}) => Promise<unknown>;

type BrowserDispatchScheduler = {
  withCurrent: <T>(
    operation: (
      connection: Awaited<ReturnType<CapabilityHubMCPRuntime['getBrowserConnection']>>,
    ) => Promise<T>,
  ) => Promise<T>;
  withCurrentForCleanup: <T>(
    operation: (
      connection: Awaited<ReturnType<CapabilityHubMCPRuntime['getBrowserConnection']>>,
    ) => Promise<T>,
  ) => Promise<T>;
};

/** Bind Browser dispatches and cleanup to a connection owned by this exact run. */
export function createCapabilityHubBrowserDispatch(input: {
  runtime: CapabilityHubMCPRuntime;
  serverName: string;
  serverConfig: ParsedServerConfig;
  binding: CapabilityBinding;
  runId: string;
  scheduler?: BrowserDispatchScheduler;
  getScheduler?: () => Promise<BrowserDispatchScheduler>;
  dispatch: (
    input: Parameters<CapabilityHubMCPDispatch>[0] & {
      browserTransport: Awaited<ReturnType<CapabilityHubMCPRuntime['getBrowserConnection']>>;
    },
  ) => Promise<unknown>;
}): CapabilityHubMCPDispatch {
  let browserTransport:
    | Awaited<ReturnType<CapabilityHubMCPRuntime['getBrowserConnection']>>
    | undefined;
  return async (request) => {
    const scheduler = input.getScheduler ? await input.getScheduler() : input.scheduler;
    if (scheduler) {
      const invoke = (
        browserTransport: Awaited<ReturnType<CapabilityHubMCPRuntime['getBrowserConnection']>>,
      ) => input.dispatch({ ...request, browserTransport });
      return request.cleanup
        ? scheduler.withCurrentForCleanup(invoke)
        : scheduler.withCurrent(invoke);
    }
    browserTransport ??= await input.runtime.getBrowserConnection({
      serverName: input.serverName,
      config: input.serverConfig,
      binding: input.binding,
      runId: input.runId,
    });
    return input.dispatch({ ...request, browserTransport });
  };
}

/** Authorize and audit one Browser MCP dispatch; source transport stays caller-injected. */
export async function callCapabilityHubMCPTool(input: {
  runtime: CapabilityHubMCPRuntime;
  serverName: string;
  serverConfig: ParsedServerConfig;
  operation: string;
  arguments: unknown;
  runId?: string;
  signal?: AbortSignal;
  binding: CapabilityBinding;
  bindings: readonly CapabilityBinding[];
  dispatch: CapabilityHubMCPDispatch;
  lifecyclePolicy?: { allowedDomains?: string[] | null; allowedAddresses?: string[] | null };
  projectAuthorization?: VerifiedBrowserProjectScope;
}): Promise<unknown> {
  if (input.operation === 'browser_close' && input.runtime.browserRunSource === 'browser_ui') {
    return input.runtime.trackBrowserClose(() => callCapabilityHubMCPToolOnce(input));
  }
  return callCapabilityHubMCPToolOnce(input);
}

async function callCapabilityHubMCPToolOnce(
  input: Parameters<typeof callCapabilityHubMCPTool>[0],
): Promise<unknown> {
  let parsedArguments: Record<string, unknown>;
  try {
    const raw = typeof input.arguments === 'string' ? JSON.parse(input.arguments) : input.arguments;
    if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
    }
    parsedArguments = raw as Record<string, unknown>;
  } catch (error) {
    const safeCode =
      error instanceof CapabilityHubError ? error.code : 'CAPABILITY_ACTION_UNMAPPED';
    await input.runtime.recordOutcome({
      sourceRef: input.binding.sourceRef,
      capabilityId: input.binding.id,
      action: input.operation,
      decision: 'deny',
      outcome: 'failure',
      safeCode,
    });
    if (error instanceof CapabilityHubError) {
      throw error;
    }
    throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
  }

  if (input.operation === 'browser_open' && input.runtime.browserRunSource === 'browser_ui') {
    const existing = input.runtime.getActiveViewerSession();
    if (existing?.sourceRef === input.binding.sourceRef) {
      const statusBinding = selectCapabilityHubBinding(input.bindings, 'browser_status');
      if (statusBinding?.sourceRef !== existing.sourceRef) {
        throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
      }
      return callCapabilityHubMCPTool({
        ...input,
        operation: 'browser_status',
        arguments: { session_id: existing.sessionId },
        binding: statusBinding,
      });
    }
  }

  let actionKind: string | undefined;
  if (input.operation === 'browser_act') {
    const kind = (parsedArguments.action as Record<string, unknown> | undefined)?.kind;
    actionKind = typeof kind === 'string' ? kind : undefined;
  } else if (input.operation === 'browser_control') {
    const command = parsedArguments.command;
    actionKind = typeof command === 'string' ? command : undefined;
  }
  const sessionId = parsedArguments.session_id;
  const isOpen = input.operation === 'browser_open';
  if (isOpen) {
    try {
      input.runtime.reserveOpenSession(input.binding);
    } catch (error) {
      const safeCode =
        error instanceof CapabilityHubError ? error.code : 'CAPABILITY_CONTEXT_REQUIRED';
      await input.runtime.recordOutcome({
        sourceRef: input.binding.sourceRef,
        capabilityId: input.binding.id,
        action: input.operation,
        decision: 'deny',
        outcome: 'failure',
        safeCode,
      });
      throw error;
    }
  }
  let authorization: Awaited<ReturnType<typeof input.runtime.authorize>>;
  try {
    // Browser UI runs are server-owned and survive the generation invoking this tool.
    const runId =
      input.runtime.browserRunSource === 'browser_ui' ? input.runtime.runId : input.runId;
    authorization = await input.runtime.authorize({
      serverName: input.serverName,
      config: input.serverConfig,
      binding: input.binding,
      operation: input.operation,
      ...(runId != null && { runId }),
      ...(input.projectAuthorization && { projectAuthorization: input.projectAuthorization }),
      ...(typeof actionKind === 'string' && { actionKind }),
      ...(typeof sessionId === 'string' && { sessionId }),
      ...(input.signal != null && { signal: input.signal }),
    });
  } catch (error) {
    if (isOpen) {
      input.runtime.releaseOpenSession(input.binding);
    }
    throw error;
  }

  let outcomeRecorded = false;
  const recordAllowedOutcome = async (
    outcome: 'success' | 'failure' | 'cancelled',
    safeCode?: CapabilityHubError['code'],
    openedSessionId?: string,
  ) => {
    outcomeRecorded = true;
    await input.runtime.recordOutcome({
      sourceRef: input.binding.sourceRef,
      ...(authorization.authorizationId != null && {
        authorizationId: authorization.authorizationId,
      }),
      capabilityId: authorization.request.capabilityId,
      action: authorization.request.action,
      decision: 'allow',
      outcome,
      ...(openedSessionId && { openedSessionId }),
      ...(safeCode && { safeCode }),
    });
  };

  try {
    if (isOpen) {
      input.runtime.assertOpenSessionCanDispatch(input.binding);
    }
    const closeBinding = selectCapabilityHubBinding(input.bindings, 'browser_close');
    if (closeBinding) {
      const lifecycleConfig = { ...input.serverConfig };
      const lifecyclePolicy = input.lifecyclePolicy && {
        allowedDomains: input.lifecyclePolicy.allowedDomains?.slice(),
        allowedAddresses: input.lifecyclePolicy.allowedAddresses?.slice(),
      };
      input.runtime.registerCloseSession(input.binding.sourceRef, {
        serverName: input.serverName,
        serverConfig: input.serverConfig,
        binding: closeBinding,
        ...(lifecyclePolicy && {
          renewalPolicy: lifecyclePolicy,
          runLifecycleClose: createBrowserRunLifecycleStop({
            config: lifecycleConfig,
            ...lifecyclePolicy,
            runId: input.runtime.runId,
            diagnosticId: input.runtime.diagnosticId,
          }),
          lifecycleFactory: (sessionId: string) =>
            createBrowserLifecycleStop({
              config: lifecycleConfig,
              ...lifecyclePolicy,
              runId: input.runtime.runId,
              sessionId,
              diagnosticId: input.runtime.diagnosticId,
            }),
        }),
        close: ({ sessionId: cleanupSessionId, cleanupGrant, signal }) =>
          input.dispatch({
            operation: 'browser_close',
            arguments: { session_id: cleanupSessionId },
            signal,
            capabilityGrant: cleanupGrant,
            cleanup: true,
          }),
      });
    }

    const result = await input.dispatch({
      operation: input.operation,
      arguments: parsedArguments,
      signal: input.signal,
      capabilityGrant: authorization.grant,
    });
    const isError =
      result != null &&
      typeof result === 'object' &&
      'isError' in result &&
      result.isError === true;
    if (input.operation === 'browser_open') {
      if (isError) {
        input.runtime.releaseOpenSession(input.binding);
        await recordAllowedOutcome('failure');
      } else {
        const openedSessionId = input.runtime.bindOpenedSession(input.binding, result);
        await recordAllowedOutcome('success', undefined, openedSessionId);
        input.runtime.notifyBrowserSessionOpened();
      }
    } else if (input.operation === 'browser_close') {
      outcomeRecorded = true;
      await input.runtime.completeClose(input.binding, result, authorization.authorizationId);
    } else {
      await recordAllowedOutcome(isError ? 'failure' : 'success');
    }
    return result;
  } catch (error) {
    if (isOpen) {
      input.runtime.releaseOpenSession(input.binding);
    }
    if (!outcomeRecorded) {
      const safeCode = error instanceof CapabilityHubError ? error.code : undefined;
      const cancelled = input.signal?.aborted === true && error === input.signal.reason;
      await recordAllowedOutcome(cancelled ? 'cancelled' : 'failure', safeCode);
    }
    throw error;
  }
}
