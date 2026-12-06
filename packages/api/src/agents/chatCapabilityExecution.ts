import { logger } from '@librechat/data-schemas';
import type {
  CapabilityWhatsAppSendAclAuthority,
  CapabilityWorkExecutionAuthority,
  CapabilityWorkSessionRuntime,
} from '@librechat/data-schemas';
import type {
  WhatsAppCapabilityRequestServices,
  WhatsAppModuleIdentity,
} from '../leaf/whatsapp/capabilityModule';
import type { CapabilityExecutionDiagnosticReporter } from '../actionGovernance/capabilityExecutionDiagnostic';
import type { AgentRunExecutionPort } from './continuation';
import { createCapabilityExecutionDiagnosticReporter } from '../actionGovernance/capabilityExecutionDiagnostic';
import {
  createAgentEmailCapabilityExecution,
  resolveAgentChatToolNames,
} from './emailCapabilityExecution';
import {
  combineCapabilityExecution,
  WHATSAPP_HUB_SEND_TOOL_NAME,
} from './capabilityExecutionBinding';
import { createWhatsAppCapabilityModuleDefinition } from '../leaf/whatsapp/capabilityModule';
import { resolveAgentChatAuthenticatedRequest } from './executionContext';
import { createCapabilityModuleRegistry } from '../mcp/capabilityModule';
import { resolveRequestTenantId } from '../middleware/tenant';
import { createWorkSession } from '../mcp/workSession';

type EmailOptions = Parameters<typeof createAgentEmailCapabilityExecution>[0];

type ChatExecutionOptions = Omit<EmailOptions, 'runtime' | 'responseLocals'> & {
  whatsAppSendPilotTenantId?: string;
  runtime?: CapabilityWorkSessionRuntime;
  responseLocals?: EmailOptions['responseLocals'] & {
    leafWhatsAppCapabilityMaxResultChars?: number;
    leafCapabilityDiagnosticReporter?: CapabilityExecutionDiagnosticReporter;
    leafWhatsAppCapabilityRequestServices?: {
      identity: WhatsAppModuleIdentity;
      createServices(
        maxResultChars: number,
        reportDiagnostic: CapabilityExecutionDiagnosticReporter,
      ): WhatsAppCapabilityRequestServices;
      whatsAppSendAclAuthority: CapabilityWhatsAppSendAclAuthority;
      executionAuthority: CapabilityWorkExecutionAuthority;
    };
  };
};

function ensureDiagnosticReporter(input: ChatExecutionOptions): void {
  const locals = input.responseLocals;
  if (!locals || locals.leafCapabilityDiagnosticReporter) return;
  locals.leafCapabilityDiagnosticReporter = createCapabilityExecutionDiagnosticReporter((record) =>
    logger.info('[CapabilityExecutionDiagnostic]', record),
  );
}

