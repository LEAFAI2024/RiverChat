import type {
  CapabilityEmailReadAclAuthority,
  CapabilityWorkSessionRuntime,
  CapabilityWorkExecutionAuthority,
  CapabilityWorkTransactionMethods,
} from '@librechat/data-schemas';
import type { CapabilityExecutionScope } from 'librechat-data-provider';
import type { AgentChatRequestSource, AgentChatResolvedGeneration } from './executionContext';
import type { PrivateEmailAssistantPort } from '../leaf/email/assistantTools';
import type { AgentRunExecutionPort } from './run';
import {
  createAgentChatExecutionContextResolver,
  resolveAgentChatAuthenticatedRequest,
} from './executionContext';
import { createPrivateEmailWorkSessionReadServices } from '../leaf/email/workSessionReadServices';
import { privateEmailReadCapabilityModule } from '../leaf/email/workSessionModule';
import { createCapabilityModuleRegistry } from '../mcp/capabilityModule';
import { PRIVATE_EMAIL_READ_TOOL_NAMES } from '../leaf/email/toolNames';
import { createWorkSession } from '../mcp/workSession';

export type CapabilityWorkSessionRuntimePort = {
  registry: Pick<CapabilityWorkSessionRuntime['registry'], 'getRegistration' | 'listRegistrations'>;
  ensureEmailReadPilotRegistrations: CapabilityWorkSessionRuntime['ensureEmailReadPilotRegistrations'];
  createRequestStore(input: {
    emailReadAclAuthority: CapabilityEmailReadAclAuthority;
    executionAuthority: CapabilityWorkExecutionAuthority;
  }): Promise<CapabilityWorkTransactionMethods>;
};

type ReadServicesOptions = Parameters<typeof createPrivateEmailWorkSessionReadServices>[0];
type CreateEvidence = ReadServicesOptions['createEvidence'];

export type AgentWithTools = {
  id: string;
  toolDefinitions?: readonly { name?: unknown }[];
  tools?: readonly unknown[];
  toolRegistry?: {
    keys?: () => IterableIterator<unknown>;
    values?: () => IterableIterator<{ name?: unknown }>;
  };
};

type AgentEmailRequest = AgentChatRequestSource & {
  chatProjectContext?: { projectId?: string | null } | null;
};

export class CapabilityHubAgentEmailError extends Error {
  constructor(readonly code: 'CAPABILITY_AUTHORITY_UNAVAILABLE' | 'CAPABILITY_CONTEXT_REQUIRED') {
    super(code);
    this.name = 'CapabilityHubAgentEmailError';
  }
}

export function resolveAgentChatToolNames(agent: AgentWithTools): Set<string> {
  const names = new Set<string>();
  for (const entry of agent.toolDefinitions ?? []) {
    if (typeof entry?.name === 'string') names.add(entry.name);
  }
  for (const item of agent.tools ?? []) {
    if (typeof item === 'string') {
      names.add(item);
    } else if (
      item &&
      typeof item === 'object' &&
      'name' in item &&
      typeof item.name === 'string'
    ) {
      names.add(item.name);
    }
  }
  for (const name of agent.toolRegistry?.keys?.() ?? []) {
    if (typeof name === 'string') names.add(name);
  }
  for (const entry of agent.toolRegistry?.values?.() ?? []) {
    if (typeof entry?.name === 'string') names.add(entry.name);
  }
  return names;
}

function emailReadAgentIds(agents: readonly AgentWithTools[]): string[] {
  return agents
    .filter((agent) => {
      const names = resolveAgentChatToolNames(agent);
      return PRIVATE_EMAIL_READ_TOOL_NAMES.every((name) => names.has(name));
    })
    .map(({ id }) => id);
}

