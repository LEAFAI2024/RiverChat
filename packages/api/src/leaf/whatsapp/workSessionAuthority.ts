import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { capabilityExecutionIdentitySchema } from 'librechat-data-provider';
import type {
  CapabilityWhatsAppSendAclAuthority,
  CapabilityWorkExecutionAuthority,
} from '@librechat/data-schemas';
import type {
  CapabilityExecutionDescriptor,
  CapabilityExecutionWorkScope,
} from 'librechat-data-provider';
import type { WhatsAppCapabilityDiagnosticReporter } from './capabilityDiagnostic';
import type { WhatsAppWorkSessionBinding } from './workSessionEvidence';
import type { WhatsAppModuleIdentity } from './capabilityModule';
import type { AuthContext } from '../foundation/types';
import { FoundationError } from '../foundation/types';

type NativeContext = Parameters<CapabilityWorkExecutionAuthority['authorizeDispatch']>[0];
type WorkBaseScope = Omit<CapabilityExecutionWorkScope, 'work'>;
type DispatchKey = string;

interface PendingDispatch {
  scope: CapabilityExecutionWorkScope;
  binding: WhatsAppWorkSessionBinding;
  groupId: string;
  executingAgentId: string;
  nativeInvocation: unknown;
  consumed: boolean;
}

export interface WhatsAppDispatchContext<T = unknown> {
  scope: CapabilityExecutionWorkScope;
  binding: WhatsAppWorkSessionBinding;
  groupId: string;
  executingAgentId: string;
  nativeInvocation: unknown;
  run(): Promise<T>;
}

export interface WhatsAppWorkSessionAuthorityOptions {
  identity: WhatsAppModuleIdentity;
  reportDiagnostic?: WhatsAppCapabilityDiagnosticReporter;
  authorizePublication(input: {
    scope: WorkBaseScope;
    agentIds: readonly string[];
    descriptor: Readonly<CapabilityExecutionDescriptor>;
  }): Promise<AuthContext | null>;
  authorizeGroup(input: {
    identityTenantId: string;
    nativeTenantId: string;
    userId: string;
    groupId: string;
    executingAgentId: string;
    nativeInvocation: unknown;
  }): Promise<AuthContext | null>;
  resolveEvidence(input: {
    scope: NativeContext['scope'];
    operation: NativeContext['operation'];
    attempt: NativeContext['attempt'];
    authorityRef: NativeContext['authorityRef'];
    evidenceRef: string;
    kind: 'outcome' | 'raw';
  }): Promise<{ eventType: string; status: string } | undefined>;
}

const denied = { ok: false as const, error: { code: 'CAPABILITY_DISPATCH_DENIED' as const } };
const moduleWorkSourceRef = 'riverchat.whatsapp.send-work';
const moduleWorkRevision = '1';

function key(input: { operationId: string; attemptId: string; toolCallId: string }): DispatchKey {
  return JSON.stringify([input.operationId, input.attemptId, input.toolCallId]);
}

function descriptorIdentity(descriptor: CapabilityExecutionDescriptor) {
  const {
    description: _description,
    inputSchema: _inputSchema,
    outputSchema: _outputSchema,
    usage: _usage,
    ...identity
  } = descriptor;
  return identity;
}

function baseScopeAllowed(scope: WorkBaseScope): boolean {
  return (
    scope.tenantId !== 'system' &&
    scope.nativeDataScope.kind === 'tenant' &&
    scope.nativeDataScope.tenantId.trim() === scope.nativeDataScope.tenantId
  );
}

function workScopeAllowed(scope: CapabilityExecutionWorkScope): boolean {
  return (
    baseScopeAllowed(scope) &&
    scope.work.reference.sourceRef === moduleWorkSourceRef &&
    scope.work.revision === moduleWorkRevision
  );
}

function sameWorkScope(
  left: CapabilityExecutionWorkScope,
  right: CapabilityExecutionWorkScope,
): boolean {
  return (
    left.tenantId === right.tenantId &&
    left.userId === right.userId &&
    left.runId === right.runId &&
    left.conversationId === right.conversationId &&
    left.nativeDataScope.kind === right.nativeDataScope.kind &&
    left.nativeDataScope.kind === 'tenant' &&
    right.nativeDataScope.kind === 'tenant' &&
    left.nativeDataScope.tenantId === right.nativeDataScope.tenantId &&
    left.work.reference.sourceRef === right.work.reference.sourceRef &&
    left.work.reference.referenceId === right.work.reference.referenceId &&
    left.work.revision === right.work.revision
  );
}

