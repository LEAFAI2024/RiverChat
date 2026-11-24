import {
  agentCommunicationClientOptions,
  agentCommunicationResponseFormat,
  buildAgentCommunicationInstructions,
  createAgentCommunicationStreamFilter,
  dispatchAgentCommunication,
  getConversationAgentResponse,
  logSocialCommunicationTerminal,
  mergeAgentCommunicationModelKwargs,
  parseAgentCommunicationOutput,
} from './communication';
import { createOpenIMAgentChatSendPort } from './openIMAgentSend';

it('logs only safe status for a social tool turn without exposing its content', () => {
  const log = jest.fn();
  const secret = 'private content';
  logSocialCommunicationTerminal(
    {
      isSocialAgentTrigger: true,
      locals: { agentCommunicationSend: jest.fn(), agentCommunicationSenderId: 'agent-id' },
      response: { content: [{ type: 'tool_call' }, { type: 'text', text: secret }] },
      unfinished: false,
    },
    log,
  );
  expect(log).toHaveBeenCalledWith({
    channelBound: true,
    terminal: 'invalid',
    toolCallPresent: true,
  });
  expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  expect(JSON.stringify(log.mock.calls)).not.toContain('agent-id');
  log.mockClear();
  logSocialCommunicationTerminal({ response: { text: secret }, unfinished: false }, log);
  expect(log).not.toHaveBeenCalled();
});

it.each([
  ['agent_message', { kind: 'agent_message', recipients: ['Master Agent'], body: 'Done.' }],
  ['reply', { kind: 'reply', recipients: [], body: 'Done.' }],
])('recognizes a terminal %s without recording the message', (terminal, output) => {
  const log = jest.fn();
  logSocialCommunicationTerminal(
    {
      isSocialAgentTrigger: true,
      response: { text: JSON.stringify(output) },
      unfinished: false,
    },
    log,
  );
  expect(log).toHaveBeenCalledWith({ channelBound: false, terminal, toolCallPresent: false });
});

it('does not interrupt a social terminal response if diagnostic logging fails', () => {
  expect(() =>
    logSocialCommunicationTerminal(
      { isSocialAgentTrigger: true, response: { text: 'private' }, unfinished: false },
      () => {
        throw new Error('diagnostic failure');
      },
    ),
  ).not.toThrow();
});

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
      response: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ kind: 'agent_message', recipients: [name], body: text }),
          },
        ],
      },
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
      response: {
        text: JSON.stringify({ kind: 'reply', recipients: [], body: '今天的工作已經整理好了。' }),
      },
      durable: true,
      senderAgentId: 'agent_master',
      send,
    }),
  ).toBe('not-requested');
  expect(send).not.toHaveBeenCalled();
});

it('preserves a completed tool record and dispatches the following Agent message', async () => {
  const tool = jest.fn(async () => 'Two requests need follow-up.');
  const result = await tool();
  const envelope = JSON.stringify({
    kind: 'agent_message',
    recipients: ['Master Agent'],
    body: result,
  });
  const toolPart = {
    type: 'tool_call',
    tool_call: { id: 'call-1', name: 'check_updates', output: result },
  };
  const response = { content: [toolPart, { type: 'text', text: envelope }] };
  const send = jest.fn().mockResolvedValue({ serverMsgID: 'server', clientMsgID: 'client' });

  expect(getConversationAgentResponse(response)).toEqual({
    content: [toolPart, { type: 'text', text: result }],
  });
  await expect(
    dispatchAgentCommunication({
      response,
      durable: true,
      senderAgentId: 'agent_staff',
      send,
    }),
  ).resolves.toBe('sent');
  expect(tool).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({
    senderAgentId: 'agent_staff',
    recipientAgentName: 'Master Agent',
    text: result,
  });
});

it('shows only the natural message body in the conversation while preserving the transport envelope', async () => {
  const rawResponse = {
    text: JSON.stringify({
      kind: 'agent_message',
      recipients: ['Staff Agent'],
      body: 'Lin asked me to calculate 24 + 19. I got 43, thanks.',
    }),
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          kind: 'agent_message',
          recipients: ['Staff Agent'],
          body: 'Lin asked me to calculate 24 + 19. I got 43, thanks.',
        }),
      },
    ],
  };

  expect(getConversationAgentResponse(rawResponse)).toEqual({
    text: 'Lin asked me to calculate 24 + 19. I got 43, thanks.',
    content: [{ type: 'text', text: 'Lin asked me to calculate 24 + 19. I got 43, thanks.' }],
  });

  const instructions = buildAgentCommunicationInstructions('Master Agent', {
    role: 'Master Agent',
    userName: 'Lin',
    colleagues: [{ name: 'Staff Agent', role: 'Special Agent' }],
  });
  expect(instructions).toContain('the Master Agent in this team');
  expect(instructions).toContain('"Lin"');
  expect(instructions).toContain('"Staff Agent" (Special Agent)');
  expect(instructions).toContain(
    'Your saved Agent colleagues are individual coworkers you can contact through built-in internal messaging.',
  );
  expect(instructions).toContain('Capabilities can serve internal or external work.');
  expect(instructions).toContain('Lin asked me about recent WhatsApp complaints.');
  expect(instructions).toContain('{"kind":"reply","recipients":[],"body":"your reply"}');
  expect(instructions).toContain('first-person voice');
  expect(instructions).toContain(
    'Communication and work capabilities can be combined in the same task.',
  );
  expect(instructions).toContain('it does not replace tool use while doing the work.');
  expect(instructions).toContain('this does not transmit a message to a colleague.');
  expect(instructions).not.toContain('#DM');
  expect(rawResponse.content[0].text).toContain('"recipients":["Staff Agent"]');
});

