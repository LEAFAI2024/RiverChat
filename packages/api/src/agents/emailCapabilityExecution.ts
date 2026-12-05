import { isDeepStrictEqual } from 'node:util';
import type {
  CapabilityEmailSendAclAuthority,
  CapabilityWorkSessionRuntime,
} from '@librechat/data-schemas';
import type { CapabilityExecutionScope } from 'librechat-data-provider';
import type { AgentChatRequestSource, AgentChatResolvedGeneration } from './executionContext';
import type { PrivateEmailAssistantPort } from '../leaf/email/assistantTools';
import type { PrivateEmailSendAssistantPort } from '../leaf/email/sendMcp';
import type { AgentRunExecutionPort } from './run';
import {
  privateEmailReadCapabilityModule,
  privateEmailSendCapabilityModule,
} from '../leaf/email/workSessionModule';
import {
  createAgentChatExecutionContextResolver,
  resolveAgentChatAuthenticatedRequest,
} from './executionContext';
import { createPrivateEmailWorkSessionSendEvidenceAuthority } from '../leaf/email/workSessionSendEvidence';
import { createPrivateEmailWorkSessionReadServices } from '../leaf/email/workSessionReadServices';
import { createPrivateEmailWorkSessionSendService } from '../leaf/email/workSessionSendService';
import { createCapabilityModuleRegistry } from '../mcp/capabilityModule';
import { PRIVATE_EMAIL_READ_TOOL_NAMES } from '../leaf/email/toolNames';
import { createWorkSession } from '../mcp/workSession';