async function ensureEmailReadRegistrations(
  runtime: CapabilityWorkSessionRuntimePort,
  tenantId: string,
): Promise<void> {
  const entries = await runtime.ensureEmailReadPilotRegistrations(
    tenantId,
    privateEmailReadCapabilityModule.operations.map(({ descriptor }) => descriptor),
  );
  if (entries.some(({ enabled }) => !enabled)) {
    throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
}

/**
 * Builds the request/run-scoped Email read path consumed by the real AgentClient createRun call.
 * Identity comes from the original authenticated request and resolved Agent graph. Enrollment,
 * source authority, descriptor readback and operation state remain in their owning stores.
 */
export async function createAgentEmailCapabilityExecution(input: {
  enabled: boolean;
  request: AgentEmailRequest;
  responseLocals?: { leafPrivateEmailMcpPort?: PrivateEmailAssistantPort };
  runtime?: CapabilityWorkSessionRuntimePort;
  createEvidence?: CreateEvidence;
  runId: string;
  conversationId: string;
  projectId?: string | null;
  agents: readonly AgentWithTools[];
}): Promise<AgentRunExecutionPort | undefined> {
  if (!input.enabled) return undefined;
  const publishedAgentIds = emailReadAgentIds(input.agents);
  if (publishedAgentIds.length === 0) return undefined;

  const authenticated = resolveAgentChatAuthenticatedRequest(input.request);
  if (
    !input.runId ||
    !input.conversationId ||
    input.runId.trim() !== input.runId ||
    input.conversationId.trim() !== input.conversationId
  )
    throw new CapabilityHubAgentEmailError('CAPABILITY_CONTEXT_REQUIRED');

  const port = input.responseLocals?.leafPrivateEmailMcpPort;
  if (
    !port ||
    typeof port.authorizeRead !== 'function' ||
    typeof port.canUseContext !== 'function' ||
    typeof port.resolveContext !== 'function' ||
    typeof port.protectConversation !== 'function' ||
    typeof port.read !== 'function'
  )
    throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  if (!input.runtime || typeof input.runtime.createRequestStore !== 'function')
    throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  if (typeof input.createEvidence !== 'function')
    throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE');

  const generation: AgentChatResolvedGeneration = {
    runId: input.runId,
    conversationId: input.conversationId,
    agents: input.agents.map(({ id }) => ({ id })),
  };
  const resolveExecutionContext = createAgentChatExecutionContextResolver({
    request: authenticated,
    generation,
  });
  const nativeInvocation = Object.freeze({
    resolveExecutionContext: (coordinates: { toolCallId: string; executingAgentId: string }) => {
      const context = resolveExecutionContext({
        toolCall: { id: coordinates.toolCallId },
        metadata: { executingAgentId: coordinates.executingAgentId },
      });
      return Object.freeze({ ...context, userId: context.actor.id });
    },
  });

  const scope: CapabilityExecutionScope = Object.freeze({
    tenantId: authenticated.tenantId,
    userId: authenticated.userId,
    nativeDataScope: authenticated.nativeDataScope,
    conversationId: input.conversationId,
    runId: input.runId,
  });
  await ensureEmailReadRegistrations(input.runtime, authenticated.tenantId);
  const projectId = input.projectId ?? null;
  const services = createPrivateEmailWorkSessionReadServices({
    scope,
    projectId,
    port,
    createEvidence: input.createEvidence,
  });
  const store = await input.runtime.createRequestStore({
    emailReadAclAuthority: services.emailReadAclAuthority,
    executionAuthority: services.executionAuthority,
  });
  const enrollment = await store.enrollEmailReadWork({
    ...scope,
    agentIds: publishedAgentIds,
  });
  if (!enrollment.ok) throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE');

  const moduleRegistry = createCapabilityModuleRegistry([privateEmailReadCapabilityModule]);
  const requestServices = {
    privateEmail: {
      operations: { search: services.search, read: services.read },
      readEvidence: services.evidence,
    },
  };
  const mounted = await moduleRegistry.mount({
    moduleId: privateEmailReadCapabilityModule.moduleId,
    tenantId: authenticated.tenantId,
    requestId: authenticated.requestId,
    scope,
    requestServices,
    registrations: input.runtime.registry,
  });
  if (!mounted.ok) throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE');

  const allowedAgentIds = new Set(publishedAgentIds);
  const session = await createWorkSession({
    executionEnabled: true,
    store,
    registry: input.runtime.registry,
    scope: enrollment.value,
    requestId: authenticated.requestId,
    adapters: mounted.adapters,
    unchangedTools: [],
    selection: ({ descriptor, executingAgentId }) =>
      executingAgentId !== undefined &&
      allowedAgentIds.has(executingAgentId) &&
      mounted.descriptors.some(
        (published) =>
          published.capabilityId === descriptor.capabilityId &&
          published.operation === descriptor.operation &&
          published.toolName === descriptor.toolName &&
          published.revision === descriptor.revision,
      ),
  });

  return Object.freeze({ ...session, nativeInvocation });
}