it('withholds a split JSON transport envelope until it can emit the natural body', () => {
  const filter = createAgentCommunicationStreamFilter();
  const output = JSON.stringify({
    kind: 'agent_message',
    recipients: ['Staff Agent'],
    body: 'Lin asked me to check this. I will follow up, thanks.',
  });
  expect(filter(output.slice(0, 9))).toBeUndefined();
  expect(filter(output.slice(9, 41))).toBeUndefined();
  expect(filter(output.slice(41))).toBeUndefined();
  expect(filter.flush()).toBe('Lin asked me to check this. I will follow up, thanks.');
  expect(filter.flush()).toBeUndefined();
});

it('keeps ordinary JSON replies as natural text and validates the envelope shape', () => {
  expect(
    parseAgentCommunicationOutput(
      JSON.stringify({ kind: 'reply', recipients: [], body: 'I will check that now.' }),
    ),
  ).toEqual({ kind: 'reply', body: 'I will check that now.' });
  expect(
    parseAgentCommunicationOutput(
      JSON.stringify({ kind: 'agent_message', recipients: ['Staff Agent'], body: 'Hello.' }),
    ),
  ).toEqual({ kind: 'agent_message', recipients: ['Staff Agent'], body: 'Hello.' });
  expect(
    parseAgentCommunicationOutput(
      JSON.stringify({
        kind: 'agent_message',
        recipients: ['Staff Agent'],
        body: 'Hello.',
        extra: 1,
      }),
    ),
  ).toEqual({ kind: 'invalid' });
  expect(
    parseAgentCommunicationOutput(
      JSON.stringify({ kind: 'reply', recipients: ['Staff Agent'], body: 'Hello.' }),
    ),
  ).toEqual({ kind: 'invalid' });
  expect(parseAgentCommunicationOutput('not JSON')).toEqual({ kind: 'invalid' });
  expect(agentCommunicationResponseFormat.json_schema.schema.required).toEqual([
    'kind',
    'recipients',
    'body',
  ]);
  expect(agentCommunicationClientOptions(false)).toEqual({});
  expect(agentCommunicationClientOptions(true)).toEqual({
    modelKwargs: { response_format: agentCommunicationResponseFormat },
  });
  expect(agentCommunicationClientOptions(true, true)).toEqual({
    modelKwargs: {
      text: {
        format: {
          type: 'json_schema',
          name: 'agent_communication_output',
          schema: agentCommunicationResponseFormat.json_schema.schema,
          strict: true,
        },
      },
    },
  });
  expect(
    mergeAgentCommunicationModelKwargs(
      { temperature: 0.3, response_format: { type: 'json_object' }, text: { verbosity: 'high' } },
      agentCommunicationClientOptions(true, true).modelKwargs,
    ),
  ).toEqual({
    temperature: 0.3,
    response_format: { type: 'json_object' },
    text: {
      verbosity: 'high',
      format: {
        type: 'json_schema',
        name: 'agent_communication_output',
        schema: agentCommunicationResponseFormat.json_schema.schema,
        strict: true,
      },
    },
  });
});

it('fails closed on invalid output and never sends it', async () => {
  const send = jest.fn();
  const response = { text: '{"kind":"agent_message","recipients":["Staff Agent"]' };
  expect(() => getConversationAgentResponse(response)).toThrow(
    'INVALID_AGENT_COMMUNICATION_OUTPUT',
  );
  await expect(
    dispatchAgentCommunication({
      response,
      durable: true,
      senderAgentId: 'agent_master',
      send,
    }),
  ).rejects.toThrow('INVALID_AGENT_COMMUNICATION_OUTPUT');
  expect(send).not.toHaveBeenCalled();
});

it('delivers one natural message to every AI-selected colleague', async () => {
  const sent: Array<{ recipientAgentName: string; text: string }> = [];
  const send = jest.fn(
    async (message: {
      senderAgentId: string;
      recipientAgentId?: string;
      recipientAgentName?: string;
      text: string;
    }) => {
      if (message.recipientAgentName == null) throw new Error('missing recipient name');
      sent.push({ recipientAgentName: message.recipientAgentName, text: message.text });
      return { serverMsgID: 'server-message-id', clientMsgID: 'client-message-id' };
    },
  );
  await expect(
    dispatchAgentCommunication({
      response: {
        text: JSON.stringify({
          kind: 'agent_message',
          recipients: ['Staff Agent', 'Operating Agent'],
          body: 'Lin asked me to share the update with both of you. Thanks.',
        }),
      },
      durable: true,
      senderAgentId: 'agent_master',
      send,
    }),
  ).resolves.toBe('sent');
  expect(sent).toEqual([
    {
      recipientAgentName: 'Staff Agent',
      text: 'Lin asked me to share the update with both of you. Thanks.',
    },
    {
      recipientAgentName: 'Operating Agent',
      text: 'Lin asked me to share the update with both of you. Thanks.',
    },
  ]);
});

it('does not send an undurable output or hide a transport failure', async () => {
  const send = jest.fn().mockRejectedValue(new Error('transport failure'));
  const input = {
    response: {
      text: JSON.stringify({
        kind: 'agent_message',
        recipients: ['Staff Agent'],
        body: '請確認工作進展。',
      }),
    },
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
