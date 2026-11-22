import { createOpenIMAgentChatSendPort } from './openIMAgentSend';
import { dispatchAgentCommunication } from './communication';

it.each([
  ['agent_master', 'Staff Agent', 'agent_staff', '請看一下今天的工作進展。'],
  ['agent_staff', 'Master Agent', 'agent_master', '今天的工作已經整理好了。'],
  ['agent_staff', 'Master Agent', 'agent_master', '我需要確認你指的是哪一個專案？'],
])('delivers %s output to its authorized colleague', async (sender, name, recipient, text) => {
  const transport = jest.fn(async (message) => ({
    serverMsgID: 'server-message',
    clientMsgID: message.clientMsgID,
  }));
  const send = createOpenIMAgentChatSendPort({
    tenantId: 'tenant',
    senderAgentId: sender,
    turnId: 'turn',
    isSocialAgentTrigger: false,
    getAgentTenantId: async () => 'tenant',
    findAgentsByName: async () => [{ id: recipient, name, tenantId: 'tenant' }],
    authorizeAgentResource: async () => true,
    send: transport,
  });
  await expect(
    dispatchAgentCommunication({
      response: { content: [{ type: 'text', text: `#DM @${name}: ${text}` }] },
      durable: true,
      senderAgentId: sender,
      send,
    }),
  ).resolves.toBe('sent');
  expect(transport).toHaveBeenCalledWith(
    expect.objectContaining({ senderAgentId: sender, recipientAgentId: recipient, text }),
  );
});

it('does not interpret ordinary assistant conversation as a send', async () => {
  const send = jest.fn();
  expect(
    await dispatchAgentCommunication({
      response: { text: '今天的工作已經整理好了。' },
      durable: true,
      senderAgentId: 'agent_master',
      send,
    }),
  ).toBe('not-requested');
  expect(send).not.toHaveBeenCalled();
});

it('does not send an undurable output or hide a transport failure', async () => {
  const send = jest.fn().mockRejectedValue(new Error('transport failure'));
  const input = {
    response: { text: '#DM @Staff Agent: 請確認工作進展。' },
    durable: false,
    senderAgentId: 'agent_master',
    send,
  };
  await expect(dispatchAgentCommunication(input)).rejects.toThrow('NOT_DURABLE');
  expect(send).not.toHaveBeenCalled();
  await expect(dispatchAgentCommunication({ ...input, durable: true })).rejects.toThrow(
    'transport failure',
  );
});
