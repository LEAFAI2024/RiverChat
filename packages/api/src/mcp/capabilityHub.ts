import { normalizeServerName } from 'librechat-data-provider';
import type { ParsedServerConfig, MCPServerSource } from '~/mcp/types';
import { getMCPServerGeneration } from '~/mcp/generation';

/**
 * RiverChat's injected boundary to the Capability Hub.
 *
 * This module intentionally defines no transport, endpoint, key, or singleton. The
 * deployment supplies a port implementation to the caller that owns the request/run.
 * See docs/riverchat/integrations/capability-hub-runtime-contract-v1.md.
 */

export const CAPABILITY_ERROR_CODES = [
  'CAPABILITY_NOT_REGISTERED',
  'CAPABILITY_DISABLED',
  'CAPABILITY_DENIED',
  'CAPABILITY_CONTEXT_REQUIRED',
  'CAPABILITY_AUTHORITY_UNAVAILABLE',
  'CAPABILITY_REVISION_MISMATCH',
  'CAPABILITY_ACTION_UNMAPPED',
  'CAPABILITY_RUN_REVOKED',
  'CAPABILITY_GRANT_INVALID',
  'CAPABILITY_CLEANUP_FAILED',
] as const;

export type CapabilityErrorCode = (typeof CAPABILITY_ERROR_CODES)[number];

export type CapabilityExecutionContext = {
  requestId: string;
  tenantId: string;
  actor: { kind: 'user' | 'service'; id: string };
  runId: string;
  conversationId?: string;
  source: 'chat' | 'delegated' | 'scheduled' | 'browser_ui';
  agent?: { id: string; revision?: string };
  skill?: { id: string; revision?: string };
  communityId?: string;
  groupId?: string;
  projectId?: string;
  deadlineAt?: string;
  sessionLifetime?: 'until_closed';
};

/** Server-only proof that one current RiverChat request already authorized this exact project scope. */
export type VerifiedBrowserProjectScope = Readonly<{
  tenantId: string;
  actorId: string;
  conversationId: string;
  projectId: string;
}>;

export type CapabilityExecutionControl = {
  signal: AbortSignal;
  deadlineAt?: string;
};

export type CapabilityHubBrowserRunBeginRequest = Omit<
  CapabilityExecutionContext,
  'runId' | 'source' | 'sessionLifetime'
>;

export type CapabilityHubBrowserRunDecision =
  | {
      decision: 'allow';
      runId: string;
      source: 'browser_ui';
      sessionLifetime: 'until_closed';
      policyRevision: string;
    }
  | {
      decision: 'deny';
      code: CapabilityErrorCode;
      policyRevision?: string;
    };

/** Server-only first binding, after the caller freshly verifies conversation access. */
export type CapabilityHubBrowserConversationBindingRequest = {
  version: 1;
  conversationId: string;
  expectedConversationId: null;
  expectedPolicyRevision: string;
};

export type CapabilityHubBrowserConversationBindingDecision =
  | {
      decision: 'allow';
      version: 1;
      runId: string;
      conversationId: string;
      policyRevision: string;
    }
  | { decision: 'deny'; code: CapabilityErrorCode; policyRevision?: string };

/** Runtime identity needed to bind a Hub source alias to one effective MCP source. */
export type CapabilitySourceIdentity = {
  source: MCPServerSource;
  normalizedServerName: string;
  dbId?: string;
  /** Required for DB-backed configs; supplied from trusted resolved config ownership. */
  ownerId?: string;
  /** Source module revision from the deployment registration manifest. */
  sourceRevision: string;
  /** Generation of the effective MCP configuration, recomputed at discovery and call time. */
  serverGeneration: string;
};

/** Resolves a registered implementation revision within an authenticated tenant scope. */
export type CapabilityHubSourceRevisionResolver = (input: {
  tenantId: string;
  serverName: string;
  config: ParsedServerConfig;
}) => { sourceRevision: string; ownerId?: string } | undefined;

