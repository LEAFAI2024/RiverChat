import { toJsonSchema } from '@librechat/agents';
import type {
  CapabilityExecutionDescriptor,
  CapabilityExecutionScope,
  CapabilityExecutionWorkScope,
} from 'librechat-data-provider';
import type {
  WhatsAppWorkSessionBinding,
  WhatsAppWorkSessionEvidenceRefs,
} from './workSessionEvidence';
import type {
  CapabilityModuleContext,
  CapabilityModuleDefinition,
} from '../../mcp/capabilityModule';
import type { WhatsAppActionInvocation, WhatsAppActionInput } from './action-tools';
import type { WhatsAppCapabilityDiagnosticReporter } from './capabilityDiagnostic';
import type { WhatsAppExecutionIdentity } from '../../actionGovernance/identity';
import type { WorkSessionAdapter } from '../../mcp/workSession';
import type { WhatsAppActionPort } from './action-tools';
import type { AuthContext } from '../foundation/types';
import { resolveWhatsAppActionInvocation, whatsappActionInputs } from './action-tools';
import { whatsappMessageSendCapabilityId } from '../capabilities/catalog';
import { WorkSessionSourceEvidenceError } from '../../mcp/workSession';

type WhatsAppSendArguments = Readonly<Record<string, unknown>>;

/** Services are supplied by the authenticated WA runtime for one request and captured by mount(). */
export interface WhatsAppCapabilityRequestServices {
  authorizePublication(input: {
    tenantId: string;
    userId: string;
    agentIds: readonly string[];
  }): Promise<AuthContext | null>;
  authorizeGroup(input: {
    stage: 'invocation' | 'dispatch';
    tenantId: string;
    userId: string;
    groupId: string;
    executingAgentId: string;
    nativeInvocation: unknown;
  }): Promise<AuthContext | null>;
  invoke: WhatsAppActionPort;
  withDispatchContext<T>(input: {
    scope: CapabilityExecutionWorkScope;
    binding: WhatsAppWorkSessionBinding;
    groupId: string;
    executingAgentId: string;
    nativeInvocation: unknown;
    run(): Promise<T>;
  }): Promise<T>;
  readEvidence(input: {
    identity: WhatsAppExecutionIdentity;
    binding: WhatsAppWorkSessionBinding;
  }): Promise<WhatsAppWorkSessionEvidenceRefs | undefined>;
  reportDiagnostic?: WhatsAppCapabilityDiagnosticReporter;
  maxResultChars: number;
}

export interface WhatsAppModuleIdentity {
  moduleId: string;
  sourceRef: string;
  sourceRevision: string;
  /** Comes from the canonical registry owner; this module validates rather than inventing it. */
  descriptor: CapabilityExecutionDescriptor;
}

export const whatsappCapabilityModuleIdentity: WhatsAppModuleIdentity = {
  moduleId: 'riverchat.whatsapp.assigned-company-line',
  sourceRef: 'whatsapp_assigned_company_line',
  sourceRevision: 'whatsapp-assigned-line-worksession-v2',
  descriptor: {
    capabilityId: whatsappMessageSendCapabilityId,
    revision: '1',
    operation: 'send',
    effect: 'write',
    executionRole: 'normal',
    sourceKind: 'api',
    sourceRef: 'whatsapp_assigned_company_line',
    sourceRevision: 'whatsapp-assigned-line-worksession-v2',
    toolName: 'leaf_company_whatsapp_send',
    description: 'Send a WhatsApp message through an authorized assigned line.',
    inputSchema: toJsonSchema(whatsappActionInputs.send),
  },
};

function requestServices(context: CapabilityModuleContext): WhatsAppCapabilityRequestServices {
  const value = context.requestServices as Partial<WhatsAppCapabilityRequestServices>;
  if (
    !value ||
    typeof value.authorizePublication !== 'function' ||
    typeof value.authorizeGroup !== 'function' ||
    typeof value.invoke !== 'function' ||
    typeof value.readEvidence !== 'function' ||
    !Number.isSafeInteger(value.maxResultChars) ||
    (value.maxResultChars ?? 0) <= 0
  )
    throw new Error('WHATSAPP_CAPABILITY_REQUEST_SERVICES_REQUIRED');
  return value as WhatsAppCapabilityRequestServices;
}

