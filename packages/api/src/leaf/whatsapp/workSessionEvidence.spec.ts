import type { CapabilityWorkExecutionAuthority } from '@librechat/data-schemas';
import type { ActionLogItem } from 'librechat-data-provider';
import {
  readWhatsAppWorkSessionEvidence,
  resolveWhatsAppWorkSessionCapabilityEvidence,
  resolveWhatsAppWorkSessionEvidenceRef,
  workSessionExecutionEvidence,
  type WhatsAppWorkSessionBinding,
} from './workSessionEvidence';

const identity = {
  tenantId: 'tenant-1',
  userId: 'user-1',
  conversationId: 'conversation-1',
  assistantMessageId: 'assistant-1',
  runEpoch: 123,
  toolCallId: 'tool-call-1',
  toolName: 'leaf_company_whatsapp_messages',
  agentId: 'agent-1',
};
const binding: WhatsAppWorkSessionBinding = {
  workId: 'work-1',
  runId: 'run-1',
  conversationId: identity.conversationId,
  argumentsDigest: 'a'.repeat(64),
  operationId: 'operation-1',
  attemptId: 'attempt-1',
  toolCallId: identity.toolCallId,
  executingAgentId: identity.agentId,
};
const evidence = JSON.stringify({ resultDigest: 'a'.repeat(64), resultCharacters: 12 });
const terminal = {
  eventId: 'action:terminal:1',
  actionId: 'action-1',
  eventType: 'action_completed',
  status: 'completed',
  actorId: identity.agentId,
  toolName: identity.toolName,
  conversationId: identity.conversationId,
  relatedObject: {
    type: 'agent_run',
    id: `${identity.assistantMessageId}:${identity.runEpoch}`,
  },
  attempt: 1,
  executionEvidence: workSessionExecutionEvidence(evidence, binding),
} as ActionLogItem;

