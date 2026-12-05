import type { NativeDataScope } from '@librechat/data-schemas';
import type { CapabilityExecutionContext } from '~/mcp/capabilityHub';
import type { AuthContext } from '~/leaf/foundation/types';
import { getBoundNativeDataScope, resolveRequestTenantId } from '~/middleware/tenant';

const verifiedSessionBrand: unique symbol = Symbol('VerifiedAgentChatNativeSession');

export type AgentChatExecutionContext = Omit<
  CapabilityExecutionContext,
  'actor' | 'source' | 'conversationId' | 'agent'
> & {
  actor: { kind: 'user'; id: string };
  source: 'chat';
  conversationId: string;
  agent: { id: string };
  /** Explicitly bound by native namespace authority; never inferred from identity tenant. */
  nativeDataScope: NativeDataScope;
  toolCallId: string;
  executingAgentId: string;
};

export interface AgentChatAuthenticatedRequest {
  requestId: string;
  tenantId: string;
  userId: string;
  nativeDataScope: NativeDataScope;
}

/** Minimal authenticated Express projection accepted by the request resolver. */
export interface AgentChatRequestSource {
  requestId?: string;
  tenantId?: string;
  user?: {
    id?: string;
    _id?: { toString: () => string };
    tenantId?: string | null;
  } | null;
}

/**
 * An existing LEAF session already verified by the native feature's bridge
 * authority. This value is separate from the generic chat run context because
 * ordinary JWT authentication does not carry a session ID.
 */
export type VerifiedAgentChatNativeSession = Readonly<{
  kind: 'leaf';
  tenantId: string;
  userId: string;
  leafUserId: string;
  sessionId: string;
  [verifiedSessionBrand]: true;
}>;

export interface AgentChatResolvedGeneration {
  /** The run.ts resolvedRunId for this generation. */
  runId: string;
  /** The current conversation after server-side access checks. */
  conversationId: string;
  /** Agent IDs from the server-resolved graph for this generation. */
  agents: readonly { id: string }[];
}

export interface AgentToolRunnableConfig {
  toolCall?: { id?: unknown } | null;
  /** The Agent host overwrites this field from the currently executing graph node. */
  metadata?: { executingAgentId?: unknown } | null;
}

export class AgentExecutionContextError extends Error {
  readonly code = 'AGENT_EXECUTION_CONTEXT_REQUIRED';

  constructor() {
    super('AGENT_EXECUTION_CONTEXT_REQUIRED');
    this.name = 'AgentExecutionContextError';
  }
}

function identity(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    value.trim() === value &&
    !/\p{Cc}/u.test(value)
  );
}

function snapshotNativeDataScope(scope: NativeDataScope): NativeDataScope {
  if (!scope || typeof scope !== 'object') throw new AgentExecutionContextError();

  const keys = Object.keys(scope);
  if (scope.kind === 'absent' && keys.length === 1 && keys[0] === 'kind') {
    return Object.freeze({ kind: 'absent' });
  }
  if (
    scope.kind === 'tenant' &&
    keys.length === 2 &&
    keys.includes('kind') &&
    keys.includes('tenantId') &&
    identity(scope.tenantId)
  ) {
    return Object.freeze({ kind: 'tenant', tenantId: scope.tenantId });
  }

  throw new AgentExecutionContextError();
}

/**
 * Projects identity and native scope from the authenticated request. Scope is
 * read from the middleware's request-bound authority WeakMap, not from ALS or
 * caller-supplied fields. Missing binding is an error; explicit `absent` is kept.
 */