export type CapabilityBinding = {
  id: string;
  revision: string;
  sourceKind: 'mcp' | 'api' | 'local';
  /** Opaque Hub-owned source reference. Never expose this value to the model. */
  sourceRef: string;
  /** Source module revision registered against this binding, separate from capability revision. */
  sourceRevision: string;
  /** Explicit source mapping; serverName alone is never a source identity. */
  sourceIdentity: Omit<CapabilitySourceIdentity, 'sourceRevision'>;
  /** Exact operation name in the registered source module. */
  operation: string;
  /** Source action value to the canonical capability ID for split actions. */
  actionMap?: Record<string, string>;
  availability: 'platform';
};

export type CapabilityDecision =
  | { decision: 'allow'; policyRevision: string; grant?: string; authorizationId?: string }
  | {
      decision: 'deny';
      code: CapabilityErrorCode;
      policyRevision?: string;
    };

/** A short-lived Browser transport credential authenticates identity only; it grants no operation. */
export type BrowserTransportDecision =
  | {
      decision: 'allow';
      token: string;
      jti: string;
      expiresAt: string;
      policyRevision: string;
    }
  | {
      decision: 'deny';
      code: CapabilityErrorCode;
      policyRevision?: string;
    };

export type CapabilityAuthorizationRequest = {
  sourceRef: string;
  sourceRevision: string;
  capabilityId: string;
  capabilityRevision: string;
  action: string;
  resourceRef?: string;
  runId: string;
  sessionId?: string;
  viewerAccessRevision?: number;
};

/** Server-resolved Browser source/session for the Viewer ticket control-plane action. */
export type CapabilityHubBrowserViewerTicketRequest = {
  sourceRef: string;
  sourceRevision: string;
  sessionId: string;
  viewerAccessRevision?: number;
};

export const BROWSER_VIEWER_TICKET_CAPABILITY = 'rc.browser.viewer.ticket.issue';
export const BROWSER_VIEWER_INTERACTIVE_TICKET_CAPABILITY =
  'rc.browser.viewer.interactive.ticket.issue';

export function browserViewerTicketCapability(
  source: CapabilityExecutionContext['source'],
): typeof BROWSER_VIEWER_TICKET_CAPABILITY | typeof BROWSER_VIEWER_INTERACTIVE_TICKET_CAPABILITY {
  return source === 'browser_ui'
    ? BROWSER_VIEWER_INTERACTIVE_TICKET_CAPABILITY
    : BROWSER_VIEWER_TICKET_CAPABILITY;
}

export type CapabilityRunEndReason =
  | 'completed'
  | 'cancelled'
  | 'failed'
  | 'timed_out'
  | 'revoked'
  | 'lease_expired';

export type CapabilityCleanupEvidence = {
  verified: boolean;
  contextClosed: boolean;
  profileRemoved: boolean;
  processExitVerified: boolean;
  remainingPids?: number[];
  reasonCode?: string;
  evidenceRef?: string;
};

export type CapabilityOutcome = {
  /** Server-observed session returned by the successful Browser open operation. */
  openedSessionId?: string;
  authorizationId?: string;
  /** Opaque source identity for unambiguous outcome correlation when a run uses multiple sources. */
  sourceRef?: string;
  capabilityId: string;
  action: string;
  decision: 'allow' | 'deny';
  outcome: 'success' | 'failure' | 'cancelled' | 'cleanup_failure';
  safeCode?: CapabilityErrorCode;
  durationMs?: number;
  costEstimate?: number;
  costCurrency?: string;
  cleanup?: CapabilityCleanupEvidence;
  /** Engine-confirmed fence proving this run was cancelled before any browser started. */
  runCancellation?: { runId: string; status: 'cancelled_before_start' };
};

