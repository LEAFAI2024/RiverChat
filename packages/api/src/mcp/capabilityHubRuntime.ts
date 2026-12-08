import { randomUUID } from 'node:crypto';
import type {
  CapabilityAuthorizationRequest,
  CapabilityBinding,
  CapabilityCleanupEvidence,
  CapabilityErrorCode,
  CapabilityExecutionContext,
  CapabilityExecutionControl,
  VerifiedBrowserProjectScope,
  CapabilityHubPort,
  CapabilityHubSourceRevisionResolver,
  CapabilityOutcome,
  CapabilityRunEndReason,
  CapabilitySourceIdentity,
} from './capabilityHub';
import type { BrowserTransportSchedulerOptions } from './browserTransportScheduler';
import type { BrowserRunCleanupRecoveryReceipt } from './browserRunRecoveryReceipt';
import type { MCPRequestHeaderResolver, ParsedServerConfig } from '~/mcp/types';
import type { MCPRequestContext } from './request';
import {
  CapabilityHubError,
  assertCapabilityBindingSource,
  authorizeCapabilityInvocation,
  browserViewerTicketCapability,
  createCapabilitySourceIdentity,
  resolveCapabilityAuthorizationRequest,
} from './capabilityHub';
import {
  hasBrowserViewerRuntime,
  registerBrowserViewerRuntime,
  resolveBrowserViewerRuntime,
} from './viewerRegistry';
import { isCapabilityHubJobSealed, registerCapabilityHubJobCleanup } from './lifecycle';
import { isBrowserRunCleanupRecoveryReceipt } from './browserRunRecoveryReceipt';
import { createMCPRequestContext, quiesceMCPRequestContext } from './request';
import { hasRuntimeContextPlaceholders } from './utils';
import { awaitOboOperation } from './oauth/obo';

/** Browser operations are Hub managed; an absent or mismatched binding hides them. */
export const CAPABILITY_HUB_BROWSER_OPERATIONS: ReadonlySet<string> = new Set([
  'browser_open',
  'browser_status',
  'browser_snapshot',
  'browser_frame',
  'browser_act',
  'browser_control',
  'browser_close',
]);

/** The Browser source receives only the run transport credential, not config credentials. */
export function isCapabilityHubBrowserConfig(config: ParsedServerConfig): boolean {
  return (
    config.source === 'yaml' &&
    config.type === 'streamable-http' &&
    config.startup === false &&
    !config.inspectionFailed &&
    !config.requiresOAuth &&
    !config.oauth &&
    !config.apiKey &&
    !config.obo &&
    !config.headers &&
    !config.requestHeaders &&
    !config.customUserVars &&
    !hasRuntimeContextPlaceholders(config)
  );
}

export function selectCapabilityHubBinding(
  bindings: readonly CapabilityBinding[],
  operation: string,
): CapabilityBinding | undefined {
  const matches = bindings.filter((binding) => binding.operation === operation);
  if (matches.length === 0) {
    return undefined;
  }
  if (matches.length === 1) {
    return matches[0];
  }
  const first = matches[0];
  if (
    matches.some(
      (binding) =>
        binding.sourceRef !== first.sourceRef ||
        binding.sourceRevision !== first.sourceRevision ||
        binding.revision !== first.revision ||
        binding.sourceIdentity.normalizedServerName !== first.sourceIdentity.normalizedServerName ||
        binding.sourceIdentity.serverGeneration !== first.sourceIdentity.serverGeneration,
    )
  ) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  const actionMap: Record<string, string> = {};
  for (const binding of matches) {
    if (binding.actionMap == null) {
      throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
    }
    for (const [action, capabilityId] of Object.entries(binding.actionMap)) {
      if (actionMap[action] != null && actionMap[action] !== capabilityId) {
        throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
      }
      actionMap[action] = capabilityId;
    }
  }
  return { ...first, actionMap };
}

/** Restricts model-visible Browser action schemas to actions approved by the Hub. */
export function constrainCapabilityToolSchema(
  operation: string,
  schema: unknown,
  binding: CapabilityBinding,
): Record<string, unknown> {
  if (!isRecord(schema)) {
    throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
  }
  if (operation !== 'browser_act' && operation !== 'browser_control') {
    return schema;
  }
  const allowed = Object.keys(binding.actionMap ?? {});
  if (allowed.length === 0) {
    throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
  }
  const properties = isRecord(schema.properties) ? schema.properties : undefined;
  if (operation === 'browser_control') {
    const command = properties && isRecord(properties.command) ? properties.command : undefined;
    const enumValues = Array.isArray(command?.enum) ? command.enum : undefined;
    if (!enumValues || !allowed.every((item) => enumValues.includes(item))) {
      throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
    }
    return {
      ...schema,
      properties: {
        ...properties,
        command: { ...command, enum: enumValues.filter((item) => allowed.includes(String(item))) },
      },
    };
  }

  const action = properties && isRecord(properties.action) ? properties.action : undefined;
  let variants: unknown[] | undefined;
  if (Array.isArray(action?.oneOf)) {
    variants = action.oneOf;
  } else if (Array.isArray(action?.anyOf)) {
    variants = action.anyOf;
  }
  if (variants) {
    const mappedKinds = new Set<string>();
    const filtered = variants.filter((variant) => {
      if (!isRecord(variant) || !isRecord(variant.properties)) {
        return false;
      }
      const kind = variant.properties.kind;
      if (!isRecord(kind)) {
        return false;
      }
      const literal = typeof kind.const === 'string' ? kind.const : undefined;
      const enumLiteral =
        Array.isArray(kind.enum) && typeof kind.enum[0] === 'string' ? kind.enum[0] : undefined;
      const value = literal ?? enumLiteral ?? '';
      if (allowed.includes(value)) {
        mappedKinds.add(value);
        return true;
      }
      return false;
    });
    if (filtered.length === 0 || allowed.some((item) => !mappedKinds.has(item))) {
      throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
    }
    if (!action) {
      throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
    }
    const filteredAction = { ...action };
    if (Array.isArray(action.oneOf)) {
      filteredAction.oneOf = filtered;
    } else {
      filteredAction.anyOf = filtered;
    }
    return { ...schema, properties: { ...properties, action: filteredAction } };
  }
  const actionProperties = action && isRecord(action.properties) ? action.properties : undefined;
  const kind =
    actionProperties && isRecord(actionProperties.kind) ? actionProperties.kind : undefined;
  const enumValues = Array.isArray(kind?.enum) ? kind.enum : undefined;
  if (!enumValues || !allowed.every((item) => enumValues.includes(item))) {
    throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
  }
  return {
    ...schema,
    properties: {
      ...properties,
      action: {
        ...action,
        properties: {
          ...actionProperties,
          kind: { ...kind, enum: enumValues.filter((item) => allowed.includes(String(item))) },
        },
      },
    },
  };
}

export type CapabilityHubBrowserManifest = {
  sourceRevision: string;
  tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
};

export type CapabilityHubBrowserManifestResolver = (input: {
  tenantId?: string;
  serverName: string;
}) => { managed: true; manifest?: CapabilityHubBrowserManifest } | undefined;

export type CapabilityHubMCPRuntimeOptions = {
  port: CapabilityHubPort;
  context: CapabilityExecutionContext;
  control: CapabilityExecutionControl;
  resolveSourceRevision: CapabilityHubSourceRevisionResolver;
  authorizeBrowserProject?: (operation: string) => Promise<boolean>;
};

export type CreateCapabilityHubMCPRuntimeInput = {
  port?: CapabilityHubPort;
  resolveSourceRevision?: CapabilityHubSourceRevisionResolver;
  actorKind: CapabilityExecutionContext['actor']['kind'];
  source: CapabilityExecutionContext['source'];
  requestId?: string;
  tenantId?: string;
  actorId?: string;
  runId?: string;
  conversationId?: string;
  projectId?: string;
  sessionLifetime?: CapabilityExecutionContext['sessionLifetime'];
  agentId?: string;
  signal?: AbortSignal;
  deadlineAt?: string;
  authorizeBrowserProject?: (operation: string) => Promise<boolean>;
};

export type CapabilityHubRequestLocals = {
  capabilityHubPort?: CapabilityHubPort;
  capabilityHubSourceRevisionResolver?: CapabilityHubSourceRevisionResolver;
  capabilityHubCleanupSignalFactory?: (reason: CapabilityRunEndReason) => AbortSignal;
  capabilityHubMCPRuns?: Map<string, CapabilityHubMCPRuntime>;
  capabilityHubBrowserManifestResolver?: CapabilityHubBrowserManifestResolver;
  capabilityHubBrowserServerList?: (tenantId: string) => string[];
  capabilityHubBrowserSchedulerOptions?: BrowserTransportSchedulerOptions;
};