async function createAgentWhatsAppExecution(input: ChatExecutionOptions) {
  const diagnostic = input.responseLocals?.leafCapabilityDiagnosticReporter;
  if (!input.enabled) {
    diagnostic?.({ stage: 'pilot_gate', outcome: 'denied', reason: 'feature_disabled' });
    return undefined;
  }
  if (!input.whatsAppSendPilotTenantId) {
    diagnostic?.({ stage: 'pilot_gate', outcome: 'denied', reason: 'pilot_tenant_unconfigured' });
    return undefined;
  }
  if (resolveRequestTenantId(input.request ?? {}) !== input.whatsAppSendPilotTenantId) {
    diagnostic?.({ stage: 'pilot_gate', outcome: 'denied', reason: 'tenant_mismatch' });
    return undefined;
  }
  diagnostic?.({ stage: 'pilot_gate', outcome: 'allowed' });
  const agentIds = input.agents
    .filter((agent) => resolveAgentChatToolNames(agent).has(WHATSAPP_HUB_SEND_TOOL_NAME))
    .map(({ id }) => id);
  if (!agentIds.length) {
    diagnostic?.({ stage: 'tool_selected', outcome: 'denied', reason: 'agent_ids_none' });
    return undefined;
  }
  diagnostic?.({ stage: 'tool_selected', outcome: 'allowed', reason: 'agent_ids_found' });

  const runtime = input.runtime;
  const source = input.responseLocals?.leafWhatsAppCapabilityRequestServices;
  const maxResultChars = input.responseLocals?.leafWhatsAppCapabilityMaxResultChars;
  if (!runtime || !source || maxResultChars === undefined) {
    diagnostic?.({ stage: 'adapter_select', outcome: 'error', reason: 'adapter_unavailable' });
    throw new Error('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  const authenticated = resolveAgentChatAuthenticatedRequest(input.request);
  const scope = {
    tenantId: authenticated.tenantId,
    userId: authenticated.userId,
    nativeDataScope: authenticated.nativeDataScope,
    conversationId: input.conversationId,
    runId: input.runId,
  };
  const module = createWhatsAppCapabilityModuleDefinition(source.identity);
  const descriptor = module.operations[0].descriptor;
  const reportDiagnostic = input.responseLocals?.leafCapabilityDiagnosticReporter;
  if (!reportDiagnostic) throw new Error('CAPABILITY_DIAGNOSTIC_REPORTER_REQUIRED');
  const services = source.createServices(maxResultChars, reportDiagnostic);
  let registration: Awaited<ReturnType<typeof runtime.ensureWhatsAppSendPilotRegistration>>;
  try {
    registration = await runtime.ensureWhatsAppSendPilotRegistration({
      ...scope,
      agentIds,
      descriptor,
      publicationAuthority: {
        async authorizePublication({ scope: currentScope, agentIds: currentAgentIds }) {
          const nativeScope = currentScope.nativeDataScope;
          if (nativeScope.kind !== 'tenant')
            return { ok: false, error: { code: 'CAPABILITY_DISPATCH_DENIED' } };
          const owner = await services.authorizePublication({
            tenantId: currentScope.tenantId,
            userId: currentScope.userId,
            agentIds: currentAgentIds,
          });
          return owner !== null &&
            owner.riverUserId === currentScope.userId &&
            owner.tenantId === nativeScope.tenantId
            ? { ok: true, value: true }
            : { ok: false, error: { code: 'CAPABILITY_DISPATCH_DENIED' } };
        },
      },
    });
  } catch (error) {
    diagnostic?.({ stage: 'registration_readback', outcome: 'error', reason: 'authority_error' });
    throw error;
  }
  if (!registration.enabled) {
    diagnostic?.({
      stage: 'registration_readback',
      outcome: 'denied',
      reason: 'registration_disabled',
    });
    throw new Error('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  diagnostic?.({ stage: 'registration_readback', outcome: 'allowed' });
  const registry = createCapabilityModuleRegistry([module]);
  let mounted: Awaited<ReturnType<typeof registry.mount>>;
  try {
    mounted = await registry.mount({
      moduleId: module.moduleId,
      tenantId: scope.tenantId,
      requestId: authenticated.requestId,
      scope,
      requestServices: services,
      registrations: runtime.registry,
    });
  } catch (error) {
    diagnostic?.({ stage: 'module_mount', outcome: 'error', reason: 'module_mount_failed' });
    throw error;
  }
  if (!mounted.ok) {
    diagnostic?.({ stage: 'module_mount', outcome: 'denied', reason: 'module_mount_failed' });
    throw new Error('CAPABILITY_AUTHORITY_UNAVAILABLE');
  }
  diagnostic?.({ stage: 'module_mount', outcome: 'allowed' });
  diagnostic?.({ stage: 'adapter_select', outcome: 'allowed' });

  const store = await runtime.createRequestStore({
    whatsAppSendAclAuthority: source.whatsAppSendAclAuthority,
    executionAuthority: source.executionAuthority,
  });
  const enrollment = await store.enrollWhatsAppSendWork({ ...scope, agentIds, descriptor });
  if (!enrollment.ok) throw new Error(enrollment.error.code);
  const allowed = new Set(agentIds);
  const session = await createWorkSession({
    executionEnabled: true,
    store,
    registry: runtime.registry,
    scope: enrollment.value,
    requestId: authenticated.requestId,
    adapters: mounted.adapters,
    unchangedTools: [],
    selection: ({ executingAgentId }) => executingAgentId != null && allowed.has(executingAgentId),
  });
  return Object.freeze({ ...session, managedToolNames: new Set([WHATSAPP_HUB_SEND_TOOL_NAME]) });
}

/** Construct capability execution for the authenticated AgentClient request and resolved run. */
export async function createAgentChatCapabilityExecution(
  input: ChatExecutionOptions,
): Promise<AgentRunExecutionPort | undefined> {
  ensureDiagnosticReporter(input);
  const [email, whatsApp] = await Promise.all([
    createAgentEmailCapabilityExecution(input),
    createAgentWhatsAppExecution(input),
  ]);
  return combineCapabilityExecution(email, whatsApp);
}
