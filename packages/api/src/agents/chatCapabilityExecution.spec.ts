import type { AgentRunExecutionPort } from './run';
import { createAgentChatCapabilityExecution } from './chatCapabilityExecution';

const mockEmailInvoke = jest.fn<
  ReturnType<AgentRunExecutionPort['invoke']>,
  Parameters<AgentRunExecutionPort['invoke']>
>(async (_input: Parameters<AgentRunExecutionPort['invoke']>[0]) => ({
  ok: false as const,
  code: 'CAPABILITY_AUTHORITY_UNAVAILABLE',
}));
const mockEmailSendPort: AgentRunExecutionPort = {
  requestId: 'request-a',
  runId: 'run-a',
  invoke: mockEmailInvoke,
  resolveEnrollment: jest.fn(async () => ({ status: 'unchanged' as const })),
  readReceipt: jest.fn(async () => null),
};

jest.mock('./emailCapabilityExecution', () => {
  const actual = jest.requireActual('./emailCapabilityExecution');
  return {
    ...actual,
    createAgentEmailCapabilityExecution: jest.fn(async () =>
      actual.combineEmailCapabilityExecution(undefined, mockEmailSendPort),
    ),
  };
});

describe('Agent chat capability composition', () => {
  beforeEach(() => mockEmailInvoke.mockClear());

  it('records missing WA Agent selection and never routes its call to Email', async () => {
    const report = jest.fn();
    const execution = await createAgentChatCapabilityExecution({
      enabled: true,
      request: { tenantId: 'tenant-a' },
      whatsAppSendPilotTenantId: 'tenant-a',
      runId: 'run-a',
      conversationId: 'conversation-a',
      agents: [{ id: 'agent-a', tools: ['leaf_private_email_send'] }],
      responseLocals: { leafCapabilityDiagnosticReporter: report },
    });

    expect(report).toHaveBeenCalledWith({
      stage: 'pilot_gate',
      outcome: 'allowed',
    });
    expect(report).toHaveBeenCalledWith({
      stage: 'tool_selected',
      outcome: 'denied',
      reason: 'agent_ids_none',
    });
    await expect(
      execution!.invoke({
        toolName: 'leaf_company_whatsapp_send',
        toolCallId: 'wa-call',
        executingAgentId: 'agent-a',
        arguments: {},
      }),
    ).resolves.toEqual({ ok: false, code: 'CAPABILITY_NOT_REGISTERED' });
    expect(mockEmailInvoke).not.toHaveBeenCalled();
  });
});
