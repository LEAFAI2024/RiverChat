import { createOpenIMAgentChatSendPort } from './openIMAgentSend';
import { createAgentMessageTool } from './messageTool';

const call = (id: string, message = 'Hello') => ({
  type: 'tool_call' as const,
  name: 'send_agent_message',
  id,
  args: { recipient: 'Staff Agent', message },
});

it('describes a handoff as a native tool action and keeps status semantics explicit', async () => {
  const send = jest.fn().mockResolvedValue({ serverMsgID: 'server', clientMsgID: 'client' });
  const messageTool = createAgentMessageTool(send, 'agent_master');
  expect(messageTool.description).toContain('after other work');
  expect(messageTool.description).toContain('in recipient');
  expect(messageTool.description).toContain('use "Master Agent"');
  expect(messageTool.description).toContain('server-bound canonical Master');
  expect(messageTool.description).toContain('does not send it');
  expect(messageTool.description).toContain('Unknown means the outcome is unconfirmed');
});

it('returns the actual provider acceptance without claiming recipient delivery', async () => {
  const send = jest.fn().mockResolvedValue({ serverMsgID: 'server', clientMsgID: 'client' });
  const result = await createAgentMessageTool(send, 'agent_master').invoke(call('call-1'));
  expect(send).toHaveBeenCalledWith({
    senderAgentId: 'agent_master',
    recipientAgentName: 'Staff Agent',
    text: 'Hello',
    toolCallId: 'call-1',
  });
  expect(result.content).toBe(JSON.stringify({ status: 'accepted' }));
});

it('keeps an ambiguous send unknown and blocks an identical automatic retry', async () => {
  const send = jest.fn().mockRejectedValue(new Error('private provider details'));
  const messageTool = createAgentMessageTool(send, 'agent_master');
  const first = await messageTool.invoke(call('call-1'));
  expect(first.content).toBe(JSON.stringify({ status: 'unknown' }));
  const retry = await messageTool.invoke(call('call-2'));
  expect(retry.content).toBe(
    JSON.stringify({ status: 'unknown', code: 'PREVIOUS_SEND_UNCONFIRMED' }),
  );
  expect(send).toHaveBeenCalledTimes(1);
  expect(JSON.stringify([first.content, retry.content])).not.toContain('private provider details');
});

it('does not claim acceptance if the transport returns an incomplete receipt', async () => {
  const send = jest.fn().mockResolvedValue({ serverMsgID: '', clientMsgID: 'client' });
  const messageTool = createAgentMessageTool(send, 'agent_master');
  expect((await messageTool.invoke(call('call-1'))).content).toBe(
    JSON.stringify({ status: 'unknown' }),
  );
  expect((await messageTool.invoke(call('call-2'))).content).toContain('PREVIOUS_SEND_UNCONFIRMED');
  expect(send).toHaveBeenCalledTimes(1);
});

it('reports not sent when the real authorization preflight rejects before transport', async () => {
  const remote = jest.fn();
  const port = createOpenIMAgentChatSendPort({
    tenantId: 'tenant',
    senderAgentId: 'agent_master',
    turnId: 'turn',
    isSocialAgentTrigger: false,
    getAgentTenantId: async () => 'tenant',
    findAgentsByName: async () => [{ id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant' }],
    authorizeAgentResource: async () => false,
    send: remote,
  });
  const result = await createAgentMessageTool(port, 'agent_master').invoke(call('call-1'));
  expect(result.content).toBe(JSON.stringify({ status: 'not_sent' }));
  expect(remote).not.toHaveBeenCalled();
});

it('sends a Staff tool result to the server-bound canonical Master', async () => {
  const remote = jest.fn(async (message: { clientMsgID: string }) => ({
    serverMsgID: 'server',
    clientMsgID: message.clientMsgID,
  }));
  const findAgentsByName = jest.fn().mockResolvedValue([]);
  const authorizeAgentResource = jest.fn().mockResolvedValue(true);
  const port = createOpenIMAgentChatSendPort({
    tenantId: 'tenant',
    senderAgentId: 'agent_staff',
    masterAgentId: 'agent_master',
    turnId: 'turn',
    isSocialAgentTrigger: false,
    getAgentTenantId: async () => 'tenant',
    findAgentsByName,
    authorizeAgentResource,
    reserveMessage: async () => ({ release: async () => true }),
    send: remote,
  });

  const result = await createAgentMessageTool(port, 'agent_staff').invoke({
    type: 'tool_call',
    name: 'send_agent_message',
    id: 'call-master',
    args: { recipient: 'Master Agent', message: 'Search result: no matching synthetic file.' },
  });

  expect(result.content).toBe(JSON.stringify({ status: 'accepted' }));
  expect(findAgentsByName).not.toHaveBeenCalled();
  expect(authorizeAgentResource).toHaveBeenCalledWith('agent_master', 'view');
  expect(remote).toHaveBeenCalledWith(
    expect.objectContaining({
      senderAgentId: 'agent_staff',
      recipientAgentId: 'agent_master',
      text: 'Search result: no matching synthetic file.',
    }),
  );
});

it('does not send without a trusted tool call identity or with blank text', async () => {
  const send = jest.fn();
  const messageTool = createAgentMessageTool(send, 'agent_master');
  expect(await messageTool.invoke({ recipient: 'Staff Agent', message: 'Hello' })).toBe(
    JSON.stringify({ status: 'not_sent', code: 'TOOL_CALL_ID_REQUIRED' }),
  );
  const invalid = await messageTool.invoke(call('call-1', ' '));
  expect(invalid.content).toBe(
    JSON.stringify({ status: 'not_sent', code: 'INVALID_MESSAGE_FORMAT' }),
  );
  expect(send).not.toHaveBeenCalled();
});
