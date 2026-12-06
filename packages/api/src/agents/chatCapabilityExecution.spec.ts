import type { CapabilityExecutionDiagnosticReporter } from '../actionGovernance/capabilityExecutionDiagnostic';
import type { WhatsAppCapabilityRequestServices } from '../leaf/whatsapp/capabilityModule';
import type { AgentRunExecutionPort } from './run';
import { whatsappCapabilityModuleIdentity } from '../leaf/whatsapp/capabilityModule';
import { createAgentChatCapabilityExecution } from './chatCapabilityExecution';

type WhatsAppRequestSource = NonNullable<
  NonNullable<
    Parameters<typeof createAgentChatCapabilityExecution>[0]['responseLocals']
  >['leafWhatsAppCapabilityRequestServices']
>;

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

const mockWhatsAppInvoke = jest.fn<
  ReturnType<WhatsAppCapabilityRequestServices['invoke']>,
  Parameters<WhatsAppCapabilityRequestServices['invoke']>
>(async () => ({}));
const mockWhatsAppCreateServices = jest.fn<
  ReturnType<WhatsAppRequestSource['createServices']>,
  Parameters<WhatsAppRequestSource['createServices']>
>(() => ({
  authorizePublication: jest.fn(async () => null),
  authorizeGroup: jest.fn(async () => null),
  invoke: mockWhatsAppInvoke,
  withDispatchContext: jest.fn(async ({ run }) => run()),
  readEvidence: jest.fn(async () => undefined),
  reportDiagnostic: jest.fn(
    (_event: Parameters<CapabilityExecutionDiagnosticReporter>[0]) => undefined,
  ),
  maxResultChars: 128,
}));
const mockWhatsAppRequestSource: WhatsAppRequestSource = {
  identity: whatsappCapabilityModuleIdentity,
  createServices: mockWhatsAppCreateServices,
  whatsAppSendAclAuthority: {
    resolve: jest.fn(async () => ({
      ok: false as const,
      error: { code: 'CAPABILITY_AUTHORITY_UNAVAILABLE' as const },
    })),
  },
  executionAuthority: {
    authorizeDispatch: jest.fn(),
    resolveOutcome: jest.fn(),
    resolveRawCompletion: jest.fn(),
  },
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
  beforeEach(() => {
    mockEmailInvoke.mockClear();
    mockWhatsAppInvoke.mockClear();
    mockWhatsAppCreateServices.mockClear();
  });

  it('records missing WA Agent selection and never routes its call to Email', async () => {
    const report = jest.fn();
    const execution = await createAgentChatCapabilityExecution({
      enabled: true,
      request: { tenantId: 'tenant-a' },
      whatsAppSendPilotTenantId: 'tenant-a',
      runId: 'run-a',
      conversationId: 'conversation-a',
      agents: [{ id: 'agent-a', tools: ['leaf_private_email_send'] }],
      responseLocals: {
        leafCapabilityDiagnosticReporter: report,
        leafWhatsAppCapabilityMaxResultChars: 128,
        leafWhatsAppCapabilityRequestServices: mockWhatsAppRequestSource,
      },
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
    expect(mockWhatsAppCreateServices).not.toHaveBeenCalled();
    expect(mockWhatsAppInvoke).not.toHaveBeenCalled();
  });
});