export type CapabilityWorkSessionRuntimePort = {
  registry: Pick<
    CapabilityWorkSessionRuntime['registry'],
    'getRegistration' | 'listRegistrations' | 'readRegistryEntry' | 'publishRegistration'
  >;
  initializeIndexes: CapabilityWorkSessionRuntime['initializeIndexes'];
  ensureEmailReadPilotRegistrations: CapabilityWorkSessionRuntime['ensureEmailReadPilotRegistrations'];
  createRequestStore: CapabilityWorkSessionRuntime['createRequestStore'];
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

const sendTool = 'leaf_private_email_send';

export class CapabilityHubAgentEmailError extends Error {
  constructor(
    readonly code: 'CAPABILITY_AUTHORITY_UNAVAILABLE' | 'CAPABILITY_CONTEXT_REQUIRED',
    options?: ErrorOptions,
  ) {
    super(code, options);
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
type AgentEmailExecutionInput = {
  enabled: boolean;
  sendEnabled?: boolean;
  sendPilotTenantId?: string;
  request: AgentEmailRequest;
  responseLocals?: {
    leafPrivateEmailMcpPort?: PrivateEmailAssistantPort;
    leafPrivateEmailWorkSessionSendPorts?: ReadonlyMap<string, PrivateEmailSendAssistantPort>;
  };
  runtime?: CapabilityWorkSessionRuntimePort;
  createEvidence?: CreateEvidence;
  runId: string;
  conversationId: string;
  projectId?: string | null;
  agents: readonly AgentWithTools[];
};

async function createReadExecution(
  input: AgentEmailExecutionInput,
): Promise<AgentRunExecutionPort | undefined> {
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

async function createSendExecution(
  input: AgentEmailExecutionInput,
): Promise<AgentRunExecutionPort | undefined> {
  if (!input.enabled || !input.sendEnabled || !input.sendPilotTenantId) return undefined;
  const agentIds = input.agents
    .filter((agent) => resolveAgentChatToolNames(agent).has(sendTool))
    .map(({ id }) => id);
  if (!agentIds.length) return undefined;
  const authenticated = resolveAgentChatAuthenticatedRequest(input.request);
  if (authenticated.tenantId !== input.sendPilotTenantId) return undefined;
  const { runId, conversationId } = input;
  if (
    !runId ||
    !conversationId ||
    runId.trim() !== runId ||
    conversationId.trim() !== conversationId
  )
    throw new CapabilityHubAgentEmailError('CAPABILITY_CONTEXT_REQUIRED');
  const scope = Object.freeze({
    tenantId: authenticated.tenantId,
    userId: authenticated.userId,
    nativeDataScope: authenticated.nativeDataScope,
    runId,
    conversationId,
  });
  const services = new Map<string, ReturnType<typeof createPrivateEmailWorkSessionSendService>>();
  const ports = input.responseLocals?.leafPrivateEmailWorkSessionSendPorts;
  for (const id of agentIds) {
    const port = ports?.get(id);
    if (!port?.workSession)
      throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE');
    services.set(id, createPrivateEmailWorkSessionSendService(port));
  }
  const port = ports?.get(agentIds[0])?.workSession;
  if (!port || !input.runtime)
    throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  const projectId = input.projectId ?? null;
  const resolveAuthorizedMailbox = async () => {
    const current = await port.resolveAuthorizedMailbox();
    return current.tenantId === scope.tenantId &&
      current.userId === scope.userId &&
      current.conversationId === scope.conversationId &&
      current.projectId === projectId
      ? current
      : null;
  };
  const [{ descriptor }] = privateEmailSendCapabilityModule.operations;
  await input.runtime.initializeIndexes();
  let publicationAuthorized = false;
  try {
    publicationAuthorized = (await resolveAuthorizedMailbox()) !== null;
  } catch {
    publicationAuthorized = false;
  }
  if (!publicationAuthorized)
    throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  const registrationKey = {
    capabilityId: descriptor.capabilityId,
    operation: descriptor.operation,
  };
  const existingRegistration = await input.runtime.registry.readRegistryEntry(
    scope.tenantId,
    registrationKey,
  );
  if (existingRegistration === null) {
    await input.runtime.registry.publishRegistration({
      tenantId: scope.tenantId,
      descriptor,
      enabled: true,
      expectedVersion: null,
    });
  }
  const registration = await input.runtime.registry.readRegistryEntry(
    scope.tenantId,
    registrationKey,
  );
  if (
    !registration ||
    registration.enabled !== true ||
    !isDeepStrictEqual(registration.descriptor, descriptor)
  )
    throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  const emailSendAclAuthority: CapabilityEmailSendAclAuthority = {
    async resolve(enrollment) {
      const denied = { ok: false, error: { code: 'CAPABILITY_DISPATCH_DENIED' } } as const;
      const actual = enrollment.descriptor.descriptor;
      const candidate = enrollment.scope;
      if (
        candidate.tenantId !== scope.tenantId ||
        candidate.userId !== scope.userId ||
        candidate.conversationId !== scope.conversationId ||
        candidate.runId !== scope.runId ||
        candidate.nativeDataScope.kind !== scope.nativeDataScope.kind ||
        (candidate.nativeDataScope.kind === 'tenant' &&
          (scope.nativeDataScope.kind !== 'tenant' ||
            candidate.nativeDataScope.tenantId !== scope.nativeDataScope.tenantId)) ||
        enrollment.agentIds.length !== agentIds.length ||
        new Set(enrollment.agentIds).size !== agentIds.length ||
        enrollment.agentIds.some((id) => !services.has(id)) ||
        !Number.isSafeInteger(enrollment.descriptor.registrationVersion) ||
        enrollment.descriptor.registrationVersion < 1 ||
        actual.capabilityId !== descriptor.capabilityId ||
        actual.revision !== descriptor.revision ||
        actual.operation !== descriptor.operation ||
        actual.toolName !== descriptor.toolName ||
        actual.effect !== descriptor.effect ||
        actual.executionRole !== descriptor.executionRole ||
        actual.sourceKind !== descriptor.sourceKind ||
        actual.sourceRef !== descriptor.sourceRef ||
        actual.sourceRevision !== descriptor.sourceRevision
      )
        return denied;
      try {
        if (!(await resolveAuthorizedMailbox())) return denied;
      } catch {
        return denied;
      }
      return { ok: true, value: { ...enrollment, agentIds: [...enrollment.agentIds] } };
    },
  };
  const { registry } = input.runtime;
  const store = await input.runtime.createRequestStore({
    emailSendAclAuthority,
    executionAuthority: createPrivateEmailWorkSessionSendEvidenceAuthority({
      scope,
      projectId,
      journal: port.journal,
      resolveAuthorizedMailbox,
    }),
  });
  if (typeof store?.enrollEmailSendWork !== 'function')
    throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  const enrollment = await store.enrollEmailSendWork({ ...scope, agentIds, descriptor });
  if (!enrollment.ok)
    throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE', {
      cause: new Error(enrollment.error.code),
    });
  const first = services.get(agentIds[0])!;
  const mounted = await createCapabilityModuleRegistry([privateEmailSendCapabilityModule]).mount({
    moduleId: privateEmailSendCapabilityModule.moduleId,
    tenantId: scope.tenantId,
    requestId: authenticated.requestId,
    scope,
    registrations: registry,
    requestServices: {
      privateEmail: {
        operations: {
          send: {
            ...first,
            async execute(execution: Parameters<typeof first.execute>[0]) {
              const invocation = execution.nativeInvocation as
                | { sdkConfig?: { metadata?: { executingAgentId?: string } } }
                | undefined;
              const service = services.get(invocation?.sdkConfig?.metadata?.executingAgentId ?? '');
              if (!service) throw new Error('CAPABILITY_CONTEXT_MISMATCH');
              return service.execute(execution);
            },
          },
        },
      },
    },
  });
  if (!mounted.ok) throw new CapabilityHubAgentEmailError('CAPABILITY_AUTHORITY_UNAVAILABLE');
  return createWorkSession({
    executionEnabled: true,
    store,
    registry,
    scope: enrollment.value,
    requestId: authenticated.requestId,
    adapters: mounted.adapters,
    unchangedTools: [],
    selection: ({ descriptor: selected, executingAgentId }) =>
      executingAgentId !== undefined &&
      services.has(executingAgentId) &&
      selected.toolName === sendTool,
  });
}

/** Route only Email tool names to Email WorkSessions; unknown tools have no Email fallback. */
export function combineEmailCapabilityExecution(
  read: AgentRunExecutionPort | undefined,
  send: AgentRunExecutionPort | undefined,
): AgentRunExecutionPort | undefined {
  if (!read && !send) return undefined;
  const select = (name: string): AgentRunExecutionPort | undefined => {
    if (name === sendTool) return send;
    if (PRIVATE_EMAIL_READ_TOOL_NAMES.some((readTool) => readTool === name)) return read;
    return undefined;
  };
  const managedToolNames = new Set<string>([
    ...(read ? PRIVATE_EMAIL_READ_TOOL_NAMES : []),
    ...(send ? [sendTool] : []),
  ]);
  return Object.freeze({
    requestId: (send ?? read)!.requestId,
    runId: (send ?? read)!.runId,
    managedEmailSend: send !== undefined,
    managedToolNames,
    nativeInvocation: read?.nativeInvocation,
    invoke: (invocation: Parameters<AgentRunExecutionPort['invoke']>[0]) => {
      const selected = select(invocation.toolName);
      return selected
        ? selected.invoke(invocation)
        : Promise.resolve({ ok: false as const, code: 'CAPABILITY_NOT_REGISTERED' });
    },
    resolveEnrollment: (...args: Parameters<AgentRunExecutionPort['resolveEnrollment']>) => {
      const selected = select(args[0]);
      return selected
        ? selected.resolveEnrollment(...args)
        : Promise.resolve({ status: 'unchanged' as const });
    },
    async readReceipt(toolCallId: string, toolName?: string) {
      if (toolName) return select(toolName)?.readReceipt(toolCallId, toolName) ?? null;
      const [readReceipt, sendReceipt] = await Promise.all([
        read?.readReceipt(toolCallId),
        send?.readReceipt(toolCallId),
      ]);
      if (readReceipt && sendReceipt) throw new Error('CAPABILITY_RECEIPT_SCOPE_AMBIGUOUS');
      return sendReceipt ?? readReceipt ?? null;
    },
  });
}

/** Preserve the same read session while routing send to its own persisted work enrollment. */
export async function createAgentEmailCapabilityExecution(
  input: AgentEmailExecutionInput,
): Promise<AgentRunExecutionPort | undefined> {
  const read = await createReadExecution(input);
  const send = await createSendExecution(input);
  return combineEmailCapabilityExecution(read, send);
}
