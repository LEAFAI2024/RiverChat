import type { AgentRunExecutionPort } from './run';
import { combineEmailCapabilityExecution } from './emailCapabilityExecution';

function port(invoke: AgentRunExecutionPort['invoke']): AgentRunExecutionPort {
  return {
    requestId: 'request-a',
    runId: 'run-a',
    invoke,
    resolveEnrollment: jest.fn(async () => ({ status: 'unchanged' as const })),
    readReceipt: jest.fn(async () => null),
  };
}

describe('Email WorkSession routing', () => {
  it('reads Email receipts when no send enrollment exists', async () => {
    const read = port(
      jest.fn<
        ReturnType<AgentRunExecutionPort['invoke']>,
        Parameters<AgentRunExecutionPort['invoke']>
      >(async (_input: Parameters<AgentRunExecutionPort['invoke']>[0]) => ({
        ok: false as const,
        code: 'CAPABILITY_AUTHORITY_UNAVAILABLE',
      })),
    );
    const email = combineEmailCapabilityExecution(read, undefined)!;

    await expect(email.readReceipt('read-call')).resolves.toBeNull();
  });

  it('does not route an unowned WhatsApp tool to an Email send port', async () => {
    const emailInvoke = jest.fn<
      ReturnType<AgentRunExecutionPort['invoke']>,
      Parameters<AgentRunExecutionPort['invoke']>
    >(async (_input: Parameters<AgentRunExecutionPort['invoke']>[0]) => ({
      ok: false as const,
      code: 'CAPABILITY_AUTHORITY_UNAVAILABLE',
    }));
    const send = port(emailInvoke);
    const email = combineEmailCapabilityExecution(undefined, send)!;

    await expect(
      email.invoke({
        toolName: 'leaf_company_whatsapp_send',
        toolCallId: 'wa-call',
        executingAgentId: 'agent-a',
        arguments: {},
      }),
    ).resolves.toEqual({ ok: false, code: 'CAPABILITY_NOT_REGISTERED' });
    expect(emailInvoke).not.toHaveBeenCalled();
  });

  it('routes only the exact Email send tool to the Email send port', async () => {
    const emailInvoke = jest.fn<
      ReturnType<AgentRunExecutionPort['invoke']>,
      Parameters<AgentRunExecutionPort['invoke']>
    >(async (_input: Parameters<AgentRunExecutionPort['invoke']>[0]) => ({
      ok: false as const,
      code: 'CAPABILITY_AUTHORITY_UNAVAILABLE',
    }));
    const send = port(emailInvoke);
    const email = combineEmailCapabilityExecution(undefined, send)!;

    await email.invoke({
      toolName: 'leaf_private_email_send',
      toolCallId: 'email-call',
      executingAgentId: 'agent-a',
      arguments: {},
    });
    expect(emailInvoke).toHaveBeenCalledTimes(1);
  });
});
