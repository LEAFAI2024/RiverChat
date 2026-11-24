import {
  buildAgentCommunicationInstructions,
  createAgentCommunicationStreamFilter,
  dispatchAgentCommunication,
  getConversationAgentResponse,
} from './communication';
import { createOpenIMAgentChatSendPort } from './openIMAgentSend';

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

it('shows only the natural message body in the conversation while preserving the transport message', async () => {
  const rawResponse = {
    text: '#DM @Staff Agent: 24 + 19 = 43',
    content: [{ type: 'text', text: '#DM @Staff Agent: 24 + 19 = 43' }],
  };

  expect(getConversationAgentResponse(rawResponse)).toEqual({
    text: '24 + 19 = 43',
    content: [{ type: 'text', text: '24 + 19 = 43' }],
  });

  const instructions = buildAgentCommunicationInstructions('Master Agent', {
    role: 'Master Agent',
    userName: 'Lin',
    colleagues: [{ name: 'Staff Agent', role: 'Special Agent' }],
  });
  expect(instructions).toContain('the Master Agent in this team');
  expect(instructions).toContain('"Lin"');
  expect(instructions).toContain('"Staff Agent" (Special Agent)');
  expect(instructions).toContain('ordinary requests');
  expect(instructions).toContain('built-in part of your work');
  expect(instructions).toContain('not to find or contact Agent colleagues');
  expect(instructions).toContain('“Lin asked me to check how this is going”');
  expect(instructions).toContain('RiverChat hides that route');
  expect(rawResponse.content[0].text).toBe('#DM @Staff Agent: 24 + 19 = 43');
});

it('withholds the routing marker from streamed text but passes ordinary conversation through', () => {
  const hideDirectMessage = createAgentCommunicationStreamFilter();
  expect(hideDirectMessage('#D')).toBeUndefined();
  expect(hideDirectMessage('M @Staff Agent: 24 + 19 = 43')).toBeUndefined();
  expect(hideDirectMessage('')).toBeUndefined();

  const streamOrdinaryMessage = createAgentCommunicationStreamFilter();
  expect(streamOrdinaryMessage('Staff Agent, I checked and it is ready.')).toBe(
    'Staff Agent, I checked and it is ready.',
  );
  expect(streamOrdinaryMessage(' Thanks for checking.')).toBe(' Thanks for checking.');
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
