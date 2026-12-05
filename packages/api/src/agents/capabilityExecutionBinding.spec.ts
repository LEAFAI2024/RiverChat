import { createAgentChatCapabilityExecution } from './chatCapabilityExecution';
import { combineCapabilityExecution } from './capabilityExecutionBinding';

function workPort() {
  return {
    requestId: 'request-a',
    runId: 'run-a',
    resolveEnrollment: jest.fn(async () => ({ status: 'unchanged' as const })),
    readReceipt: jest.fn(async () => null),
    invoke: jest.fn(async () => ({ ok: false as const, code: 'CAPABILITY_AUTHORITY_UNAVAILABLE' })),
  };
}

it('checks enrollment and reads the receipt in the same source as dispatch', async () => {
  const email = { ...workPort(), managedToolNames: new Set(['leaf_private_email_search']) };
  const whatsapp = { ...workPort(), managedToolNames: new Set(['leaf_company_whatsapp_send']) };
  const execution = combineCapabilityExecution(email, whatsapp)!;
  const call = {
    toolName: 'leaf_company_whatsapp_send',
    toolCallId: 'sdk-call-a',
    executingAgentId: 'agent-a',
    arguments: { groupId: 'group-a' },
  };

  await execution.resolveEnrollment(call.toolName, call.executingAgentId, call.arguments);
  await execution.invoke(call);
  await execution.readReceipt(call.toolCallId, call.toolName);

  expect(whatsapp.resolveEnrollment).toHaveBeenCalledWith(
    call.toolName,
    call.executingAgentId,
    call.arguments,
  );
  expect(whatsapp.invoke).toHaveBeenCalledWith(call);
  expect(whatsapp.readReceipt).toHaveBeenCalledWith(call.toolCallId);
  expect(email.resolveEnrollment).not.toHaveBeenCalled();
  expect(email.invoke).not.toHaveBeenCalled();
  expect(email.readReceipt).not.toHaveBeenCalled();

  await execution.readReceipt('sdk-call-b', 'leaf_private_email_search');
  expect(email.readReceipt).toHaveBeenCalledWith('sdk-call-b');
});

it('routes Email and WhatsApp tools to distinct same-run WorkSessions', async () => {
  const email = {
    ...workPort(),
    managedEmailSend: true,
    managedToolNames: new Set(['leaf_private_email_search', 'leaf_private_email_send']),
  };
  const whatsapp = { ...workPort(), managedToolNames: new Set(['leaf_company_whatsapp_send']) };
  const execution = combineCapabilityExecution(email, whatsapp)!;

  await execution.invoke({
    toolName: 'leaf_company_whatsapp_send',
    toolCallId: 'wa-call',
    executingAgentId: 'agent-a',
    arguments: {},
  });
  expect(whatsapp.invoke).toHaveBeenCalledTimes(1);
  expect(email.invoke).not.toHaveBeenCalled();
  expect(execution.managedToolNames).toEqual(new Set(['leaf_company_whatsapp_send']));
  expect(execution.managedEmailSend).toBe(true);
});

it('does not fall an unowned WhatsApp tool back to the primary Email port', async () => {
  const email = {
    ...workPort(),
    managedToolNames: new Set(['leaf_private_email_search', 'leaf_private_email_send']),
  };
  const browser = { ...workPort(), managedToolNames: new Set(['browser_saved_login']) };
  const execution = combineCapabilityExecution(email, browser)!;

  await expect(
    execution.invoke({
      toolName: 'leaf_company_whatsapp_send',
      toolCallId: 'wa-call',
      executingAgentId: 'agent-a',
      arguments: {},
    }),
  ).resolves.toEqual({ ok: false, code: 'CAPABILITY_NOT_REGISTERED' });
  expect(email.invoke).not.toHaveBeenCalled();
  expect(browser.invoke).not.toHaveBeenCalled();
});

it('rejects work ports from different authenticated requests', () => {
  const whatsapp = {
    ...workPort(),
    requestId: 'another-request',
    managedToolNames: new Set(['leaf_company_whatsapp_send']),
  };
  expect(() => combineCapabilityExecution(workPort(), whatsapp)).toThrow(
    'CAPABILITY_BINDING_CONFLICT',
  );
});

it('requires native WhatsApp authority only on the opted-in Agent chat route', async () => {
  const input = {
    enabled: true,
    request: { tenantId: 'tenant-a' },
    runId: 'run-a',
    conversationId: 'conversation-a',
    agents: [{ id: 'agent-a', tools: ['leaf_company_whatsapp_send'] }],
  };
  await expect(createAgentChatCapabilityExecution(input)).resolves.toBeUndefined();
  await expect(
    createAgentChatCapabilityExecution({ ...input, whatsAppSendPilotTenantId: 'another-tenant' }),
  ).resolves.toBeUndefined();
  await expect(
    createAgentChatCapabilityExecution({ ...input, whatsAppSendPilotTenantId: 'tenant-a' }),
  ).rejects.toThrow('CAPABILITY_AUTHORITY_UNAVAILABLE');
});

it('reports a tenant pilot mismatch through the request-scoped safe diagnostic sink', async () => {
  const report = jest.fn();
  await createAgentChatCapabilityExecution({
    enabled: true,
    request: { tenantId: 'tenant-a' },
    runId: 'run-a',
    conversationId: 'conversation-a',
    agents: [{ id: 'agent-a', tools: ['leaf_company_whatsapp_send'] }],
    whatsAppSendPilotTenantId: 'tenant-b',
    responseLocals: { leafCapabilityDiagnosticReporter: report },
  });

  expect(report).toHaveBeenCalledWith({
    stage: 'pilot_gate',
    outcome: 'denied',
    reason: 'tenant_mismatch',
  });
});
