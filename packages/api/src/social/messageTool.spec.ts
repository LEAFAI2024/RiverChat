import { toJsonSchema } from '@librechat/agents';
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
  expect(first.content).toBe(
    JSON.stringify({ status: 'unknown', code: 'SEND_OUTCOME_UNCONFIRMED' }),
  );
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
    JSON.stringify({ status: 'unknown', code: 'RECEIPT_UNCONFIRMED' }),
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
  expect(result.content).toBe(
    JSON.stringify({ status: 'not_sent', code: 'SOCIAL_AGENT_DM_UNAUTHORIZED' }),
  );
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

it('exposes the UTF-8 byte contract in the model-facing JSON schema', () => {
  const messageTool = createAgentMessageTool(jest.fn(), 'agent_master');
  expect(JSON.stringify(toJsonSchema(messageTool.schema))).toContain(
    'at most 4096 UTF-8 bytes, not characters',
  );
});

it.each(['a'.repeat(4096), '中'.repeat(1365) + 'a', '😀'.repeat(1024)])(
  'sends an exact 4096-byte message without changing it',
  async (message) => {
    const send = jest.fn().mockResolvedValue({ serverMsgID: 'server', clientMsgID: 'client' });
    expect(Buffer.byteLength(message, 'utf8')).toBe(4096);
    const result = await createAgentMessageTool(send, 'agent_master').invoke(
      call('boundary', message),
    );
    expect(result.content).toBe(JSON.stringify({ status: 'accepted' }));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: message }));
  },
);

it.each(['a'.repeat(4097), '中'.repeat(1365) + 'ab', '😀'.repeat(1025)])(
  'rejects oversized UTF-8 content without sending, truncating, or blocking a corrected message',
  async (message) => {
    const send = jest.fn().mockResolvedValue({ serverMsgID: 'server', clientMsgID: 'client' });
    const messageTool = createAgentMessageTool(send, 'agent_master');
    const rejected = await messageTool.invoke(call('oversized', message));
    expect(rejected.content).toBe(
      JSON.stringify({ status: 'not_sent', code: 'INVALID_MESSAGE_FORMAT' }),
    );
    expect(send).not.toHaveBeenCalled();
    const corrected = await messageTool.invoke(call('corrected', 'Complete concise result.'));
    expect(corrected.content).toBe(JSON.stringify({ status: 'accepted' }));
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it('does not treat an unbranded error with an authorized-looking message as proof of non-send', async () => {
  const send = jest.fn().mockRejectedValue(new Error('SOCIAL_AGENT_DM_UNAUTHORIZED'));
  const result = await createAgentMessageTool(send, 'agent_master').invoke(call('unbranded'));
  expect(result.content).toBe(
    JSON.stringify({ status: 'unknown', code: 'SEND_OUTCOME_UNCONFIRMED' }),
  );
});

it('reports a fixed precheck code when a directory lookup fails without disclosing provider text', async () => {
  const remote = jest.fn();
  const port = createOpenIMAgentChatSendPort({
    tenantId: 'tenant',
    senderAgentId: 'agent_master',
    turnId: 'turn',
    isSocialAgentTrigger: false,
    getAgentTenantId: async () => 'tenant',
    findAgentsByName: async () => {
      throw new Error('private lookup response');
    },
    authorizeAgentResource: async () => true,
    send: remote,
  });
  const result = await createAgentMessageTool(port, 'agent_master').invoke(call('lookup-failed'));
  expect(result.content).toBe(
    JSON.stringify({ status: 'not_sent', code: 'SOCIAL_AGENT_DM_PRECHECK_FAILED' }),
  );
  expect(result.content).not.toContain('private lookup response');
  expect(remote).not.toHaveBeenCalled();
});

it('reports the missing durable send fence before transport', async () => {
  const remote = jest.fn();
  const port = createOpenIMAgentChatSendPort({
    tenantId: 'tenant',
    senderAgentId: 'agent_master',
    turnId: 'turn',
    isSocialAgentTrigger: false,
    getAgentTenantId: async () => 'tenant',
    findAgentsByName: async () => [{ id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant' }],
    authorizeAgentResource: async () => true,
    send: remote,
  });
  const result = await createAgentMessageTool(port, 'agent_master').invoke(call('missing-fence'));
  expect(result.content).toBe(
    JSON.stringify({ status: 'not_sent', code: 'SOCIAL_AGENT_DM_FENCE_UNAVAILABLE' }),
  );
  expect(remote).not.toHaveBeenCalled();
});