export type CapabilityHubMCPComposition = Readonly<{
  port: CapabilityHubPort;
  resolveSourceRevision: CapabilityHubSourceRevisionResolver;
  createCleanupSignal: (reason: CapabilityRunEndReason) => AbortSignal;
  resolveBrowserManifest?: CapabilityHubBrowserManifestResolver;
  listBrowserServers?: (tenantId: string) => string[];
  browserSchedulerOptions?: BrowserTransportSchedulerOptions;
  recoverBrowserRunCleanup?: BrowserRunCleanupRecovery;
}>;

export type BrowserRunCleanupRecovery = (input: {
  runId: string;
  tenantId: string;
  actorId: string;
  requestId: string;
  signal: AbortSignal;
}) => Promise<BrowserRunCleanupRecoveryReceipt>;

export type CapabilityHubMCPCompositionRequest = {
  app?: { locals?: Record<string, unknown> };
};

export type CapabilityHubMCPCompositionResponse = {
  locals: CapabilityHubRequestLocals;
};

/** Freeze the process-scoped dependency bundle supplied by an approved provider. */
export function createCapabilityHubMCPComposition(input: {
  port: CapabilityHubPort;
  resolveSourceRevision: CapabilityHubSourceRevisionResolver;
  createCleanupSignal: (reason: CapabilityRunEndReason) => AbortSignal;
  resolveBrowserManifest?: CapabilityHubBrowserManifestResolver;
  listBrowserServers?: (tenantId: string) => string[];
  browserSchedulerOptions?: BrowserTransportSchedulerOptions;
  recoverBrowserRunCleanup?: BrowserRunCleanupRecovery;
}): CapabilityHubMCPComposition {
  if (
    !input.port ||
    typeof input.port.beginRun !== 'function' ||
    typeof input.port.listAvailable !== 'function' ||
    typeof input.port.issueBrowserTransport !== 'function' ||
    typeof input.port.issueBrowserViewerTicketGrant !== 'function' ||
    typeof input.port.authorize !== 'function' ||
    typeof input.port.endRun !== 'function' ||
    typeof input.port.recordOutcome !== 'function' ||
    typeof input.resolveSourceRevision !== 'function' ||
    typeof input.createCleanupSignal !== 'function'
  ) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  return Object.freeze({
    port: input.port,
    resolveSourceRevision: input.resolveSourceRevision,
    createCleanupSignal: input.createCleanupSignal,
    ...(input.resolveBrowserManifest && { resolveBrowserManifest: input.resolveBrowserManifest }),
    ...(input.listBrowserServers && { listBrowserServers: input.listBrowserServers }),
    ...(input.recoverBrowserRunCleanup && {
      recoverBrowserRunCleanup: input.recoverBrowserRunCleanup,
    }),
    ...(input.browserSchedulerOptions && {
      browserSchedulerOptions: Object.freeze({ ...input.browserSchedulerOptions }),
    }),
  });
}

/** Copy an approved process bundle into request locals; absent/malformed bundles stay disabled. */
export function capabilityHubMCPCompositionMiddleware(
  request: CapabilityHubMCPCompositionRequest,
  response: CapabilityHubMCPCompositionResponse,
  next: (error?: unknown) => void,
): void {
  const composition = request.app?.locals?.capabilityHubMCPComposition;
  if (
    composition != null &&
    typeof composition === 'object' &&
    'port' in composition &&
    'resolveSourceRevision' in composition &&
    'createCleanupSignal' in composition
  ) {
    const resolved = composition as CapabilityHubMCPComposition;
    if (
      typeof resolved.port?.listAvailable === 'function' &&
      typeof resolved.port.beginRun === 'function' &&
      typeof resolved.port.issueBrowserTransport === 'function' &&
      typeof resolved.port.issueBrowserViewerTicketGrant === 'function' &&
      typeof resolved.port.authorize === 'function' &&
      typeof resolved.port.endRun === 'function' &&
      typeof resolved.port.recordOutcome === 'function' &&
      typeof resolved.resolveSourceRevision === 'function' &&
      typeof resolved.createCleanupSignal === 'function'
    ) {
      response.locals.capabilityHubPort = resolved.port;
      response.locals.capabilityHubSourceRevisionResolver = resolved.resolveSourceRevision;
      response.locals.capabilityHubCleanupSignalFactory = resolved.createCleanupSignal;
      if (resolved.browserSchedulerOptions) {
        response.locals.capabilityHubBrowserSchedulerOptions = resolved.browserSchedulerOptions;
      }
      if (typeof resolved.resolveBrowserManifest === 'function') {
        response.locals.capabilityHubBrowserManifestResolver = resolved.resolveBrowserManifest;
      }
      if (typeof resolved.listBrowserServers === 'function') {
        response.locals.capabilityHubBrowserServerList = resolved.listBrowserServers;
      }
    }
  }
  next();
}

export type CapabilityHubRequestResponse = {
  locals?: CapabilityHubRequestLocals;
  writableFinished?: boolean;
  once?: (event: 'finish' | 'close', listener: () => void) => unknown;
};

/** Request-owned entry point for composing injected Hub dependencies with run cleanup. */
export function getOrCreateCapabilityHubMCPRuntime(input: {
  locals?: CapabilityHubRequestLocals;
  response?: CapabilityHubRequestResponse;
  jobOwned?: boolean;
  requestId?: string;
  tenantId?: string;
  actorId?: string;
  actorKind: CapabilityExecutionContext['actor']['kind'];
  runId?: string;
  source: CapabilityExecutionContext['source'];
  conversationId?: string;
  projectId?: string;
  agentId?: string;
  signal?: AbortSignal;
  authorizeBrowserProject?: (operation: string) => Promise<boolean>;
  onCleanupError?: (code: CapabilityErrorCode) => void;
}): CapabilityHubMCPRuntime | undefined {
  const locals = input.locals;
  if (
    input.jobOwned === true &&
    (!input.signal || input.signal.aborted || isCapabilityHubJobSealed(input.signal))
  ) {
    return undefined;
  }
  if (input.jobOwned && input.signal && input.runId && input.tenantId && input.actorId) {
    const existing = resolveBrowserViewerRuntime({
      runId: input.runId,
      signal: input.signal,
      tenantId: input.tenantId,
      actorId: input.actorId,
    });
    if (existing instanceof CapabilityHubMCPRuntime) {
      return existing;
    }
    if (hasBrowserViewerRuntime(input.runId)) {
      return undefined;
    }
  }
  const port = locals?.capabilityHubPort;
  const resolveSourceRevision = locals?.capabilityHubSourceRevisionResolver;
  const createCleanupSignal = locals?.capabilityHubCleanupSignalFactory;
  if (
    !locals ||
    !port ||
    typeof resolveSourceRevision !== 'function' ||
    typeof createCleanupSignal !== 'function' ||
    (input.source !== 'chat' &&
      input.source !== 'delegated' &&
      input.source !== 'scheduled' &&
      input.source !== 'browser_ui') ||
    typeof input.requestId !== 'string' ||
    !input.requestId.trim() ||
    typeof input.tenantId !== 'string' ||
    !input.tenantId.trim() ||
    typeof input.actorId !== 'string' ||
    !input.actorId.trim() ||
    typeof input.runId !== 'string' ||
    !input.runId.trim()
  ) {
    return undefined;
  }
  let runs = locals.capabilityHubMCPRuns;
  if (!(runs instanceof Map)) {
    runs = new Map();
    locals.capabilityHubMCPRuns = runs;
  }
  const existing = runs.get(input.runId);
  if (existing) {
    return existing;
  }
  const runtime = createCapabilityHubMCPRuntime({
    port,
    resolveSourceRevision,
    requestId: input.requestId,
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorKind: input.actorKind,
    runId: input.runId,
    source: input.source,
    conversationId: input.conversationId,
    agentId: input.agentId,
    signal: input.signal,
    authorizeBrowserProject: input.authorizeBrowserProject,
  });
  if (!runtime) {
    return undefined;
  }
  let finishing: Promise<void> | undefined;
  let unregister = () => {};
  let unregisterViewer = () => {};
  const finish = (reason: CapabilityRunEndReason) => {
    if (finishing) return finishing;
    unregisterViewer();
    const flight = (async () => {
      const cleanupSignal = createCleanupSignal(reason);
      if (
        cleanupSignal == null ||
        typeof cleanupSignal.aborted !== 'boolean' ||
        typeof cleanupSignal.throwIfAborted !== 'function'
      ) {
        throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
      }
      await runtime.endRun(reason, cleanupSignal);
    })()
      .catch((error: unknown) => {
        const code = error instanceof CapabilityHubError ? error.code : 'CAPABILITY_CLEANUP_FAILED';
        input.onCleanupError?.(code);
        throw error;
      })
      .then(
        () => unregister(),
        (error: unknown) => {
          if (finishing === flight) finishing = undefined;
          throw error;
        },
      );
    finishing = flight;
    return flight;
  };
  if (input.jobOwned && input.signal) {
    unregister = registerCapabilityHubJobCleanup(input.signal, finish);
    if (!finishing) unregisterViewer = registerBrowserViewerRuntime(runtime, input.signal);
  } else {
    const onAbort = () =>
      void finish(input.signal?.reason?.name === 'TimeoutError' ? 'timed_out' : 'cancelled').catch(
        () => {},
      );
    if (input.signal?.aborted) {
      onAbort();
    } else {
      input.signal?.addEventListener('abort', onAbort, { once: true });
    }
  }
  runs.set(input.runId, runtime);
  if (!input.jobOwned) {
    input.response?.once?.('finish', () => void finish('completed').catch(() => {}));
    input.response?.once?.('close', () => {
      if (input.response?.writableFinished !== true) {
        void finish('cancelled').catch(() => {});
      }
    });
  }
  return runtime;
}

