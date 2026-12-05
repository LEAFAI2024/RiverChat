import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { parsePrivateEmailSentResult } from 'librechat-data-provider';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import { createPrivateEmailAssistantSendTool, registerPrivateEmailSendTool } from './sendMcp';

const input = {
  action: 'send' as const,
  to: ['customer@example.test'],
  cc: [],
  bcc: [],
  subject: 'Synthetic greeting',
  text: 'Hello',
  attachments: [],
};
const invocation = {
  toolCall: { id: 'call-1' },
  configurable: { [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['response', 5]) },
};
const report = { reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD', score: 17, threshold: 16 };
const sent = {
  folder: 'Sent',
  uid: '42',
  uidValidity: '12',
  mailboxId: 'a'.repeat(24),
  mailboxRevision: 1,
};

it('registers an authenticated send tool without accepting caller-owned mailbox or policy', async () => {
  const server = new McpServer({ name: 'test', version: '1.0.0' });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const port = {
    authorize: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    bindCapabilityAuthorization: jest.fn(),
    send: jest.fn().mockResolvedValue({ ok: true, status: 'sent', report, sent }),
  };
  registerPrivateEmailSendTool(server, port, invocation, 'project', 'conversation');
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const listed = await client.listTools();
    expect(listed.tools[0]).toMatchObject({
      name: 'private_email_send',
      annotations: { readOnlyHint: false, destructiveHint: true },
    });
    expect(listed.tools[0].description).toContain(
      'score at or below the threshold may send automatically',
    );
    expect(listed.tools[0].description).toContain('including requests to write or draft an email');
    expect(listed.tools[0].description).toContain('Assess every outgoing email with CRS once');
    expect(listed.tools[0].description).toContain(
      'user authorization allows the send request but does not bypass CRS',
    );
    expect(listed.tools[0].description).toContain(
      'After an accepted send, reply only with a brief confirmation',
    );
    const result = await client.callTool({ name: 'private_email_send', arguments: input });
    expect(result.content).toEqual([
      { type: 'text', text: 'EMAIL_SEND_ACCEPTED' },
      {
        type: 'text',
        text: 'CRS result: approval required · score 17 · review threshold 16',
      },
    ]);
    expect(result._meta).toMatchObject({ 'leaf.emailCrs': report, 'leaf.emailSent': sent });
    expect(port.send).toHaveBeenCalledWith(input, invocation, expect.any(AbortSignal));
    const invalid = await client.callTool({
      name: 'private_email_send',
      arguments: { ...input, mailboxId: 'other' },
    });
    expect(invalid.isError).toBe(true);
    expect(port.send).toHaveBeenCalledTimes(1);
    port.canUseContext.mockResolvedValueOnce(false);
    const denied = await client.callTool({ name: 'private_email_send', arguments: input });
    expect(denied.isError).toBe(true);
    expect(denied.content).toEqual([{ type: 'text', text: 'EMAIL_SEND_ACCESS_DENIED' }]);
    expect(port.send).toHaveBeenCalledTimes(1);
    port.canUseContext.mockResolvedValueOnce(true);
    port.send.mockRejectedValueOnce(new Error('private provider failure'));
    const uncertain = await client.callTool({ name: 'private_email_send', arguments: input });
    expect(uncertain.content).toEqual([{ type: 'text', text: 'EMAIL_SEND_OUTCOME_UNCERTAIN' }]);
  } finally {
    await client.close();
    await server.close();
  }
});

it('rechecks send authorization at invocation and does not dispatch when authorization is revoked', async () => {
  const port = {
    authorize: jest.fn().mockRejectedValue(new Error('send permission revoked')),
    canUseContext: jest.fn().mockResolvedValue(true),
    bindCapabilityAuthorization: jest.fn(),
    send: jest.fn(),
  };
  const assistant = createPrivateEmailAssistantSendTool(port, 'project', 'conversation');
  const result = await assistant.invoke(
    { type: 'tool_call', id: 'call-1', name: assistant.name, args: input },
    { configurable: invocation.configurable },
  );
  expect(result.status).toBe('error');
  expect(String(result.content)).toContain('EMAIL_SEND_ACCESS_DENIED');
  expect(port.authorize).toHaveBeenCalledTimes(1);
  expect(port.canUseContext).not.toHaveBeenCalled();
  expect(port.send).not.toHaveBeenCalled();
});