function sameBinding(context: NativeContext, pending: PendingDispatch): boolean {
  return (
    sameWorkScope(context.scope, pending.scope) &&
    context.operation.operationId === pending.binding.operationId &&
    context.operation.executingAgentId === pending.executingAgentId &&
    context.attempt.operationId === pending.binding.operationId &&
    context.attempt.attemptId === pending.binding.attemptId &&
    context.attempt.toolCallId === pending.binding.toolCallId &&
    context.attempt.argumentsDigest === pending.binding.argumentsDigest &&
    context.attempt.runId === pending.binding.runId
  );
}

export function createWhatsAppWorkSessionAuthorities(
  options: WhatsAppWorkSessionAuthorityOptions,
): {
  whatsAppSendAclAuthority: CapabilityWhatsAppSendAclAuthority;
  executionAuthority: CapabilityWorkExecutionAuthority;
  withDispatchContext<T>(input: WhatsAppDispatchContext<T>): Promise<T>;
} {
  const pending = new Map<DispatchKey, PendingDispatch>();
  const used = new Set<DispatchKey>();
  const expectedDescriptor = capabilityExecutionIdentitySchema.parse(
    descriptorIdentity(options.identity.descriptor),
  );
  const matchesIdentity = (value: unknown): boolean => {
    const parsed = capabilityExecutionIdentitySchema.safeParse(value);
    return parsed.success && isDeepStrictEqual(parsed.data, expectedDescriptor);
  };

  const whatsAppSendAclAuthority: CapabilityWhatsAppSendAclAuthority = {
    async resolve(input) {
      const scope = input.scope as WorkBaseScope;
      const agentIds = input.agentIds;
      const reportDenied = (
        reason:
          | 'scope_invalid'
          | 'agent_set_invalid'
          | 'descriptor_invalid'
          | 'registration_version_invalid',
      ) => {
        options.reportDiagnostic?.({
          stage: 'send_acl_enrollment',
          outcome: 'denied',
          reason,
        });
        return denied;
      };
      if (!baseScopeAllowed(scope)) return reportDenied('scope_invalid');
      if (
        !Array.isArray(agentIds) ||
        agentIds.length < 1 ||
        agentIds.length > 128 ||
        agentIds.some((id) => !id || id !== id.trim()) ||
        new Set(agentIds).size !== agentIds.length
      )
        return reportDenied('agent_set_invalid');
      if (
        !Number.isSafeInteger(input.descriptor.registrationVersion) ||
        input.descriptor.registrationVersion < 1
      )
        return reportDenied('registration_version_invalid');
      if (!matchesIdentity(input.descriptor.descriptor)) return reportDenied('descriptor_invalid');
      const owner = await options.authorizePublication({
        scope,
        agentIds,
        descriptor: options.identity.descriptor,
      });
      if (!owner) {
        options.reportDiagnostic?.({
          stage: 'send_acl_enrollment',
          outcome: 'denied',
          reason: 'owner_unavailable',
        });
        return denied;
      }
      if (
        scope.nativeDataScope.kind !== 'tenant' ||
        owner.tenantId !== scope.nativeDataScope.tenantId ||
        owner.riverUserId !== scope.userId
      ) {
        options.reportDiagnostic?.({
          stage: 'send_acl_enrollment',
          outcome: 'denied',
          reason: 'owner_mismatch',
        });
        return denied;
      }
      options.reportDiagnostic?.({ stage: 'send_acl_enrollment', outcome: 'allowed' });
      return {
        ok: true as const,
        value: {
          scope: structuredClone(scope),
          agentIds: [...agentIds],
          descriptor: structuredClone(input.descriptor),
        },
      };
    },
  };

  const executionAuthority: CapabilityWorkExecutionAuthority = {
    async authorizeDispatch(context) {
      const dispatchKey = key({
        operationId: context.operation.operationId,
        attemptId: context.attempt.attemptId,
        toolCallId: context.attempt.toolCallId,
      });
      const entry = pending.get(dispatchKey);
      if (
        !entry ||
        entry.consumed ||
        used.has(dispatchKey) ||
        context.attempt.dispatched ||
        context.attempt.dispatchAuthorizationRef !== undefined ||
        context.scope.nativeDataScope.kind !== 'tenant' ||
        !workScopeAllowed(context.scope) ||
        !matchesIdentity(context.operation.descriptor) ||
        !sameBinding(context, entry)
      ) {
        return denied;
      }

      // Claim synchronously before awaiting the current native session/group authorization.
      entry.consumed = true;
      const owner = await options.authorizeGroup({
        identityTenantId: context.scope.tenantId,
        nativeTenantId: context.scope.nativeDataScope.tenantId,
        userId: context.scope.userId,
        groupId: entry.groupId,
        executingAgentId: entry.executingAgentId,
        nativeInvocation: entry.nativeInvocation,
      });
      if (
        !owner ||
        owner.tenantId !== context.scope.nativeDataScope.tenantId ||
        owner.riverUserId !== context.scope.userId
      )
        return denied;
      return {
        ok: true as const,
        value: {
          scope: context.scope,
          operation: context.operation,
          attemptId: context.attempt.attemptId,
          argumentsDigest: context.attempt.argumentsDigest,
          authorityRef: context.authorityRef,
          authorizationRef: `whatsapp-dispatch:v1:${randomUUID()}`,
        },
      };
    },
    async resolveOutcome(context) {
      const resolved = await options.resolveEvidence({ ...context, kind: 'outcome' });
      if (!resolved) return denied;
      const completed =
        resolved.eventType === 'action_completed' && resolved.status === 'completed';
      const uncertain =
        resolved.eventType === 'action_unconfirmed' && resolved.status === 'unconfirmed';
      if (!completed && !uncertain) return denied;
      const disposition = completed
        ? { status: 'succeeded' as const, effect: 'accepted' as const, retry: 'never' as const }
        : {
            status: 'uncertain' as const,
            effect: 'unknown' as const,
            retry: 'reconcile_only' as const,
            code: 'WHATSAPP_SEND_UNCERTAIN',
          };
      return {
        ok: true as const,
        value: {
          scope: context.scope,
          operationId: context.operation.operationId,
          attemptId: context.attempt.attemptId,
          toolCallId: context.attempt.toolCallId,
          argumentsDigest: context.attempt.argumentsDigest,
          evidenceRef: context.evidenceRef,
          disposition,
        },
      };
    },
    async resolveRawCompletion(context) {
      const resolved = await options.resolveEvidence({ ...context, kind: 'raw' });
      if (!resolved) return denied;
      return {
        ok: true as const,
        value: {
          scope: context.scope,
          operationId: context.operation.operationId,
          attemptId: context.attempt.attemptId,
          toolCallId: context.attempt.toolCallId,
          argumentsDigest: context.attempt.argumentsDigest,
          evidenceRef: context.evidenceRef,
        },
      };
    },
  };

  return {
    whatsAppSendAclAuthority,
    executionAuthority,
    async withDispatchContext<T>(input: WhatsAppDispatchContext<T>): Promise<T> {
      const dispatchKey = key(input.binding);
      if (
        used.has(dispatchKey) ||
        pending.has(dispatchKey) ||
        pending.size >= 128 ||
        !workScopeAllowed(input.scope) ||
        input.binding.runId !== input.scope.runId ||
        input.binding.conversationId !== input.scope.conversationId ||
        input.binding.workId !== input.scope.work.reference.referenceId ||
        input.binding.executingAgentId !== input.executingAgentId ||
        !/^[1-9][0-9]*$/.test(input.groupId) ||
        !input.nativeInvocation ||
        typeof input.nativeInvocation !== 'object'
      )
        throw new FoundationError('WHATSAPP_CAPABILITY_DISPATCH_DENIED');

      const entry: PendingDispatch = {
        scope: structuredClone(input.scope),
        binding: structuredClone(input.binding),
        groupId: input.groupId,
        executingAgentId: input.executingAgentId,
        nativeInvocation: input.nativeInvocation,
        consumed: false,
      };
      pending.set(dispatchKey, entry);
      try {
        const result = await input.run();
        if (!entry.consumed) throw new FoundationError('WHATSAPP_CAPABILITY_DISPATCH_DENIED');
        return result;
      } finally {
        pending.delete(dispatchKey);
        used.add(dispatchKey);
        while (used.size > 4096) used.delete(used.values().next().value as DispatchKey);
      }
    },
  };
}
