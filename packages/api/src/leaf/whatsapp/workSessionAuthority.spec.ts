import type { CapabilityWorkExecutionAuthority } from '@librechat/data-schemas';
import type { CapabilityExecutionWorkScope } from 'librechat-data-provider';
import type { WhatsAppCapabilityDiagnosticReporter } from './capabilityDiagnostic';
import { createWhatsAppWorkSessionAuthorities } from './workSessionAuthority';
import { whatsappCapabilityModuleIdentity } from './capabilityModule';

const baseScope = {
  tenantId: 'identity-tenant',
  userId: 'user-a',
  runId: 'run-a',
  conversationId: 'conversation-a',
  nativeDataScope: { kind: 'tenant' as const, tenantId: 'native-tenant' },
};
const workScope: CapabilityExecutionWorkScope = {
  ...baseScope,
  work: {
    reference: { sourceRef: 'riverchat.whatsapp.send-work', referenceId: 'work-a' },
    revision: '1',
  },
};
const binding = {
  workId: 'work-a',
  runId: 'run-a',
  conversationId: 'conversation-a',
  argumentsDigest: 'a'.repeat(64),
  operationId: 'operation-a',
  attemptId: 'attempt-a',
  toolCallId: 'call-a',
  executingAgentId: 'agent-a',
};
const descriptor = (() => {
  const {
    description: _description,
    inputSchema: _inputSchema,
    outputSchema: _outputSchema,
    usage: _usage,
    ...identity
  } = whatsappCapabilityModuleIdentity.descriptor;
  return identity;
})();
const nativeInvocation = { toolCall: { id: 'call-a' }, serverOnly: true };

function context(
  overrides: Partial<Parameters<CapabilityWorkExecutionAuthority['authorizeDispatch']>[0]> = {},
) {
  return {
    scope: workScope,
    operation: {
      operationId: binding.operationId,
      stepReferenceId: 'step-a',
      executingAgentId: binding.executingAgentId,
      descriptor,
      nativeRetry: { kind: 'unsupported' as const },
    },
    attempt: {
      operationId: binding.operationId,
      attemptId: binding.attemptId,
      runId: binding.runId,
      toolCallId: binding.toolCallId,
      argumentsDigest: binding.argumentsDigest,
      dispatched: false,
    },
    authorityRef: 'authority-a',
    ...overrides,
  } as Parameters<CapabilityWorkExecutionAuthority['authorizeDispatch']>[0];
}

function authorities(reportDiagnostic?: WhatsAppCapabilityDiagnosticReporter) {
  const owner = {
    tenantId: 'native-tenant',
    riverUserId: 'user-a',
    leafUserId: 'leaf-a',
    sessionId: 'session-a',
  };
  return createWhatsAppWorkSessionAuthorities({
    identity: whatsappCapabilityModuleIdentity,
    reportDiagnostic,
    authorizePublication: jest.fn(async () => owner),
    authorizeGroup: jest.fn(async () => owner),
    resolveEvidence: jest.fn(async () => ({ eventType: 'action_completed', status: 'completed' })),
  });
}

describe('WhatsApp WorkSession request authority', () => {
  test('reports an invalid enrollment scope using an enum-only diagnostic', async () => {
    const reportDiagnostic = jest.fn();
    const source = authorities(reportDiagnostic);
    await expect(
      source.whatsAppSendAclAuthority.resolve({
        scope: { ...baseScope, tenantId: 'system' },
        agentIds: ['agent-a'],
        descriptor: { descriptor, registrationVersion: 2 },
      }),
    ).resolves.toEqual({
      ok: false,
      error: { code: 'CAPABILITY_DISPATCH_DENIED' },
    });

    expect(reportDiagnostic).toHaveBeenCalledWith({
      stage: 'send_acl_enrollment',
      outcome: 'denied',
      reason: 'scope_invalid',
    });
  });

  test('issues one dispatch proof only for the exact request-local Hub attempt and native group', async () => {
    const source = authorities();
    expect(context().operation.descriptor).toEqual(descriptor);
    const result = await source.withDispatchContext({
      scope: workScope,
      binding,
      groupId: '764',
      executingAgentId: binding.executingAgentId,
      nativeInvocation,
      run: async () => {
        const proof = await source.executionAuthority.authorizeDispatch(context());
        expect(proof.ok).toBe(true);
        const replay = await source.executionAuthority.authorizeDispatch(context());
        expect(replay.ok).toBe(false);
        return proof;
      },
    });
    expect(result).toMatchObject({ ok: true });
    await expect(source.executionAuthority.authorizeDispatch(context())).resolves.toMatchObject({
      ok: false,
    });
  });

  test('denies mismatched calls before native authorization and fails the wrapper closed', async () => {
    const source = authorities();
    const mismatch = context({
      attempt: {
        ...context().attempt,
        toolCallId: 'different-call',
      },
    });
    await expect(
      source.withDispatchContext({
        scope: workScope,
        binding,
        groupId: '764',
        executingAgentId: binding.executingAgentId,
        nativeInvocation,
        run: async () => source.executionAuthority.authorizeDispatch(mismatch),
      }),
    ).rejects.toThrow('WHATSAPP_CAPABILITY_DISPATCH_DENIED');
  });

  test('ACL resolution echoes the exact registered descriptor and server Agent set', async () => {
    const source = authorities();
    await expect(
      source.whatsAppSendAclAuthority.resolve({
        scope: baseScope,
        agentIds: ['agent-a'],
        descriptor: { descriptor, registrationVersion: 2 },
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: {
        scope: baseScope,
        agentIds: ['agent-a'],
        descriptor: { descriptor, registrationVersion: 2 },
      },
    });
    await expect(
      source.whatsAppSendAclAuthority.resolve({
        scope: baseScope,
        agentIds: ['agent-a', 'agent-a'],
        descriptor: { descriptor, registrationVersion: 2 },
      }),
    ).resolves.toMatchObject({ ok: false });
  });
});