export interface CapabilityHubPort {
  /**
   * Server-only recovery after process-local run state was lost. The authenticated actor is
   * a claim, not proof of ownership: Engine must verify the exact tenant/actor/run before close.
   * Never published as a model tool; no read, control or open authority is returned.
   */
  recoverBrowserRunCleanup?(
    context: CapabilityExecutionContext,
    request: { sourceRef: string; sourceRevision: string },
    control: CapabilityExecutionControl,
  ): Promise<{
    cleanupRequired: true;
    cleanupRunLifecycleGrant: string;
    cleanupAuthorizationId: string;
    policyRevision: string;
  }>;
  /** Second close-only phase for the exact session returned by an authenticated Engine run-stop. */
  recoverBrowserSessionCleanup?(
    context: CapabilityExecutionContext,
    request: {
      sourceRef: string;
      sourceRevision: string;
      sessionId: string;
      cleanupAuthorizationId: string;
    },
    control: CapabilityExecutionControl,
  ): Promise<{ grant: string }>;
  /** Server-only delivery of a committed RiverChat revocation; never a model capability. */
  issueBrowserViewerRevocationGrant?(
    context: CapabilityExecutionContext,
    request: CapabilityHubBrowserViewerTicketRequest & { viewerAccessRevision: number },
    control: CapabilityExecutionControl,
  ): Promise<{ grant: string }>;
  beginRun(
    request: CapabilityHubBrowserRunBeginRequest,
    control: CapabilityExecutionControl,
  ): Promise<CapabilityHubBrowserRunDecision>;
  /** Never expose as a model tool or public route. Context must be authenticated server scope;
   * the caller must freshly confirm this actor can access the target conversation first. */
  bindBrowserRunConversation?(
    context: CapabilityExecutionContext,
    request: CapabilityHubBrowserConversationBindingRequest,
    control: CapabilityExecutionControl,
  ): Promise<CapabilityHubBrowserConversationBindingDecision>;
  listAvailable(
    context: CapabilityExecutionContext,
    control: CapabilityExecutionControl,
  ): Promise<{ registryRevision: string; capabilities: CapabilityBinding[] }>;
  /** Issue an identity-only Browser MCP transport token, never a per-call capability grant. */
  issueBrowserTransport(
    context: CapabilityExecutionContext,
    request: { sourceRef: string; sourceRevision: string },
    control: CapabilityExecutionControl,
  ): Promise<BrowserTransportDecision>;
  /** Issue a short-lived, session-bound grant for RiverChat's server-side Viewer ticket exchange. */
  issueBrowserViewerTicketGrant(
    context: CapabilityExecutionContext,
    request: CapabilityHubBrowserViewerTicketRequest,
    control: CapabilityExecutionControl,
  ): Promise<CapabilityDecision>;
  authorize(
    context: CapabilityExecutionContext,
    request: CapabilityAuthorizationRequest,
    control: CapabilityExecutionControl,
  ): Promise<CapabilityDecision>;
  endRun(
    context: CapabilityExecutionContext,
    request: { reason: CapabilityRunEndReason; sourceRef?: string; sessionId?: string },
    control: CapabilityExecutionControl,
  ): Promise<{
    cleanupRequired: boolean;
    cleanupGrant?: string;
    /** Close-only Engine lifecycle grant; never authorizes MCP operations. */
    cleanupLifecycleGrant?: string;
    /** Close-only grant for an unconfirmed Browser UI opening, scoped to its run. */
    cleanupRunLifecycleGrant?: string;
    cleanupAuthorizationId?: string;
    policyRevision: string;
  }>;
  recordOutcome(
    context: CapabilityExecutionContext,
    outcome: CapabilityOutcome,
    control: CapabilityExecutionControl,
  ): Promise<void>;
}

/** Safe, user-visible Hub failures carry a stable code without upstream details. */
export class CapabilityHubError extends Error {
  public readonly code: CapabilityErrorCode;