it('passes server SDK invocation coordinates and preserves an uncertain outcome', async () => {
  const port = {
    authorize: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    bindCapabilityAuthorization: jest.fn(),
    send: jest.fn().mockResolvedValue({ ok: false, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' }),
  };
  const assistant = createPrivateEmailAssistantSendTool(port, 'project', 'conversation');
  expect(assistant.description).toContain('score at or below the threshold may send automatically');
  expect(assistant.description).toContain('including requests to write or draft an email');
  expect(assistant.description).toContain('Assess every outgoing email with CRS once');
  expect(assistant.description).toContain(
    'user authorization allows the send request but does not bypass CRS',
  );
  expect(assistant.description).toContain(
    'After an accepted send, reply only with a brief confirmation',
  );
  expect(assistant.description).not.toContain('Do not say approval is still required');
  expect(assistant.description).toContain(
    'Do not mention internal tool names, receipt markers, CRS reason codes, inability to recall, or technical caveats unless asked',
  );
  const result = await assistant.invoke(
    { type: 'tool_call', id: 'call-1', name: assistant.name, args: input },
    { configurable: invocation.configurable },
  );
  expect(result.content).toBe('EMAIL_SEND_OUTCOME_UNCERTAIN\nCRS result unavailable');
  expect(result.status).toBe('error');
  expect(port.send).toHaveBeenCalledWith(input, invocation, expect.any(AbortSignal));
});

it('keeps the verified CRS report in a review-required send result', async () => {
  const port = {
    authorize: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    bindCapabilityAuthorization: jest.fn(),
    send: jest.fn().mockResolvedValue({
      ok: false,
      code: 'EMAIL_SEND_APPROVAL_REQUIRED',
      report,
    }),
  };
  const assistant = createPrivateEmailAssistantSendTool(port, 'project', 'conversation');
  const result = await assistant.invoke(
    { type: 'tool_call', id: 'call-1', name: assistant.name, args: input },
    { configurable: invocation.configurable },
  );
  expect(result.content).toBe(
    'EMAIL_SEND_APPROVAL_REQUIRED\nCRS result: approval required · score 17 · review threshold 16',
  );
  expect(result.status).toBe('error');
  expect(port.send).toHaveBeenCalledTimes(1);
});

it('reports missing trusted execution context as unscored without sending', async () => {
  const port = {
    authorize: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    bindCapabilityAuthorization: jest.fn(),
    send: jest.fn(),
  };
  const assistant = createPrivateEmailAssistantSendTool(port, 'project', 'conversation');
  const result = await assistant.invoke({
    type: 'tool_call',
    id: 'call-1',
    name: assistant.name,
    args: input,
  });
  expect(result.content).toBe(
    'EMAIL_SEND_EXECUTION_CONTEXT_INVALID\nCRS score: not evaluated; sending did not start because the trusted execution context is missing.',
  );
  expect(result.status).toBe('error');
  expect(port.send).not.toHaveBeenCalled();
  await expect(assistant.invoke(input)).rejects.toThrow('EMAIL_SEND_EXECUTION_CONTEXT_INVALID');
  expect(port.send).not.toHaveBeenCalled();
});

it('retains accepted outcome when client cleanup fails', async () => {
  const port = {
    authorize: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    bindCapabilityAuthorization: jest.fn(),
    send: jest.fn().mockResolvedValue({ ok: true, status: 'sent' }),
  };
  const close = jest
    .spyOn(Client.prototype, 'close')
    .mockRejectedValueOnce(new Error('synthetic cleanup failure'));
  try {
    const assistant = createPrivateEmailAssistantSendTool(port, 'project', 'conversation');
    const result = await assistant.invoke(
      { type: 'tool_call', id: 'call-1', name: assistant.name, args: input },
      { configurable: invocation.configurable },
    );
    expect(result.content).toBe('EMAIL_SEND_ACCEPTED_CLEANUP_FAILED\nCRS result unavailable');
    expect(result.status).toBe('success');
    expect(port.send).toHaveBeenCalledTimes(1);
  } finally {
    close.mockRestore();
  }
});

it('carries verified archive coordinates through the SDK into the accepted assistant result', async () => {
  const port = {
    authorize: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    bindCapabilityAuthorization: jest.fn(),
    send: jest.fn().mockResolvedValue({ ok: true, status: 'sent', report, sent }),
  };
  const assistant = createPrivateEmailAssistantSendTool(port, 'project', 'conversation');
  const result = await assistant.invoke(
    { type: 'tool_call', id: 'call-1', name: assistant.name, args: input },
    { configurable: invocation.configurable },
  );
  expect(result.status).toBe('success');
  expect(String(result.content)).toContain(
    'EMAIL_SEND_ACCEPTED\nCRS result: approval required · score 17 · review threshold 16',
  );
  expect(String(result.content)).not.toContain('EMAIL_SEND_APPROVAL_REQUIRED');
  expect(String(result.content)).not.toContain('EMAIL_SEND_CONFLICT');
  expect(String(result.content)).not.toContain('approval is still required');
  expect(parsePrivateEmailSentResult(String(result.content))).toEqual(sent);
  expect(port.send).toHaveBeenCalledTimes(1);
});

it('reports a rejected instruction as unscored before dispatch', async () => {
  const port = {
    authorize: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    bindCapabilityAuthorization: jest.fn(),
    send: jest.fn().mockResolvedValue({ ok: false, code: 'EMAIL_SEND_INSTRUCTION_INVALID' }),
  };
  const assistant = createPrivateEmailAssistantSendTool(port, 'project', 'conversation');
  const result = await assistant.invoke(
    { type: 'tool_call', id: 'call-1', name: assistant.name, args: input },
    { configurable: invocation.configurable },
  );
  expect(result.status).toBe('error');
  expect(result.content).toBe(
    'EMAIL_SEND_INSTRUCTION_INVALID\nCRS was not evaluated; email dispatch did not start.',
  );
});
