import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import type {
  CapabilityExecutionDescriptor,
  CapabilityExecutionScope,
} from 'librechat-data-provider';
import type { WhatsAppWorkSessionEvidenceRefs } from './workSessionEvidence';
import type { WhatsAppCapabilityRequestServices } from './capabilityModule';
import type { WhatsAppActionInput } from './action-tools';
import { createWhatsAppCapabilityModuleDefinition } from './capabilityModule';
import { whatsappMessageSendCapabilityId } from '../capabilities/catalog';

const descriptor: CapabilityExecutionDescriptor = {
  capabilityId: whatsappMessageSendCapabilityId,
  revision: '1',
  operation: 'send',
  effect: 'write',
  executionRole: 'normal',
  sourceKind: 'api',
  sourceRef: 'whatsapp_assigned_company_line',
  sourceRevision: 'source-revision',
  toolName: 'leaf_company_whatsapp_send',
  description: 'Send an approved WhatsApp message through an assigned native line.',
  inputSchema: { type: 'object' },
};

const scope: CapabilityExecutionScope = {
  tenantId: 'tenant-a',
  userId: 'user-a',
  runId: 'run-a',
  conversationId: 'conversation-a',
  nativeDataScope: { kind: 'tenant', tenantId: 'tenant-a' },
};

const nativeInvocation = {
  toolCall: { id: 'sdk-call' },
  configurable: {
    [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['assistant-response', 1000]),
  },
};

const args: WhatsAppActionInput = {
  groupId: '764',
  accountId: '12345678-1234-4234-a234-123456789012',
  chatId: '123@s.whatsapp.net',
  text: 'Hello from the official adapter',
};

const references: WhatsAppWorkSessionEvidenceRefs = {
  operationId: 'persisted-operation',
  attemptId: 'persisted-attempt',
  toolCallId: 'sdk-call',
  outcomeEvidenceRef: 'source-outcome-ref',
  rawEvidenceRef: 'source-raw-ref',
  eventId: 'event-1',
  actionId: 'action-1',
  toolName: 'leaf_company_whatsapp_send',
  status: 'completed',
};

function moduleInput(services: WhatsAppCapabilityRequestServices) {
  return createWhatsAppCapabilityModuleDefinition({
    moduleId: 'whatsapp',
    sourceRef: descriptor.sourceRef,
    sourceRevision: descriptor.sourceRevision,
    descriptor,
  }).operations[0].createAdapter({
    tenantId: scope.tenantId,
    requestId: 'request-a',
    scope,
    requestServices: services,
  });
}

function services(sequence: string[] = []) {
  const value: WhatsAppCapabilityRequestServices = {
    authorizePublication: jest.fn(async () => ({
      tenantId: 'tenant-a',
      riverUserId: 'user-a',
      leafUserId: 'leaf-a',
      sessionId: 'fresh-session',
    })),
    authorizeGroup: jest.fn(async ({ stage }) => {
      sequence.push(`native-${stage}`);
      return {
        tenantId: 'tenant-a',
        riverUserId: 'user-a',
        leafUserId: 'leaf-a',
        sessionId: 'fresh-session',
      };
    }),
    invoke: jest.fn(async (_operation, _input, invocation) => {
      await invocation.beforeExternalDispatch?.();
      sequence.push('provider');
      return { status: 'sent', actionId: references.actionId };
    }),
    readEvidence: jest.fn(async () => references),
    maxResultChars: 10000,
  };
  return value;
}

describe('WhatsApp Capability Hub module adapter', () => {
  test('uses the registered source descriptor and keeps native authorization before the Hub permit', async () => {
    const sequence: string[] = [];
    const source = services(sequence);
    const adapter = moduleInput(source);
    const permitted = await adapter.authorize({
      stage: 'invocation',
      executingAgentId: 'agent-a',
      arguments: args,
      nativeInvocation,
    });
    expect(permitted).toBe(true);

    const result = await adapter.execute({
      arguments: args,
      operationId: references.operationId,
      attemptId: references.attemptId,
      toolCallId: references.toolCallId,
      nativeInvocation,
      beforeDispatch: async () => {
        const allowed = await adapter.authorize({
          stage: 'dispatch',
          executingAgentId: 'agent-a',
          arguments: args,
          nativeInvocation,
        });
        if (!allowed) throw new Error('CAPABILITY_EXECUTION_DENIED');
        sequence.push('hub-permit');
      },
    });

    expect(sequence).toEqual(['native-invocation', 'native-dispatch', 'hub-permit', 'provider']);
    expect(source.invoke).toHaveBeenCalledWith(
      'send',
      args,
      expect.objectContaining({
        toolCallId: 'sdk-call',
        beforeExternalDispatch: expect.any(Function),
        workSession: {
          operationId: references.operationId,
          attemptId: references.attemptId,
          toolCallId: references.toolCallId,
        },
      }),
      10000,
      undefined,
    );
    expect(result).toEqual({
      outcomeEvidenceRef: references.outcomeEvidenceRef,
      rawEvidenceRef: references.rawEvidenceRef,
      value: { status: 'sent', actionId: references.actionId },
    });
  });

  test('returns a terminal source failure through the WorkSession evidence error', async () => {
    const source = services();
    source.invoke = jest.fn(async () => {
      throw new Error('native send rejected');
    });
    source.readEvidence = jest.fn(async () => ({ ...references, status: 'failed' as const }));
    const adapter = moduleInput(source);
    await adapter.authorize({
      stage: 'invocation',
      executingAgentId: 'agent-a',
      arguments: args,
      nativeInvocation,
    });

    await expect(
      adapter.execute({
        arguments: args,
        operationId: references.operationId,
        attemptId: references.attemptId,
        toolCallId: references.toolCallId,
        nativeInvocation,
        beforeDispatch: async () => undefined,
      }),
    ).rejects.toMatchObject({
      name: 'WorkSessionSourceEvidenceError',
      evidence: {
        operationId: references.operationId,
        attemptId: references.attemptId,
        toolCallId: references.toolCallId,
        outcomeEvidenceRef: references.outcomeEvidenceRef,
        rawEvidenceRef: references.rawEvidenceRef,
      },
    });
  });

  test('fails closed when the SDK call ID does not match the persisted WorkSession call', async () => {
    const adapter = moduleInput(services());
    await adapter.authorize({
      stage: 'invocation',
      executingAgentId: 'agent-a',
      arguments: args,
      nativeInvocation,
    });
    await expect(
      adapter.execute({
        arguments: args,
        operationId: references.operationId,
        attemptId: references.attemptId,
        toolCallId: 'different-call',
        nativeInvocation,
        beforeDispatch: async () => undefined,
      }),
    ).rejects.toThrow('WHATSAPP_CAPABILITY_TOOL_CALL_MISMATCH');
  });
});