  constructor(code: CapabilityErrorCode) {
    super(code);
    this.name = 'CapabilityHubError';
    this.code = code;
  }
}

/** Build source identity only from the resolved, server-side MCP configuration. */
export function createCapabilitySourceIdentity({
  serverName,
  config,
  ownerId,
  sourceRevision,
}: {
  serverName: string;
  config: ParsedServerConfig;
  ownerId?: string;
  /** Trusted revision supplied by the deployment's source registration mapping. */
  sourceRevision: string;
}): CapabilitySourceIdentity {
  if (!config.source || !serverName.trim() || !sourceRevision.trim()) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }

  const dbId = config.dbId?.trim();
  const resolvedOwnerId = ownerId?.trim();
  if (dbId && !resolvedOwnerId) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  if (!dbId && ownerId != null) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }

  return {
    source: config.source,
    normalizedServerName: normalizeServerName(serverName),
    ...(dbId && { dbId }),
    ...(dbId && resolvedOwnerId && { ownerId: resolvedOwnerId }),
    sourceRevision: sourceRevision.trim(),
    serverGeneration: getMCPServerGeneration(config),
  };
}

/**
 * Ensure the Hub-issued alias still maps to this exact effective MCP source.
 * Source tier/name/database owner mismatches mean this alias is not registered
 * for the configured source; revision or config-generation drift invalidates it.
 */
export function assertCapabilityBindingSource(
  binding: CapabilityBinding,
  current: CapabilitySourceIdentity,
): void {
  const registered = binding.sourceIdentity;
  if (
    binding.sourceKind !== 'mcp' ||
    binding.availability !== 'platform' ||
    !binding.id.trim() ||
    !binding.sourceRef.trim() ||
    !binding.sourceRevision.trim() ||
    !binding.operation.trim() ||
    !registered ||
    !registered.normalizedServerName.trim() ||
    !current.sourceRevision.trim() ||
    !registered.serverGeneration.trim()
  ) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }

  if (
    registered.source !== current.source ||
    registered.normalizedServerName !== current.normalizedServerName ||
    registered.dbId !== current.dbId ||
    registered.ownerId !== current.ownerId
  ) {
    throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
  }
  const boundCapabilityIds = [binding.id, ...Object.values(binding.actionMap ?? {})];
  if (boundCapabilityIds.some((id) => typeof id !== 'string' || !id.trim())) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  if (
    boundCapabilityIds.some((id) => id.startsWith('rc.browser.')) &&
    current.source !== 'yaml' &&
    current.source !== 'config'
  ) {
    throw new CapabilityHubError('CAPABILITY_NOT_REGISTERED');
  }
  if (
    binding.sourceRevision !== current.sourceRevision ||
    registered.serverGeneration !== current.serverGeneration
  ) {
    throw new CapabilityHubError('CAPABILITY_REVISION_MISMATCH');
  }
}

/**
 * Resolve an exact source operation against a binding returned by the Hub.
 * Browser's split actions must be present in the Hub-provided action map; this
 * helper never invents capability IDs or treats unknown action kinds as allowed.
 */