function isArguments(input: unknown): input is WhatsAppSendArguments {
  return input !== null && typeof input === 'object' && !Array.isArray(input);
}

function executionIdentity(
  scope: CapabilityExecutionScope,
  invocation: WhatsAppActionInvocation,
): WhatsAppExecutionIdentity {
  if (scope.nativeDataScope.kind !== 'tenant')
    throw new Error('WHATSAPP_CAPABILITY_NATIVE_SCOPE_REQUIRED');
  return {
    tenantId: scope.nativeDataScope.tenantId,
    nativeTenantId: scope.nativeDataScope.tenantId,
    generationTenantId: scope.tenantId,
    userId: scope.userId,
    conversationId: scope.conversationId,
    assistantMessageId: invocation.assistantMessageId,
    runEpoch: invocation.runEpoch,
    toolCallId: invocation.toolCallId,
    toolName: invocation.toolName,
    agentId: invocation.agentId,
  };
}

function sameNativeOwner(context: CapabilityModuleContext, owner: AuthContext | null): boolean {
  return (
    owner !== null &&
    owner.riverUserId === context.scope.userId &&
    context.scope.nativeDataScope.kind === 'tenant' &&
    context.scope.nativeDataScope.tenantId === owner.tenantId
  );
}

function adapter(
  context: CapabilityModuleContext,
  descriptor: CapabilityExecutionDescriptor,
): WorkSessionAdapter {
  const services = requestServices(context);
  const buildInvocation = (
    nativeInvocation: unknown,
    executingAgentId: string,
  ): WhatsAppActionInvocation =>
    resolveWhatsAppActionInvocation(nativeInvocation, descriptor.toolName, executingAgentId);
  const parse = (input: WhatsAppSendArguments): WhatsAppActionInput =>
    whatsappActionInputs.send.parse(input);

  return {
    descriptor,
    parse: (input) => {
      if (!isArguments(input)) return { ok: false, code: 'CAPABILITY_ARGUMENTS_INVALID' };
      const parsed = whatsappActionInputs.send.safeParse(input);
      return parsed.success
        ? { ok: true, value: parsed.data as WhatsAppSendArguments }
        : { ok: false, code: 'CAPABILITY_ARGUMENTS_INVALID' };
    },
    authorize: async ({ stage, executingAgentId, arguments: args, nativeInvocation }) => {
      if (stage === 'publication') {
        let owner: AuthContext | null;
        try {
          owner = await services.authorizePublication({
            tenantId: context.tenantId,
            userId: context.scope.userId,
            agentIds: [executingAgentId],
          });
        } catch (error) {
          services.reportDiagnostic?.({ stage: 'publication_authorization', outcome: 'error' });
          throw error;
        }
        if (!sameNativeOwner(context, owner)) {
          services.reportDiagnostic?.({
            stage: 'publication_authorization',
            outcome: 'denied',
            reason: owner ? 'owner_mismatch' : 'owner_unavailable',
          });
          return false;
        }
        services.reportDiagnostic?.({ stage: 'publication_authorization', outcome: 'allowed' });
        return true;
      }
      if (!isArguments(args) || !nativeInvocation || typeof nativeInvocation !== 'object')
        return false;
      let input: WhatsAppActionInput;
      try {
        input = parse(args);
        buildInvocation(nativeInvocation, executingAgentId);
      } catch {
        return false;
      }
      const owner = await services.authorizeGroup({
        stage,
        tenantId: context.tenantId,
        userId: context.scope.userId,
        groupId: input.groupId,
        executingAgentId,
        nativeInvocation,
      });
      if (!sameNativeOwner(context, owner)) return false;
      return true;
    },
    execute: async ({
      arguments: args,
      workId,
      argumentsDigest,
      operationId,
      attemptId,
      toolCallId,
      executingAgentId,
      nativeInvocation,
      signal,
      beforeDispatch,
    }) => {
      if (!isArguments(args) || !nativeInvocation || typeof nativeInvocation !== 'object')
        throw new Error('WHATSAPP_CAPABILITY_NATIVE_INVOCATION_REQUIRED');
      if (!workId?.trim() || !/^[a-f0-9]{64}$/i.test(argumentsDigest) || !executingAgentId?.trim())
        throw new Error('WHATSAPP_CAPABILITY_AUTHORIZATION_REQUIRED');
      const input = parse(args);
      const current = buildInvocation(nativeInvocation, executingAgentId);
      if (current.toolCallId !== toolCallId)
        throw new Error('WHATSAPP_CAPABILITY_TOOL_CALL_MISMATCH');
      const identity = executionIdentity(context.scope, current);
      const binding: WhatsAppWorkSessionBinding = {
        workId,
        runId: context.scope.runId,
        conversationId: context.scope.conversationId,
        argumentsDigest,
        operationId,
        attemptId,
        toolCallId,
        executingAgentId,
      };
      const invocation: WhatsAppActionInvocation = {
        ...current,
        beforeExternalDispatch: beforeDispatch,
        workSession: binding,
      };
      const findEvidence = () => services.readEvidence({ identity, binding });
      let result: object;
      try {
        result = await services.withDispatchContext({
          scope: {
            ...context.scope,
            work: {
              reference: {
                sourceRef: 'riverchat.whatsapp.send-work',
                referenceId: workId,
              },
              revision: '1',
            },
          },
          binding,
          groupId: input.groupId,
          executingAgentId,
          nativeInvocation,
          run: () => services.invoke('send', input, invocation, services.maxResultChars, signal),
        });
      } catch (cause) {
        const evidence = await findEvidence();
        if (evidence && ['completed', 'unconfirmed'].includes(evidence.status))
          throw new WorkSessionSourceEvidenceError(
            {
              operationId,
              attemptId,
              toolCallId,
              outcomeEvidenceRef: evidence.outcomeEvidenceRef,
              rawEvidenceRef: evidence.rawEvidenceRef,
            },
            { cause },
          );
        throw cause;
      }
      const evidence = await findEvidence();
      if (!evidence) throw new Error('WHATSAPP_CAPABILITY_TERMINAL_EVIDENCE_REQUIRED');
      if (evidence.status !== 'completed')
        throw new WorkSessionSourceEvidenceError(
          {
            operationId,
            attemptId,
            toolCallId,
            outcomeEvidenceRef: evidence.outcomeEvidenceRef,
            rawEvidenceRef: evidence.rawEvidenceRef,
          },
          { cause: result },
        );
      return {
        outcomeEvidenceRef: evidence.outcomeEvidenceRef,
        rawEvidenceRef: evidence.rawEvidenceRef,
        // Match the native StructuredTool contract consumed by the Agent host.
        value: JSON.stringify(result),
      };
    },
  };
}

/**
 * Build the WA send module from the exact canonical descriptor supplied by the registry owner.
 * Read operations intentionally remain outside this module until their IDs are approved.
 */
export function createWhatsAppCapabilityModuleDefinition(
  identity: WhatsAppModuleIdentity,
): CapabilityModuleDefinition {
  const { descriptor } = identity;
  if (
    descriptor.capabilityId !== whatsappMessageSendCapabilityId ||
    descriptor.toolName !== 'leaf_company_whatsapp_send' ||
    descriptor.effect !== 'write' ||
    descriptor.sourceKind !== 'api' ||
    descriptor.sourceRef !== identity.sourceRef ||
    descriptor.sourceRevision !== identity.sourceRevision
  )
    throw new Error('WHATSAPP_CAPABILITY_DESCRIPTOR_INVALID');
  return {
    moduleId: identity.moduleId,
    sourceKind: 'api',
    sourceRef: identity.sourceRef,
    sourceRevision: identity.sourceRevision,
    operations: [
      {
        descriptor: {
          ...descriptor,
          inputSchema: toJsonSchema(whatsappActionInputs.send),
        },
        createAdapter: (context) => adapter(context, descriptor),
      },
    ],
  };
}