export type CapabilityHubMCPAuthorization = {
  binding: CapabilityBinding;
  sourceIdentity: CapabilitySourceIdentity;
  request: CapabilityAuthorizationRequest;
  policyRevision: string;
  grant?: string;
  authorizationId?: string;
};

export type CapabilityHubMCPCloseSession = (input: {
  serverName: string;
  serverConfig: ParsedServerConfig;
  binding: CapabilityBinding;
  sessionId: string;
  cleanupGrant: string;
  signal: AbortSignal;
}) => Promise<unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

export function parseCleanupEvidence(value: unknown): CapabilityCleanupEvidence | undefined {
  if (!isRecord(value) || value.isError === true) {
    return undefined;
  }
  const content = Array.isArray(value.content) ? value.content : undefined;
  const structured = isRecord(value.structuredContent) ? value.structuredContent : undefined;
  let root: Record<string, unknown> | undefined = structured;
  if (!root && content) {
    for (const block of content) {
      if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') {
        continue;
      }
      try {
        const parsed: unknown = JSON.parse(block.text);
        if (isRecord(parsed)) {
          root = parsed;
          break;
        }
      } catch {
        continue;
      }
    }
  }
  const cleanup = root && isRecord(root.cleanup) ? root.cleanup : undefined;
  if (!cleanup) {
    return undefined;
  }
  if (
    !Array.isArray(cleanup.remainingPids) ||
    cleanup.remainingPids.some((pid: unknown) => !Number.isSafeInteger(pid) || (pid as number) < 0)
  )
    return undefined;
  const remainingPids = cleanup.remainingPids as number[];
  return {
    verified: cleanup.verified === true,
    contextClosed: cleanup.contextClosed === true,
    profileRemoved: cleanup.profileRemoved === true,
    processExitVerified: cleanup.processExitVerified === true,
    ...(remainingPids != null && { remainingPids }),
    ...(typeof cleanup.reasonCode === 'string' && { reasonCode: cleanup.reasonCode }),
    ...(typeof cleanup.evidenceRef === 'string' && { evidenceRef: cleanup.evidenceRef }),
  };
}

export function isVerifiedCleanup(evidence: CapabilityCleanupEvidence | undefined): boolean {
  return (
    evidence != null &&
    evidence.verified &&
    evidence.contextClosed &&
    evidence.profileRemoved &&
    evidence.processExitVerified &&
    Array.isArray(evidence.remainingPids) &&
    evidence.remainingPids.length === 0
  );
}

export class CapabilityHubMCPRuntime {
  private readonly diagnosticCorrelationId = randomUUID();
  private readonly port: CapabilityHubPort;
  private readonly context: CapabilityExecutionContext;
  private readonly control: CapabilityExecutionControl;
  private readonly resolveSourceRevision: CapabilityHubSourceRevisionResolver;
  private readonly authorizeBrowserProject?: (operation: string) => Promise<boolean>;
  private availableBindings: CapabilityBinding[] | undefined;
  private readonly sessions = new Map<string, string>();
  private viewerAccessRevision = 1;
  private viewerAccessRevoked = false;

  public getViewerAccessState(): { revision: number; revoked: boolean } {
    return { revision: this.viewerAccessRevision, revoked: this.viewerAccessRevoked };
  }

  /** Called only after this HTTP request's RiverChat authorization succeeded. */
  public acceptViewerAuthorization(expectedRevision: number): boolean {
    if (expectedRevision !== this.viewerAccessRevision) return false;
    this.viewerAccessRevoked = false;
    return true;
  }