export function resolveCapabilityAuthorizationRequest({
  binding,
  operation,
  actionKind,
  runId,
  currentSourceIdentity,
  resourceRef,
  sessionId,
  actionOverride,
}: {
  binding: CapabilityBinding;
  operation: string;
  actionKind?: string;
  runId: string;
  currentSourceIdentity: CapabilitySourceIdentity;
  resourceRef?: string;
  sessionId?: string;
  /** Exact source action name when the source operation name is broader. */
  actionOverride?: string;
}): CapabilityAuthorizationRequest {
  if (!runId.trim()) {
    throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
  }
  if (
    binding.sourceKind !== 'mcp' ||
    binding.availability !== 'platform' ||
    !binding.id.trim() ||
    !binding.revision.trim() ||
    !binding.sourceRef.trim() ||
    !binding.operation.trim()
  ) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  assertCapabilityBindingSource(binding, currentSourceIdentity);
  if (binding.operation !== operation) {
    throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
  }

  let capabilityId = binding.id;
  let action = actionOverride ?? binding.operation;
  if (actionOverride != null && !actionOverride.trim()) {
    throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
  }
  if (binding.actionMap != null) {
    if (
      actionKind == null ||
      !Object.prototype.hasOwnProperty.call(binding.actionMap, actionKind)
    ) {
      throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
    }
    capabilityId = binding.actionMap[actionKind];
    action = actionKind;
    if (typeof capabilityId !== 'string' || !capabilityId.trim()) {
      throw new CapabilityHubError('CAPABILITY_ACTION_UNMAPPED');
    }
  }

  return {
    sourceRef: binding.sourceRef,
    sourceRevision: binding.sourceRevision,
    capabilityId,
    capabilityRevision: binding.revision,
    action,
    runId,
    ...(resourceRef != null && { resourceRef }),
    ...(sessionId != null && { sessionId }),
  };
}

/** Call the injected authority immediately before source dispatch. */
export async function authorizeCapabilityInvocation({
  port,
  context,
  binding,
  currentSourceIdentity,
  request,
  control,
  requiresGrant = false,
}: {
  port: CapabilityHubPort;
  context: CapabilityExecutionContext;
  /** Revalidated against the effective source immediately before the Hub call. */
  binding: CapabilityBinding;
  currentSourceIdentity: CapabilitySourceIdentity;
  request: CapabilityAuthorizationRequest;
  control: CapabilityExecutionControl;
  /** Browser source calls require a fresh one-use Hub grant in addition to allow. */
  requiresGrant?: boolean;
}): Promise<{ policyRevision: string; grant?: string; authorizationId?: string }> {
  if (
    !context.requestId.trim() ||
    !context.tenantId.trim() ||
    !context.actor.id.trim() ||
    !context.runId.trim() ||
    context.runId !== request.runId ||
    !request.capabilityId.trim() ||
    !request.capabilityRevision.trim() ||
    !request.action.trim() ||
    !request.sourceRef.trim() ||
    !request.sourceRevision.trim()
  ) {
    throw new CapabilityHubError('CAPABILITY_CONTEXT_REQUIRED');
  }
  assertCapabilityBindingSource(binding, currentSourceIdentity);
  if (
    request.sourceRef !== binding.sourceRef ||
    request.sourceRevision !== binding.sourceRevision
  ) {
    throw new CapabilityHubError('CAPABILITY_REVISION_MISMATCH');
  }
  control.signal.throwIfAborted();

  let decision: CapabilityDecision;
  try {
    decision = await port.authorize(context, request, control);
  } catch {
    if (control.signal.aborted) {
      control.signal.throwIfAborted();
    }
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }

  if (decision == null || typeof decision !== 'object') {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  if (decision.decision === 'deny') {
    if (!CAPABILITY_ERROR_CODES.includes(decision.code)) {
      throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    }
    throw new CapabilityHubError(decision.code);
  }
  if (
    decision.decision !== 'allow' ||
    typeof decision.policyRevision !== 'string' ||
    !decision.policyRevision.trim() ||
    (decision.grant != null && typeof decision.grant !== 'string') ||
    (decision.authorizationId != null &&
      (typeof decision.authorizationId !== 'string' || !decision.authorizationId.trim()))
  ) {
    throw new CapabilityHubError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  if (
    (requiresGrant || request.capabilityId.startsWith('rc.browser.')) &&
    (typeof decision.grant !== 'string' || !decision.grant.trim())
  ) {
    throw new CapabilityHubError('CAPABILITY_GRANT_INVALID');
  }

  return {
    policyRevision: decision.policyRevision,
    ...(decision.grant != null && { grant: decision.grant }),
    ...(decision.authorizationId != null && { authorizationId: decision.authorizationId }),
  };
}