describe('WhatsApp WorkSession outbox evidence', () => {
  it('resolves a Hub outcome only from the exact persisted scope and attempt binding', async () => {
    const scope = {
      tenantId: 'identity-tenant',
      userId: identity.userId,
      runId: binding.runId,
      conversationId: identity.conversationId,
      nativeDataScope: { kind: 'tenant' as const, tenantId: identity.tenantId },
      work: {
        reference: { sourceRef: 'riverchat.whatsapp.send-work', referenceId: binding.workId },
        revision: '1',
      },
    };
    const operation = {
      operationId: binding.operationId,
      stepReferenceId: 'step-1',
      executingAgentId: binding.executingAgentId,
      descriptor: {
        capabilityId: 'rc.whatsapp.message.send',
        revision: '1',
        operation: 'send',
        effect: 'write' as const,
        executionRole: 'normal' as const,
        sourceKind: 'api' as const,
        sourceRef: 'whatsapp_assigned_company_line',
        sourceRevision: 'whatsapp-assigned-line-worksession-v2',
        toolName: 'leaf_company_whatsapp_send',
      },
      nativeRetry: { kind: 'unsupported' as const },
    };
    const attempt = {
      operationId: binding.operationId,
      requestId: 'request-1',
      toolCallId: binding.toolCallId,
      argumentsDigest: binding.argumentsDigest,
      attemptId: binding.attemptId,
      runId: binding.runId,
      registrationVersion: 1,
      dispatched: true,
      rawCompletion: { state: 'pending' as const },
    };
    const sendEvent = {
      ...terminal,
      eventId: 'send-terminal-event',
      eventType: 'action_completed',
      status: 'completed',
      toolName: 'leaf_company_whatsapp_send',
      executionEvidence: workSessionExecutionEvidence(evidence, binding),
    } as ActionLogItem;
    const outcomeRef =
      'whatsapp-action-outbox:v2:outcome:' + Buffer.from(sendEvent.eventId).toString('base64url');
    const get = jest.fn(async () => sendEvent);
    const input: Parameters<CapabilityWorkExecutionAuthority['resolveOutcome']>[0] = {
      scope,
      operation,
      attempt,
      authorityRef: 'authority-1',
      evidenceRef: outcomeRef,
    };

    await expect(
      resolveWhatsAppWorkSessionCapabilityEvidence({
        outbox: { get },
        ...input,
        kind: 'outcome',
      }),
    ).resolves.toMatchObject({ event: sendEvent, nativeEvidence: evidence });
    expect(get).toHaveBeenCalledWith({
      tenantId: identity.tenantId,
      userId: identity.userId,
      eventId: 'send-terminal-event',
    });

    await expect(
      resolveWhatsAppWorkSessionCapabilityEvidence({
        outbox: { get },
        ...input,
        scope: { ...scope, runId: 'other-run' },
        kind: 'outcome',
      }),
    ).resolves.toBeUndefined();
  });

  it('reads back a terminal result from the exact scoped outbox run and resolves both refs', async () => {
    const outbox = {
      listRun: jest.fn(async () => [terminal]),
      get: jest.fn(async ({ eventId }: { eventId: string }) =>
        eventId === terminal.eventId ? terminal : null,
      ),
    };
    const result = await readWhatsAppWorkSessionEvidence({
      outbox,
      identity,
      actionId: terminal.actionId,
      binding,
    });

    expect(outbox.listRun).toHaveBeenCalledWith({
      tenantId: identity.tenantId,
      userId: identity.userId,
      conversationId: identity.conversationId,
      assistantMessageId: identity.assistantMessageId,
      runEpoch: identity.runEpoch,
    });
    expect(result).toMatchObject({
      operationId: binding.operationId,
      attemptId: binding.attemptId,
      toolCallId: binding.toolCallId,
      eventId: terminal.eventId,
      actionId: terminal.actionId,
      status: 'completed',
    });
    const resolved = await resolveWhatsAppWorkSessionEvidenceRef({
      outbox,
      identity,
      actionId: terminal.actionId,
      binding,
      reference: result!.rawEvidenceRef,
    });
    expect(resolved).toEqual({ event: terminal, nativeEvidence: evidence });
  });

  it('finds the unique terminal evidence by persisted WorkSession binding', async () => {
    await expect(
      readWhatsAppWorkSessionEvidence({
        outbox: { listRun: async () => [terminal] },
        identity,
        binding,
      }),
    ).resolves.toMatchObject({
      actionId: terminal.actionId,
      eventId: terminal.eventId,
      outcomeEvidenceRef: expect.any(String),
      rawEvidenceRef: expect.any(String),
    });
  });

  it('does not create evidence for a pending outcome and preserves unconfirmed evidence', async () => {
    const pending = {
      ...terminal,
      eventType: 'action_started',
      status: 'running',
    } as ActionLogItem;
    await expect(
      readWhatsAppWorkSessionEvidence({
        outbox: { listRun: async () => [pending] },
        identity,
        actionId: terminal.actionId,
        binding,
      }),
    ).resolves.toBeUndefined();
    const unknown = {
      ...terminal,
      eventType: 'action_unconfirmed',
      status: 'unconfirmed',
    } as ActionLogItem;
    await expect(
      readWhatsAppWorkSessionEvidence({
        outbox: { listRun: async () => [unknown] },
        identity,
        actionId: terminal.actionId,
        binding,
      }),
    ).resolves.toMatchObject({ status: 'unconfirmed' });
  });

  it('rejects conflicting WorkSession IDs for the same native action', async () => {
    const conflicting = {
      ...terminal,
      eventId: 'action:started:2',
      eventType: 'action_started',
      status: 'running',
      executionEvidence: workSessionExecutionEvidence('started', {
        ...binding,
        attemptId: 'attempt-2',
      }),
    } as ActionLogItem;
    await expect(
      readWhatsAppWorkSessionEvidence({
        outbox: { listRun: async () => [terminal, conflicting] },
        identity,
        actionId: terminal.actionId,
        binding,
      }),
    ).rejects.toThrow('WHATSAPP_WORK_SESSION_EVIDENCE_CONFLICT');
  });

  it('rejects mismatched work, run, digest, conversation, or Agent bindings', async () => {
    for (const changed of [
      { workId: 'other-work' },
      { runId: 'other-run' },
      { argumentsDigest: 'b'.repeat(64) },
      { conversationId: 'other-conversation' },
      { executingAgentId: 'other-agent' },
    ]) {
      const conflicting = {
        ...terminal,
        executionEvidence: workSessionExecutionEvidence('evidence', { ...binding, ...changed }),
      } as ActionLogItem;
      await expect(
        readWhatsAppWorkSessionEvidence({
          outbox: { listRun: async () => [conflicting] },
          identity,
          actionId: terminal.actionId,
          binding,
        }),
      ).rejects.toThrow('WHATSAPP_WORK_SESSION_EVIDENCE_CONFLICT');
    }
  });

  it('keeps references scoped and rejects altered or cross-run references', async () => {
    const result = await readWhatsAppWorkSessionEvidence({
      outbox: { listRun: async () => [terminal] },
      identity,
      actionId: terminal.actionId,
      binding,
    });
    const get = jest.fn(async () => null);
    const outbox = { get };
    await expect(
      resolveWhatsAppWorkSessionEvidenceRef({
        outbox,
        identity: { ...identity, conversationId: 'other-conversation' },
        actionId: terminal.actionId,
        binding,
        reference: result!.rawEvidenceRef,
      }),
    ).resolves.toBeUndefined();
    await expect(
      resolveWhatsAppWorkSessionEvidenceRef({
        outbox,
        identity,
        actionId: terminal.actionId,
        binding,
        reference: `${result!.rawEvidenceRef}tampered`,
      }),
    ).resolves.toBeUndefined();
  });

  it('rejects an invalid binding and bounded evidence overflow', () => {
    expect(() =>
      workSessionExecutionEvidence('evidence', { ...binding, operationId: ' invalid' }),
    ).toThrow('WHATSAPP_WORK_SESSION_BINDING_INVALID');
    expect(() => workSessionExecutionEvidence('x'.repeat(2000), binding)).toThrow(
      'WHATSAPP_WORK_SESSION_EVIDENCE_TOO_LARGE',
    );
  });
});