  public revokeViewerAuthorization(): number {
    if (!Number.isSafeInteger(this.viewerAccessRevision + 1)) {
      throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
    const revision = this.viewerAccessRevision++;
    this.viewerAccessRevoked = true;
    return revision;
  }

  /** Fence in-flight exchanges before any network await; never ends the Browser run. */
  public async issueViewerRevocationGrant(
    revision: number,
    signal: AbortSignal,
  ): Promise<{
    grant: string;
    session: { sourceRef: string; sessionId: string };
  }> {
    const session = this.getActiveViewerSession();
    const source = session && this.closeSessions.get(session.sourceRef);
    if (
      !session ||
      !source ||
      !this.port.issueBrowserViewerRevocationGrant ||
      this.context.source !== 'browser_ui' ||
      this.context.actor.kind !== 'user' ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      revision >= this.viewerAccessRevision
    ) {
      throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
    const result = await this.port.issueBrowserViewerRevocationGrant(
      this.context,
      {
        ...session,
        sourceRevision: this.getBrowserSourceRevision(source.serverName, source.serverConfig),
        viewerAccessRevision: revision,
      },
      { signal },
    );
    return { ...result, session };
  }

  private sessionOpenedObserver?: () => void;
  private readonly openingSources = new Map<string, Promise<void>>();
  private readonly openCompletionResolvers = new Map<string, () => void>();
  private readonly closedSources = new Set<string>();
  private readonly verifiedClosedSessions = new Map<
    string,
    { runId: string; tenantId: string; actorId: string; sessionId: string }
  >();

  private readonly browserCloseFlights = new Set<Promise<void>>();
  private readonly closeSessions = new Map<
    string,
    {
      serverName: string;
      serverConfig: ParsedServerConfig;
      binding: CapabilityBinding;
      close: CapabilityHubMCPCloseSession;
      lifecycleFactory?: (
        sessionId: string,
      ) => (grant: string, signal: AbortSignal) => Promise<unknown>;
      runLifecycleClose?: (grant: string, signal: AbortSignal) => Promise<unknown>;
    }
  >();

  private readonly lifecycleClosers = new Map<
    string,
    { sessionId: string; close: (grant: string, signal: AbortSignal) => Promise<unknown> }
  >();

  private readonly authorizedCalls = new Set<string>();
  private readonly viewerAudits = new Map<
    string,
    {
      context: CapabilityExecutionContext;
      sourceRef: string;
      capabilityId: string;
      authorizationId?: string;
    }
  >();

  private readonly pendingTerminalWork = new Set<Promise<void>>();

  private readonly transportTokens = new Map<
    string,
    Promise<{ token: string; jti: string; expiresAt: string }>
  >();

  private readonly browserConnections = new Map<
    string,
    { connections: MCPRequestContext; resolveRequestHeaders: MCPRequestHeaderResolver }
  >();

  private readonly claimedTransportJtis = new Set<string>();

  private ended: Promise<void> | undefined;
  private terminalReason?: CapabilityRunEndReason;
  private cleanupRetry?: Promise<void>;
  private terminalAttempt?: Promise<void>;
  private terminalFailed = false;
  private browserTerminalRecovery?: (
    reason: CapabilityRunEndReason,
    signal: AbortSignal,
  ) => Promise<void>;

  private browserTerminal?: (reason: CapabilityRunEndReason, signal: AbortSignal) => Promise<void>;
  private coordinatedEnd:
    | {
        hubFinished: Promise<void>;
        completed: Promise<void>;
        dispose: (signal?: AbortSignal) => Promise<void>;
      }
    | undefined;

  constructor(options: CapabilityHubMCPRuntimeOptions) {
    this.port = options.port;
    this.context = options.context;
    this.control = options.control;
    this.resolveSourceRevision = options.resolveSourceRevision;
    this.authorizeBrowserProject = options.authorizeBrowserProject;
  }

  /** Run identity is created by the server and must not come from tool metadata. */
  public get runId(): string {
    return this.context.runId;
  }

  /** Opaque server-generated ID for correlating safe lifecycle events without logging run IDs. */
  public get diagnosticId(): string {
    return this.diagnosticCorrelationId;
  }

  /** Signed request reference shared with the Engine's redacted request_ref field. */
  public get requestId(): string {
    return this.context.requestId;
  }

  /** A scheduler receives the authenticated, server-owned run scope. */
  public get browserRunScope(): Pick<CapabilityExecutionContext, 'tenantId' | 'actor' | 'runId'> {
    return {
      tenantId: this.context.tenantId,
      actor: { ...this.context.actor },
      runId: this.context.runId,
    };
  }

  public get browserRunSource(): CapabilityExecutionContext['source'] {
    return this.context.source;
  }

  public get browserSessionLifetime(): CapabilityExecutionContext['sessionLifetime'] {
    return this.context.sessionLifetime;
  }

  /** Resolve the pinned source revision from the trusted server configuration. */
  public getBrowserSourceRevision(serverName: string, config: ParsedServerConfig): string {
    return this.sourceIdentity(serverName, config).sourceRevision;
  }

  public assertBrowserBinding(
    serverName: string,
    config: ParsedServerConfig,
    binding: CapabilityBinding,
  ): void {
    assertCapabilityBindingSource(binding, this.sourceIdentity(serverName, config));
  }

  private sourceIdentity(serverName: string, config: ParsedServerConfig) {
    const source = this.resolveSourceRevision({
      tenantId: this.context.tenantId,
      serverName,
      config,
    });
    if (
      source == null ||
      typeof source.sourceRevision !== 'string' ||
      !source.sourceRevision.trim()
    ) {
      throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
    }
    return createCapabilitySourceIdentity({
      serverName,
      config,
      sourceRevision: source.sourceRevision,
      ...(source.ownerId != null && { ownerId: source.ownerId }),
    });
  }

  /** Lists only bindings for the exact resolved MCP source and requested operations. */
  public async discover(
    serverName: string,
    config: ParsedServerConfig,
    operations: readonly string[],
  ): Promise<CapabilityBinding[]> {
    const current = this.sourceIdentity(serverName, config);
    const available = await this.getAvailableBindings();

    const requested = new Set(operations);
    const matches: CapabilityBinding[] = [];
    for (const binding of available) {
      if (!isRecord(binding) || typeof binding.operation !== 'string') {
        throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
      }
      if (!requested.has(binding.operation)) {
        continue;
      }
      try {
        assertCapabilityBindingSource(binding as CapabilityBinding, current);
      } catch (error) {
        if (error instanceof CapabilityHubError && error.code === 'CAPABILITY_NOT_REGISTERED') {
          continue;
        }
        throw error;
      }
      matches.push(binding as CapabilityBinding);
    }
    return matches;
  }

  /** Issue one transport identity for this run and source; operations still require grants. */
  public async issueBrowserTransport(input: {
    serverName: string;
    config: ParsedServerConfig;
    binding: CapabilityBinding;
    runId: string;
    /** Bypass this runtime's current-token cache and issue a new transport JTI. */
    fresh?: boolean;
  }): Promise<{ token: string; jti: string; expiresAt: string }> {
    if (this.ended || this.control.signal.aborted || input.runId !== this.context.runId) {
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    }
    if (!CAPABILITY_HUB_BROWSER_OPERATIONS.has(input.binding.operation)) {
      throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
    }
    assertCapabilityBindingSource(
      input.binding,
      this.sourceIdentity(input.serverName, input.config),
    );
    const bindings = await this.discover(input.serverName, input.config, [input.binding.operation]);
    if (this.ended || this.control.signal.aborted) {
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    }
    if (
      !bindings.some(
        (binding) =>
          binding.sourceRef === input.binding.sourceRef && binding.id === input.binding.id,
      )
    ) {
      throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
    }
    let pending = input.fresh ? undefined : this.transportTokens.get(input.binding.sourceRef);
    if (!pending) {
      pending = this.trackTerminalWork(
        (async () => {
          let decision: Awaited<ReturnType<CapabilityHubPort['issueBrowserTransport']>>;
          try {
            decision = await this.port.issueBrowserTransport(
              this.context,
              { sourceRef: input.binding.sourceRef, sourceRevision: input.binding.sourceRevision },
              this.control,
            );
          } catch {
            if (this.control.signal.aborted) this.control.signal.throwIfAborted();
            throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
          }
          if (decision.decision !== 'allow') {
            throw new CapabilityHubError(decision.code);
          }
          if (
            !decision.token?.trim() ||
            !decision.jti?.trim() ||
            !decision.policyRevision?.trim() ||
            !Number.isFinite(Date.parse(decision.expiresAt)) ||
            Date.parse(decision.expiresAt) <= Date.now()
          ) {
            throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
          }
          if (this.ended || this.control.signal.aborted) {
            throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
          }
          return { token: decision.token, jti: decision.jti, expiresAt: decision.expiresAt };
        })(),
      );
      this.transportTokens.set(input.binding.sourceRef, pending);
      pending.catch(() => {
        if (this.transportTokens.get(input.binding.sourceRef) === pending) {
          this.transportTokens.delete(input.binding.sourceRef);
        }
      });
    }
    const transport = await pending;
    if (this.ended || this.control.signal.aborted) {
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    }
    if (Date.parse(transport.expiresAt) <= Date.now()) {
      throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
    return transport;
  }

  /** A Browser connection store is owned exclusively by this runtime and source. */
  public async getBrowserConnection(input: {
    serverName: string;
    config: ParsedServerConfig;
    binding: CapabilityBinding;
    runId: string;
  }): Promise<{
    connections: MCPRequestContext;
    resolveRequestHeaders: MCPRequestHeaderResolver;
  }> {
    if (!isCapabilityHubBrowserConfig(input.config)) {
      throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
    }
    const transport = await this.issueBrowserTransport(input);
    if (this.ended || this.control.signal.aborted) {
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    }
    const existing = this.browserConnections.get(input.binding.sourceRef);
    if (existing) return existing;
    const scope = this.createBrowserConnection(transport);
    this.browserConnections.set(input.binding.sourceRef, scope);
    return scope;
  }

  /** Create a scheduler-owned context; its caller must quiesce it on retirement or run end. */
  public createBrowserConnection(transport: { token: string; jti: string; expiresAt: string }): {
    connections: MCPRequestContext;
    resolveRequestHeaders: MCPRequestHeaderResolver;
  } {
    if (
      this.ended ||
      this.control.signal.aborted ||
      !transport.token?.trim() ||
      !transport.jti?.trim() ||
      this.claimedTransportJtis.has(transport.jti) ||
      !Number.isFinite(Date.parse(transport.expiresAt)) ||
      Date.parse(transport.expiresAt) <= Date.now()
    ) {
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    }
    this.claimedTransportJtis.add(transport.jti);
    let claimed = false;
    const resolveRequestHeaders = Object.assign(
      async () => {
        if (
          this.context.sessionLifetime !== 'until_closed' &&
          Date.parse(transport.expiresAt) <= Date.now()
        ) {
          throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
        }
        return { authorization: `Bearer ${transport.token}` };
      },
      {
        authorizeDelete: true,
        claimConnection: () => {
          if (claimed) throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
          claimed = true;
        },
      },
    );
    return {
      connections: createMCPRequestContext(),
      resolveRequestHeaders,
    };
  }

  private async getAvailableBindings(): Promise<CapabilityBinding[]> {
    if (this.availableBindings) {
      return this.availableBindings;
    }
    let result: Awaited<ReturnType<CapabilityHubPort['listAvailable']>>;
    try {
      result = await this.port.listAvailable(this.context, this.control);
    } catch {
      if (this.control.signal.aborted) {
        this.control.signal.throwIfAborted();
      }
      throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
    if (
      !isRecord(result) ||
      typeof result.registryRevision !== 'string' ||
      !result.registryRevision.trim() ||
      !Array.isArray(result.capabilities)
    ) {
      throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
    this.availableBindings = result.capabilities as CapabilityBinding[];
    return this.availableBindings;
  }

  /** Each dispatch gets a fresh Hub decision and, for Browser, a one-use grant. */
  public async authorize({
    serverName,
    config,
    binding,
    operation,
    runId,
    projectAuthorization,
    actionKind,
    resourceRef,
    sessionId,
    signal,
  }: {
    serverName: string;
    config: ParsedServerConfig;
    binding: CapabilityBinding;
    operation: string;
    runId?: string;
    projectAuthorization?: VerifiedBrowserProjectScope;
    actionKind?: string;
    resourceRef?: string;
    sessionId?: string;
    /** The current chat turn may stop a call without ending the Browser-owned run. */
    signal?: AbortSignal;
  }): Promise<CapabilityHubMCPAuthorization> {
    if (
      this.context.source === 'browser_ui' &&
      this.viewerAccessRevoked &&
      operation !== 'browser_close'
    ) {
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    }
    const callControl = signal
      ? { signal, ...(this.control.deadlineAt != null && { deadlineAt: this.control.deadlineAt }) }
      : this.control;
    callControl.signal.throwIfAborted();
    let sourceIdentity: CapabilitySourceIdentity;
    let request: CapabilityAuthorizationRequest;
    try {
      if (runId !== this.context.runId) {
        throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
      }
      if (
        projectAuthorization &&
        (this.context.source !== 'browser_ui' ||
          this.context.actor.kind !== 'user' ||
          this.context.tenantId !== projectAuthorization.tenantId ||
          this.context.actor.id !== projectAuthorization.actorId ||
          this.context.conversationId !== projectAuthorization.conversationId ||
          this.context.projectId !== projectAuthorization.projectId)
      ) {
        throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
      }
      if (
        CAPABILITY_HUB_BROWSER_OPERATIONS.has(operation) &&
        operation !== 'browser_close' &&
        this.authorizeBrowserProject &&
        !projectAuthorization &&
        !(await this.authorizeBrowserProject(operation))
      ) {
        throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
      }
      sourceIdentity = this.sourceIdentity(serverName, config);
      if (operation !== 'browser_open') {
        const ownedSession = this.sessions.get(binding.sourceRef);
        if (!ownedSession || sessionId !== ownedSession) {
          throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
        }
      }
      let semanticAction = actionKind;
      if (operation === 'browser_open') {
        semanticAction = 'open';
      } else if (operation === 'browser_close') {
        semanticAction = 'close';
      } else if (
        operation === 'browser_status' ||
        operation === 'browser_snapshot' ||
        operation === 'browser_frame'
      ) {
        semanticAction = 'read';
      }
      request = resolveCapabilityAuthorizationRequest({
        binding,
        operation,
        actionKind: binding.actionMap == null ? actionKind : semanticAction,
        actionOverride: semanticAction,
        runId: this.context.runId,
        currentSourceIdentity: sourceIdentity,
        resourceRef,
        sessionId,
      });
    } catch (error) {
      const safeCode =
        error instanceof CapabilityHubError ? error.code : 'CAPABILITY_AUTHORITY_UNAVAILABLE';
      await this.recordOutcome(
        {
          sourceRef: binding.sourceRef,
          capabilityId: binding.id,
          action: operation,
          decision: 'deny',
          outcome: 'failure',
          safeCode,
        },
        callControl,
      );
      throw error;
    }
    let decision: Awaited<ReturnType<typeof authorizeCapabilityInvocation>>;
    try {
      decision = await authorizeCapabilityInvocation({
        port: this.port,
        context: this.context,
        binding,
        currentSourceIdentity: sourceIdentity,
        request,
        control: callControl,
        requiresGrant: true,
      });
    } catch (error) {
      const safeCode =
        error instanceof CapabilityHubError ? error.code : 'CAPABILITY_AUTHORITY_UNAVAILABLE';
      await this.recordOutcome(
        {
          sourceRef: request.sourceRef,
          capabilityId: request.capabilityId,
          action: request.action,
          decision: 'deny',
          outcome: 'failure',
          safeCode,
        },
        callControl,
      );
      throw error;
    }
    this.authorizedCalls.add(binding.sourceRef);
    return { binding, sourceIdentity, request, ...decision };
  }

  public bindOpenedSession(binding: CapabilityBinding, result: unknown): string {
    const sessionId = this.readSessionId(result);
    if (!sessionId || this.sessions.has(binding.sourceRef)) {
      throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
    }
    this.sessions.set(binding.sourceRef, sessionId);
    this.verifiedClosedSessions.delete(binding.sourceRef);
    this.releaseOpenSession(binding);
    return sessionId;
  }

  public reserveOpenSession(binding: CapabilityBinding): void {
    if (
      this.ended != null ||
      this.control.signal.aborted ||
      this.sessions.has(binding.sourceRef) ||
      this.openingSources.has(binding.sourceRef) ||
      this.closedSources.has(binding.sourceRef)
    ) {
      throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
    }
    const completed = new Promise<void>((resolve) => {
      this.openCompletionResolvers.set(binding.sourceRef, resolve);
    });
    this.openingSources.set(binding.sourceRef, this.trackTerminalWork(completed));
  }

  public assertOpenSessionCanDispatch(binding: CapabilityBinding): void {
    if (!this.openingSources.has(binding.sourceRef)) {
      throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
    }
    if (this.ended != null || this.control.signal.aborted) {
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    }
  }

  public releaseOpenSession(binding: CapabilityBinding): void {
    const resolve = this.openCompletionResolvers.get(binding.sourceRef);
    this.openCompletionResolvers.delete(binding.sourceRef);
    if (this.openingSources.delete(binding.sourceRef)) {
      resolve?.();
    }
  }

  public notifyBrowserSessionOpened(): void {
    this.sessionOpenedObserver?.();
  }

  public observeBrowserSessionOpened(observer: () => void): void {
    if (this.sessionOpenedObserver) throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
    this.sessionOpenedObserver = observer;
  }

  public getSessionId(sourceRef: string): string | undefined {
    return this.sessions.get(sourceRef);
  }

  /** Returns a session only while this run has one unambiguous live Browser source. */
  public getActiveViewerSession(): { sourceRef: string; sessionId: string } | undefined {
    if (this.ended || this.control.signal.aborted) return undefined;
    const sessions = [...this.sessions].filter(([sourceRef]) => !this.closedSources.has(sourceRef));
    if (sessions.length !== 1) return undefined;
    const [sourceRef, sessionId] = sessions[0];
    return { sourceRef, sessionId };
  }

  /** Register only while the matching server-owned session remains live. */
  public registerBrowserLifecycleCloser(
    session: { sourceRef: string; sessionId: string },
    close: (grant: string, signal: AbortSignal) => Promise<unknown>,
  ): void {
    const active = this.getActiveViewerSession();
    if (
      !active ||
      active.sourceRef !== session.sourceRef ||
      active.sessionId !== session.sessionId
    ) {
      throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
    }
    this.lifecycleClosers.set(session.sourceRef, { sessionId: session.sessionId, close });
  }

  /** Resolve the currently registered source identity; callers cannot supply an endpoint. */
  public getBrowserLeaseSource():
    | { sourceRef: string; sourceRevision: string; sessionId: string }
    | undefined {
    const session = this.getActiveViewerSession();
    const source = session && this.closeSessions.get(session.sourceRef);
    if (!session || !source) return undefined;
    this.assertBrowserBinding(source.serverName, source.serverConfig, source.binding);
    return {
      ...session,
      sourceRevision: this.getBrowserSourceRevision(source.serverName, source.serverConfig),
    };
  }

  /** Caller must freshly verify the owner's access to this conversation. */
  public async bindBrowserConversation(
    conversationId: string,
    expectedPolicyRevision: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (
      this.context.source !== 'browser_ui' ||
      this.ended ||
      this.control.signal.aborted ||
      !this.port.bindBrowserRunConversation
    )
      return false;
    if (this.context.conversationId) return this.context.conversationId === conversationId;
    const decision = await this.port.bindBrowserRunConversation(
      { ...this.context, conversationId },
      {
        version: 1,
        conversationId,
        expectedConversationId: null,
        expectedPolicyRevision,
      },
      { signal },
    );
    signal.throwIfAborted();
    if (
      decision.decision !== 'allow' ||
      decision.version !== 1 ||
      decision.runId !== this.runId ||
      decision.conversationId !== conversationId ||
      decision.policyRevision !== expectedPolicyRevision ||
      this.ended ||
      this.control.signal.aborted ||
      (this.context.conversationId != null && this.context.conversationId !== conversationId)
    )
      return false;
    this.context.conversationId = conversationId;
    return true;
  }

  public hasClosedBrowserSession(): boolean {
    return (
      this.closedSources.size > 0 && this.sessions.size === 0 && this.openingSources.size === 0
    );
  }

  /** Resolve the server-owned source only for the still-active session. */
  public getViewerSource(expected: { sourceRef: string; sessionId: string }): ParsedServerConfig {
    const active = this.getActiveViewerSession();
    const source = active && this.closeSessions.get(active.sourceRef);
    if (
      !active ||
      !source ||
      active.sourceRef !== expected.sourceRef ||
      active.sessionId !== expected.sessionId ||
      source.binding.sourceRef !== active.sourceRef
    ) {
      throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
    this.assertBrowserBinding(source.serverName, source.serverConfig, source.binding);
    return source.serverConfig;
  }

  /** Issue a server-only Viewer grant for the active, registered Browser session. */
  public async issueViewerGrant(
    requestId: string,
    signal: AbortSignal,
    authorizedRevision?: number,
  ): Promise<{
    grant?: string;
    audit: string;
  }> {
    signal.throwIfAborted();
    const viewerRevision = this.viewerAccessRevision;
    if (
      (authorizedRevision != null && authorizedRevision !== viewerRevision) ||
      (this.viewerAccessRevoked && authorizedRevision !== viewerRevision)
    ) {
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    }
    const session = this.getActiveViewerSession();
    const source = session && this.closeSessions.get(session.sourceRef);
    if (!session || !source || !requestId || this.viewerAudits.has(requestId)) {
      throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
    this.assertBrowserBinding(source.serverName, source.serverConfig, source.binding);
    if (source.binding.sourceRef !== session.sourceRef) {
      throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
    const context = { ...this.context, requestId };
    const capabilityId = browserViewerTicketCapability(context.source);
    const decision = await this.trackTerminalWork(
      this.port.issueBrowserViewerTicketGrant(
        context,
        {
          sourceRef: session.sourceRef,
          sourceRevision: this.getBrowserSourceRevision(source.serverName, source.serverConfig),
          sessionId: session.sessionId,
          ...(context.source === 'browser_ui' && { viewerAccessRevision: viewerRevision }),
        },
        { signal },
      ),
    );
    if (this.viewerAccessRevision !== viewerRevision) {
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    }
    if (decision.decision !== 'allow') {
      await this.port.recordOutcome(
        context,
        {
          sourceRef: session.sourceRef,
          capabilityId,
          action: 'issue',
          decision: 'deny',
          outcome: 'failure',
          safeCode: decision.code,
        },
        { signal },
      );
      throw new CapabilityHubError(decision.code);
    }
    this.viewerAudits.set(requestId, {
      context,
      sourceRef: session.sourceRef,
      capabilityId,
      authorizationId: decision.authorizationId,
    });
    return { grant: decision.grant, audit: requestId };
  }

  /** Finalize the same authority request even if its calling job was cancelled. */
  public async recordViewerOutcome(
    audit: string,
    outcome: 'success' | 'failure' | 'cancelled',
    signal: AbortSignal,
  ): Promise<void> {
    const entry = this.viewerAudits.get(audit);
    if (!entry) throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    await this.port.recordOutcome(
      entry.context,
      {
        sourceRef: entry.sourceRef,
        ...(entry.authorizationId != null && { authorizationId: entry.authorizationId }),
        capabilityId: entry.capabilityId,
        action: 'issue',
        decision: 'allow',
        outcome,
      },
      { signal },
    );
    this.viewerAudits.delete(audit);
  }

  /** Keep Viewer retirement from cancelling a close before its evidence is recorded. */
  public async trackBrowserClose<T>(operation: () => Promise<T>): Promise<T> {
    let finish!: () => void;
    const settled = new Promise<void>((resolve) => {
      finish = resolve;
    });
    this.browserCloseFlights.add(settled);
    try {
      return await operation();
    } finally {
      this.browserCloseFlights.delete(settled);
      finish();
    }
  }

  public get hasPendingBrowserClose(): boolean {
    return this.browserCloseFlights.size > 0;
  }

  public async waitForBrowserCloses(): Promise<void> {
    while (this.browserCloseFlights.size > 0) {
      await Promise.all([...this.browserCloseFlights]);
    }
  }

  public async completeClose(
    binding: CapabilityBinding,
    result: unknown,
    authorizationId?: string,
  ): Promise<void> {
    const sessionId = this.sessions.get(binding.sourceRef);
    const cleanup = parseCleanupEvidence(result);
    if (!isVerifiedCleanup(cleanup)) {
      await this.recordOutcome({
        sourceRef: binding.sourceRef,
        ...(authorizationId != null && { authorizationId }),
        capabilityId: binding.id,
        action: 'close',
        decision: 'allow',
        outcome: 'cleanup_failure',
        safeCode: 'CAPABILITY_CLEANUP_FAILED',
        cleanup,
      });
      throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
    }
    await this.recordOutcome({
      sourceRef: binding.sourceRef,
      ...(authorizationId != null && { authorizationId }),
      capabilityId: binding.id,
      action: 'close',
      decision: 'allow',
      outcome: 'success',
      cleanup,
    });
    this.sessions.delete(binding.sourceRef);
    this.closedSources.add(binding.sourceRef);
    if (sessionId) this.rememberVerifiedBrowserSessionClose(binding.sourceRef, sessionId);
  }

  /** Adopt only a recovery receipt minted after the Hub persisted its verified cleanup outcome. */
  public async adoptRecoveredBrowserClose(input: {
    receipt: BrowserRunCleanupRecoveryReceipt;
    signal: AbortSignal;
  }): Promise<void> {
    const { receipt, signal } = input;
    if (
      !isBrowserRunCleanupRecoveryReceipt(receipt) ||
      this.context.source !== 'browser_ui' ||
      this.context.sessionLifetime !== 'until_closed' ||
      this.context.runId !== receipt.runId ||
      this.context.tenantId !== receipt.tenantId ||
      this.context.actor.kind !== 'user' ||
      this.context.actor.id !== receipt.actorId
    ) {
      throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
    }
    const source = this.closeSessions.get(receipt.sourceRef);
    if (!source || source.binding.sourceRef !== receipt.sourceRef) {
      throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
    }
    this.assertBrowserBinding(source.serverName, source.serverConfig, source.binding);
    if (
      source.binding.sourceRevision !== receipt.sourceRevision ||
      this.getBrowserSourceRevision(source.serverName, source.serverConfig) !==
        receipt.sourceRevision
    ) {
      throw new CapabilityHubError('CAPABILITY_REVISION_MISMATCH');
    }
    if (this.terminalReason == null || !this.coordinatedEnd) {
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    }
    signal.throwIfAborted();
    await this.waitForPendingTerminalWork(signal);
    signal.throwIfAborted();
    if (this.openingSources.size > 0) {
      throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
    }

    if (receipt.status === 'closed') {
      if (
        !isVerifiedCleanup(receipt.cleanup) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          receipt.sessionId,
        )
      ) {
        throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
      }
      const localSessionId = this.sessions.get(receipt.sourceRef);
      const previouslyClosed = this.verifiedClosedSessions.get(receipt.sourceRef);
      if (
        (localSessionId != null && localSessionId !== receipt.sessionId) ||
        (previouslyClosed != null &&
          (previouslyClosed.runId !== receipt.runId ||
            previouslyClosed.tenantId !== receipt.tenantId ||
            previouslyClosed.actorId !== receipt.actorId ||
            previouslyClosed.sessionId !== receipt.sessionId))
      ) {
        throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
      }
      this.sessions.delete(receipt.sourceRef);
      this.closedSources.add(receipt.sourceRef);
      this.rememberVerifiedBrowserSessionClose(receipt.sourceRef, receipt.sessionId);
      return;
    }

    if (this.sessions.size > 0 || this.openingSources.size > 0) {
      throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
    }
    this.closedSources.add(receipt.sourceRef);
  }

  /** True only after this run's exact Browser session passed the full cleanup receipt checks. */
  public hasVerifiedBrowserSessionClose(input: {
    runId: string;
    tenantId: string;
    actorId: string;
    sourceRef: string;
  }): boolean {
    const receipt = this.verifiedClosedSessions.get(input.sourceRef);
    return (
      input.runId === this.context.runId &&
      input.tenantId === this.context.tenantId &&
      input.actorId === this.context.actor.id &&
      this.closedSources.has(input.sourceRef) &&
      !this.sessions.has(input.sourceRef) &&
      receipt != null &&
      receipt.runId === input.runId &&
      receipt.tenantId === input.tenantId &&
      receipt.actorId === input.actorId &&
      receipt.sessionId.length > 0
    );
  }

  private rememberVerifiedBrowserSessionClose(sourceRef: string, sessionId: string): void {
    this.verifiedClosedSessions.set(sourceRef, {
      runId: this.context.runId,
      tenantId: this.context.tenantId,
      actorId: this.context.actor.id,
      sessionId,
    });
  }

  public registerCloseSession(
    sourceRef: string,
    input: {
      serverName: string;
      serverConfig: ParsedServerConfig;
      binding: CapabilityBinding;
      close: CapabilityHubMCPCloseSession;
      lifecycleFactory?: (
        sessionId: string,
      ) => (grant: string, signal: AbortSignal) => Promise<unknown>;
      runLifecycleClose?: (grant: string, signal: AbortSignal) => Promise<unknown>;
    },
  ): void {
    if (input.binding.sourceRef !== sourceRef || input.binding.operation !== 'browser_close') {
      throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
    }
    this.assertBrowserBinding(input.serverName, input.serverConfig, input.binding);
    const prior = this.closeSessions.get(sourceRef);
    if (prior) {
      if (
        prior.serverName !== input.serverName ||
        prior.binding.sourceRevision !== input.binding.sourceRevision ||
        prior.serverConfig.url !== input.serverConfig.url
      )
        throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
      return;
    }
    this.closeSessions.set(sourceRef, input);
  }

  public async recordOutcome(
    outcome: CapabilityOutcome,
    control: CapabilityExecutionControl = this.control,
  ): Promise<void> {
    try {
      await this.port.recordOutcome(this.context, outcome, control);
    } catch {
      if (control.signal.aborted) {
        control.signal.throwIfAborted();
      }
      throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
  }

  /** Idempotent run finalization. Cleanup is successful only with Browser evidence. */
  public endRun(reason: CapabilityRunEndReason, cleanupSignal: AbortSignal): Promise<void> {
    if (this.context.sessionLifetime === 'until_closed' && reason === 'lease_expired') {
      return Promise.reject(new CapabilityHubError('CAPABILITY_RUN_REVOKED'));
    }
    if (this.terminalReason != null && this.terminalReason !== reason) {
      return Promise.reject(new CapabilityHubError('CAPABILITY_RUN_REVOKED'));
    }
    this.terminalReason = reason;
    if (this.terminalFailed) return this.retryBrowserTerminalCleanup(cleanupSignal);
    if (this.terminalAttempt) return this.terminalAttempt;
    const attempt = this.browserTerminal
      ? this.browserTerminal(reason, cleanupSignal)
      : (this.ended ??= this.endRunOnce(reason, cleanupSignal).finally(() =>
          this.disposeConnections(cleanupSignal),
        ));
    this.terminalAttempt = attempt;
    void attempt.catch(() => {
      this.terminalFailed = true;
    });
    return attempt;
  }

  /** Retry only terminal cleanup; ordinary transport and operation authority stay sealed. */
  public retryBrowserTerminalCleanup(signal: AbortSignal): Promise<void> {
    if (this.cleanupRetry) return this.cleanupRetry;
    const terminal = this.terminalAttempt ?? this.coordinatedEnd?.hubFinished ?? this.ended;
    const reason = this.terminalReason;
    if (!terminal || !reason)
      return Promise.reject(new CapabilityHubError('CAPABILITY_RUN_REVOKED'));
    const attempt = (async () => {
      // A timed-out attempt can still be working. Drain it before a fresh grant is issued.
      try {
        await awaitOboOperation(terminal, signal);
      } catch (error) {
        if (signal.aborted) throw error;
      }
      await this.waitForPendingTerminalWork(signal);
      if (!this.coordinatedEnd && this.browserTerminal) {
        await this.browserTerminal(reason, signal);
        return;
      }
      if (!this.hasClosedBrowserSession()) {
        for (const [sourceRef, sessionId] of this.sessions) {
          const closer = this.lifecycleClosers.get(sourceRef);
          if (
            (!closer || closer.sessionId !== sessionId) &&
            !this.closeSessions.get(sourceRef)?.lifecycleFactory
          ) {
            throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
          }
        }
        if (this.sessions.size === 0 && this.closeSessions.size === 0)
          throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
        await this.endRunOnce(reason, signal);
        if (!this.hasClosedBrowserSession())
          throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
      }
      await this.disposeConnections(signal);
      if (this.coordinatedEnd) {
        if (!this.browserTerminalRecovery)
          throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
        await this.browserTerminalRecovery(reason, signal);
      }
    })();
    this.cleanupRetry = attempt;
    void attempt.catch(() => {
      if (this.cleanupRetry === attempt) this.cleanupRetry = undefined;
    });
    return attempt;
  }

  /** The scheduler owner must register before the run begins terminal cleanup. */
  public registerBrowserTerminal(
    terminal: (reason: CapabilityRunEndReason, signal: AbortSignal) => Promise<void>,
    recover?: (reason: CapabilityRunEndReason, signal: AbortSignal) => Promise<void>,
  ): void {
    if (this.ended || this.browserTerminal || this.control.signal.aborted) {
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    }
    this.browserTerminal = terminal;
    this.browserTerminalRecovery = recover;
  }

  /**
   * Begin one coordinated terminal operation after all owned transports have drained.
   * The coordinator must start dispose before awaiting job terminal cleanup: legacy endRun
   * joins completed, which settles only after dispose has run.
   */
  public beginCoordinatedEnd(
    reason: CapabilityRunEndReason,
    cleanupSignal: AbortSignal,
  ): {
    hubFinished: Promise<void>;
    completed: Promise<void>;
    dispose: (signal?: AbortSignal) => Promise<void>;
  } {
    if (this.terminalReason != null && this.terminalReason !== reason)
      throw new CapabilityHubError('CAPABILITY_RUN_REVOKED');
    this.terminalReason = reason;
    if (this.coordinatedEnd) return this.coordinatedEnd;
    if (this.ended) {
      const existing = this.ended;
      return { hubFinished: existing, completed: existing, dispose: () => existing };
    }
    let resolveCompleted!: () => void;
    let rejectCompleted!: (error: unknown) => void;
    const completed = new Promise<void>((resolve, reject) => {
      resolveCompleted = resolve;
      rejectCompleted = reject;
    });
    // The job may not have attached its terminal waiter yet.
    void completed.catch(() => {});
    this.ended = completed;
    const hubFinished = Promise.resolve().then(() => this.endRunOnce(reason, cleanupSignal));
    void hubFinished.catch(() => {});
    let disposal: Promise<void> | undefined;
    const dispose = (signal = cleanupSignal) => {
      if (disposal) return disposal;
      disposal ??= (async () => {
        let hubFailure: unknown;
        let hubFailed = false;
        try {
          await awaitOboOperation(hubFinished, signal);
        } catch (error) {
          if (signal.aborted) throw error;
          hubFailure = error;
          hubFailed = true;
        }
        await this.disposeConnections(signal);
        if (hubFailed) throw hubFailure;
      })();
      const flight = disposal;
      void flight.then(resolveCompleted, (error: unknown) => {
        if (signal.aborted) {
          if (disposal === flight) disposal = undefined;
          return;
        }
        rejectCompleted(error);
      });
      return flight;
    };
    this.coordinatedEnd = { hubFinished, completed, dispose };
    return this.coordinatedEnd;
  }

  private async disposeConnections(cleanupSignal: AbortSignal): Promise<void> {
    const work = [...this.browserConnections.values()].map(({ connections }) =>
      this.trackTerminalWork(quiesceMCPRequestContext(connections)),
    );
    await awaitOboOperation(Promise.all(work), cleanupSignal);
    this.browserConnections.clear();
    this.transportTokens.clear();
  }

  /**
   * Wait for detached terminal operations after hubFinished has settled.
   * Settled operations are not evidence that Browser cleanup succeeded. Normal authorize and
   * tool calls must already be sealed and drained by the owning transport participant.
   */
  public async waitForPendingTerminalWork(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    while (this.pendingTerminalWork.size > 0) {
      await awaitOboOperation(Promise.all([...this.pendingTerminalWork]), signal);
    }
    signal.throwIfAborted();
  }

  public get pendingTerminalWorkCount(): number {
    return this.pendingTerminalWork.size;
  }

  /** Fence an already-dispatched UI open before waiting for its transport to drain. */
  public async cancelUnconfirmedBrowserOpen(
    reason: CapabilityRunEndReason,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.context.source !== 'browser_ui') return;
    for (const [sourceRef, source] of this.closeSessions) {
      if (
        this.sessions.has(sourceRef) ||
        this.closedSources.has(sourceRef) ||
        !source.runLifecycleClose
      )
        continue;
      const ended = await this.port.endRun(
        { ...this.context, deadlineAt: undefined },
        { reason, sourceRef },
        { signal },
      );
      if (!ended.cleanupRequired) continue;
      try {
        if (!ended.cleanupRunLifecycleGrant)
          throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
        const result = await source.runLifecycleClose(ended.cleanupRunLifecycleGrant, signal);
        const cleanup = parseCleanupEvidence(result);
        const content =
          isRecord(result) && isRecord(result.structuredContent)
            ? result.structuredContent
            : undefined;
        const cancelled =
          content &&
          isRecord(content.runCancellation) &&
          content.runCancellation.status === 'cancelled_before_start' &&
          content.runCancellation.runId === this.runId;
        if (!isVerifiedCleanup(cleanup) && !cancelled)
          throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
        const outcome: CapabilityOutcome = {
          sourceRef,
          ...(ended.cleanupAuthorizationId && { authorizationId: ended.cleanupAuthorizationId }),
          capabilityId: source.binding.id,
          action: 'close',
          decision: 'allow',
          outcome: 'success',
          ...(cancelled
            ? { runCancellation: { status: 'cancelled_before_start', runId: this.runId } }
            : { cleanup }),
        };
        await this.port.recordOutcome({ ...this.context, deadlineAt: undefined }, outcome, {
          signal,
        });
        this.sessions.delete(sourceRef);
        this.closedSources.add(sourceRef);
      } catch (error) {
        if (ended.cleanupAuthorizationId)
          await this.recordCleanupOutcome(
            {
              sourceRef,
              authorizationId: ended.cleanupAuthorizationId,
              capabilityId: source.binding.id,
              action: 'close',
              decision: 'allow',
              outcome: 'cleanup_failure',
              safeCode: 'CAPABILITY_CLEANUP_FAILED',
            },
            signal,
          );
        throw error;
      }
    }
  }

  private trackTerminalWork<T>(work: Promise<T>): Promise<T> {
    const settled = work.then(
      () => undefined,
      () => undefined,
    );
    this.pendingTerminalWork.add(settled);
    void settled.then(() => this.pendingTerminalWork.delete(settled));
    return work;
  }

  private async endRunOnce(
    reason: CapabilityRunEndReason,
    cleanupSignal: AbortSignal,
  ): Promise<void> {
    let failure: CapabilityHubError | undefined;
    await awaitOboOperation(Promise.allSettled([...this.transportTokens.values()]), cleanupSignal);
    await awaitOboOperation(Promise.all([...this.openingSources.values()]), cleanupSignal);
    for (const sourceRef of this.authorizedCalls) {
      const sessionId = this.sessions.get(sourceRef);
      let ended: Awaited<ReturnType<CapabilityHubPort['endRun']>>;
      try {
        ended = await awaitOboOperation(
          this.trackTerminalWork(
            this.port.endRun(
              // Terminal cleanup uses its own bounded signal after ordinary run authority expires.
              { ...this.context, deadlineAt: undefined },
              { reason, sourceRef, ...(sessionId != null && { sessionId }) },
              { signal: cleanupSignal },
            ),
          ),
          cleanupSignal,
        );
      } catch {
        if (cleanupSignal.aborted) {
          cleanupSignal.throwIfAborted();
        }
        failure ??= new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
        continue;
      }
      if (
        !isRecord(ended) ||
        typeof ended.cleanupRequired !== 'boolean' ||
        typeof ended.policyRevision !== 'string' ||
        !ended.policyRevision.trim()
      ) {
        failure ??= new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
        continue;
      }
      if (!ended.cleanupRequired) {
        continue;
      }
      if (
        this.closedSources.has(sourceRef) ||
        (sessionId
          ? (typeof ended.cleanupGrant !== 'string' || !ended.cleanupGrant.trim()) &&
            (typeof ended.cleanupLifecycleGrant !== 'string' || !ended.cleanupLifecycleGrant.trim())
          : typeof ended.cleanupRunLifecycleGrant !== 'string' ||
            !ended.cleanupRunLifecycleGrant.trim())
      ) {
        failure ??= new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
        continue;
      }
      const closeSession = this.closeSessions.get(sourceRef);
      if (!closeSession) {
        failure ??= new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
        continue;
      }
      let result: unknown;
      try {
        if (!sessionId) {
          if (!closeSession.runLifecycleClose || !ended.cleanupRunLifecycleGrant)
            throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
          result = await awaitOboOperation(
            this.trackTerminalWork(
              closeSession.runLifecycleClose(ended.cleanupRunLifecycleGrant, cleanupSignal),
            ),
            cleanupSignal,
          );
        } else {
          const lifecycle = this.lifecycleClosers.get(sourceRef);
          const lifecycleGrant = ended.cleanupLifecycleGrant;
          const closeLifecycle =
            lifecycle?.sessionId === sessionId
              ? lifecycle.close
              : closeSession.lifecycleFactory?.(sessionId);
          if (lifecycleGrant && !closeLifecycle)
            throw new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
          const useLifecycle =
            closeLifecycle && typeof lifecycleGrant === 'string' && lifecycleGrant.trim();
          result = await awaitOboOperation(
            this.trackTerminalWork(
              useLifecycle
                ? closeLifecycle(lifecycleGrant, cleanupSignal)
                : closeSession.close({
                    serverName: closeSession.serverName,
                    serverConfig: closeSession.serverConfig,
                    binding: closeSession.binding,
                    sessionId,
                    cleanupGrant: ended.cleanupGrant ?? '',
                    signal: cleanupSignal,
                  }),
            ),
            cleanupSignal,
          );
        }
      } catch (cause) {
        const recordFailure = await this.recordCleanupOutcome(
          {
            sourceRef,
            ...(ended.cleanupAuthorizationId != null && {
              authorizationId: ended.cleanupAuthorizationId,
            }),
            capabilityId: closeSession.binding.id,
            action: 'close',
            decision: 'allow',
            outcome: 'cleanup_failure',
            safeCode: 'CAPABILITY_CLEANUP_FAILED',
          },
          cleanupSignal,
        );
        failure ??=
          recordFailure ??
          Object.assign(new CapabilityHubError('CAPABILITY_CLEANUP_FAILED'), { cause });
        continue;
      }
      const cleanup = parseCleanupEvidence(result);
      const structured =
        isRecord(result) && isRecord(result.structuredContent)
          ? result.structuredContent
          : undefined;
      const cancelled =
        structured &&
        isRecord(structured.runCancellation) &&
        structured.runCancellation.status === 'cancelled_before_start' &&
        structured.runCancellation.runId === this.runId &&
        !sessionId;
      if (!isVerifiedCleanup(cleanup) && !cancelled) {
        const recordFailure = await this.recordCleanupOutcome(
          {
            sourceRef,
            ...(ended.cleanupAuthorizationId != null && {
              authorizationId: ended.cleanupAuthorizationId,
            }),
            capabilityId: closeSession.binding.id,
            action: 'close',
            decision: 'allow',
            outcome: 'cleanup_failure',
            safeCode: 'CAPABILITY_CLEANUP_FAILED',
            cleanup,
          },
          cleanupSignal,
        );
        failure ??= recordFailure ?? new CapabilityHubError('CAPABILITY_CLEANUP_FAILED');
        continue;
      }
      const recordFailure = await this.recordCleanupOutcome(
        {
          sourceRef,
          ...(ended.cleanupAuthorizationId != null && {
            authorizationId: ended.cleanupAuthorizationId,
          }),
          capabilityId: closeSession.binding.id,
          action: 'close',
          decision: 'allow',
          outcome: 'success',
          ...(cancelled
            ? { runCancellation: { status: 'cancelled_before_start' as const, runId: this.runId } }
            : { cleanup }),
        },
        cleanupSignal,
      );
      if (recordFailure) {
        failure ??= recordFailure;
        continue;
      }
      this.sessions.delete(sourceRef);
      this.closedSources.add(sourceRef);
      if (sessionId) this.rememberVerifiedBrowserSessionClose(sourceRef, sessionId);
    }
    if (failure) {
      throw failure;
    }
  }

  private async recordCleanupOutcome(
    outcome: CapabilityOutcome,
    signal: AbortSignal,
  ): Promise<CapabilityHubError | undefined> {
    try {
      await awaitOboOperation(
        this.trackTerminalWork(
          this.port.recordOutcome({ ...this.context, deadlineAt: undefined }, outcome, { signal }),
        ),
        signal,
      );
      return undefined;
    } catch {
      return new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
  }

  private readSessionId(value: unknown): string | undefined {
    if (!isRecord(value)) {
      return undefined;
    }
    const structured = isRecord(value.structuredContent) ? value.structuredContent : undefined;
    const direct = structured?.session_id ?? value.session_id;
    if (typeof direct === 'string' && direct.trim()) {
      return direct;
    }
    if (Array.isArray(value.content)) {
      for (const block of value.content) {
        if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') {
          continue;
        }
        try {
          const parsed: unknown = JSON.parse(block.text);
          if (
            isRecord(parsed) &&
            typeof parsed.session_id === 'string' &&
            parsed.session_id.trim()
          ) {
            return parsed.session_id;
          }
        } catch {
          continue;
        }
      }
    }
    return undefined;
  }
}

/** Build a run-scoped adapter from dependencies injected at the request boundary. */
export function createCapabilityHubMCPRuntime(
  input: CreateCapabilityHubMCPRuntimeInput,
): CapabilityHubMCPRuntime | undefined {
  if (!input.port || !input.resolveSourceRevision) {
    return undefined;
  }
  if (
    !input.requestId?.trim() ||
    !input.tenantId?.trim() ||
    !input.actorId?.trim() ||
    !input.runId?.trim() ||
    (input.actorKind !== 'user' && input.actorKind !== 'service') ||
    (input.source !== 'chat' &&
      input.source !== 'delegated' &&
      input.source !== 'scheduled' &&
      input.source !== 'browser_ui')
  ) {
    throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
  }
  if (
    input.sessionLifetime != null &&
    (input.sessionLifetime !== 'until_closed' ||
      input.source !== 'browser_ui' ||
      input.actorKind !== 'user' ||
      input.deadlineAt != null)
  ) {
    throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
  }
  const signal = input.signal ?? new AbortController().signal;
  const context: CapabilityExecutionContext = {
    requestId: input.requestId,
    tenantId: input.tenantId,
    actor: { kind: input.actorKind, id: input.actorId },
    runId: input.runId,
    source: input.source,
    ...(input.conversationId != null && { conversationId: input.conversationId }),
    ...(input.projectId != null && { projectId: input.projectId }),
    ...(input.sessionLifetime != null && { sessionLifetime: input.sessionLifetime }),
    ...(input.agentId != null && { agent: { id: input.agentId } }),
    ...(input.deadlineAt != null && { deadlineAt: input.deadlineAt }),
  };
  return new CapabilityHubMCPRuntime({
    port: input.port,
    context,
    control: { signal, ...(input.deadlineAt != null && { deadlineAt: input.deadlineAt }) },
    resolveSourceRevision: input.resolveSourceRevision,
    authorizeBrowserProject: input.authorizeBrowserProject,
  });
}