export function resolveAgentChatAuthenticatedRequest(
  request: AgentChatRequestSource,
): AgentChatAuthenticatedRequest {
  const id = request?.user?.id;
  const objectId = request?.user?._id?.toString();
  const userId = id ?? objectId;
  const tenantId = resolveRequestTenantId(request ?? {});
  const nativeDataScope = request ? getBoundNativeDataScope(request) : undefined;

  if (
    !identity(request?.requestId) ||
    !identity(tenantId) ||
    !identity(userId) ||
    (id !== undefined && objectId !== undefined && id !== objectId) ||
    nativeDataScope === undefined
  ) {
    throw new AgentExecutionContextError();
  }

  return Object.freeze({
    requestId: request.requestId,
    tenantId,
    userId,
    nativeDataScope: snapshotNativeDataScope(nativeDataScope),
  });
}

/**
 * Builds a native session resolver from the capability's existing server
 * authority. The callback must return the fresh AuthContext produced by
 * `LeafLoginBridge.context`; raw cookies, body IDs, and Express sessions never
 * enter this contract. The resolver binds that context to the authenticated
 * request principal and fails closed on absence or mismatch.
 */
export function createAgentChatNativeSessionResolver(input: {
  principal: { tenantId: string; userId: string };
  resolveAuthenticatedContext: () => Promise<AuthContext | null | undefined>;
}): () => Promise<VerifiedAgentChatNativeSession> {
  if (!identity(input?.principal?.tenantId) || !identity(input?.principal?.userId)) {
    throw new AgentExecutionContextError();
  }
  const tenantId = input.principal.tenantId;
  const userId = input.principal.userId;

  return async () => {
    const context = await input.resolveAuthenticatedContext();
    if (
      !context ||
      context.tenantId !== tenantId ||
      context.riverUserId !== userId ||
      !identity(context.leafUserId) ||
      !/^[a-f0-9]{64}$/.test(context.sessionId)
    ) {
      throw new AgentExecutionContextError();
    }

    return Object.freeze({
      kind: 'leaf' as const,
      tenantId: context.tenantId,
      userId: context.riverUserId,
      leafUserId: context.leafUserId,
      sessionId: context.sessionId,
      [verifiedSessionBrand]: true as const,
    });
  };
}

/**
 * Creates one request/run-local resolver. Inputs must be projections from the
 * authenticated request and current resolved graph; no model/tool argument is
 * read. Session identity stays at the native capability boundary because the
 * generic Agent JWT has no verified session claim.
 */
export function createAgentChatExecutionContextResolver(input: {
  request: AgentChatAuthenticatedRequest;
  generation: AgentChatResolvedGeneration;
}): (config: AgentToolRunnableConfig) => AgentChatExecutionContext {
  const { request, generation } = input;
  if (
    !identity(request?.requestId) ||
    !identity(request?.tenantId) ||
    !identity(request?.userId) ||
    !identity(generation?.runId) ||
    !identity(generation?.conversationId) ||
    !Array.isArray(generation.agents) ||
    generation.agents.length === 0
  ) {
    throw new AgentExecutionContextError();
  }

  const agentIds = new Set<string>();
  for (const agent of generation.agents) {
    if (!identity(agent?.id) || agentIds.has(agent.id)) throw new AgentExecutionContextError();
    agentIds.add(agent.id);
  }

  const requestId = request.requestId;
  const tenantId = request.tenantId;
  const userId = request.userId;
  const nativeDataScope = snapshotNativeDataScope(request.nativeDataScope);
  const runId = generation.runId;
  const conversationId = generation.conversationId;

  return (config) => {
    const toolCallId = config?.toolCall?.id;
    const executingAgentId = config?.metadata?.executingAgentId;
    if (!identity(toolCallId) || !identity(executingAgentId) || !agentIds.has(executingAgentId)) {
      throw new AgentExecutionContextError();
    }

    return Object.freeze({
      requestId,
      tenantId,
      actor: Object.freeze({ kind: 'user' as const, id: userId }),
      runId,
      conversationId,
      source: 'chat' as const,
      agent: Object.freeze({ id: executingAgentId }),
      nativeDataScope,
      toolCallId,
      executingAgentId,
    });
  };
}
