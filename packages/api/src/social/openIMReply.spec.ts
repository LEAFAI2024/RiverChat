import {
  dispatchOpenIMReplyDirective,
  getVerifiedOpenIMSourceStamp,
  getOpenIMReplyInstructions,
  getOpenIMSourceMessageHeader,
} from './openIMReply';
import { getSocialInboundMessageId } from './continuation';

const inboundMessageId = getSocialInboundMessageId('tenant-1', 'owner', 'openim:message-1');
const proof = {
  kind: 'openim' as const,
  userId: 'owner',
  agentId: 'agent_staff',
  senderAgentId: 'agent_master',
  senderAgentName: 'Master Agent',
  tenantId: 'tenant-1',
  deliveryKey: 'delivery-1',
  claimToken: 'claim-1',
  conversationId: 'staff-conversation',
  parentMessageId: 'parent-1',
  hubMessageId: 'openim:message-1',
  userMessageId: inboundMessageId,
};
const request = {
  userId: 'owner',
  provider: 'leaf',
  tenantId: 'tenant-1',
  agentId: 'agent_staff',
  conversationId: 'staff-conversation',
};
const sourceRequest = { ...request, overrideUserMessageId: inboundMessageId };
const sourceMessage = {
  messageId: inboundMessageId,
  conversationId: 'staff-conversation',
  parentMessageId: 'parent-1',
  user: 'owner',
  sender: 'User',
  isCreatedByUser: true,
  isUserSubmitted: false,
  socialSource: { kind: 'openim', agentId: 'agent_master', agentName: 'Master Agent' },
};
const assembledSourceMessage = {
  messageId: inboundMessageId,
  conversationId: 'staff-conversation',
  parentMessageId: 'parent-1',
  sender: 'User',
  isCreatedByUser: true,
  text: 'Please calculate 31 + 16 and send the result back.',
};

it('stamps the authenticated owner onto an exact assembled OpenIM source message', () => {
  const stamp = getVerifiedOpenIMSourceStamp({
    proof,
    request: sourceRequest,
    message: assembledSourceMessage,
  });

  expect(stamp).toEqual({
    user: 'owner',
    isUserSubmitted: false,
    socialSource: { kind: 'openim', agentId: 'agent_master', agentName: 'Master Agent' },
  });
  expect(
    getOpenIMSourceMessageHeader({
      proof,
      request: sourceRequest,
      message: { ...assembledSourceMessage, ...stamp },
    }),
  ).toContain('#DM @Master Agent: <message>');
});

it.each([
  ['different authenticated user', { request: { ...sourceRequest, userId: 'other' } }],
  ['different tenant', { request: { ...sourceRequest, tenantId: 'other' } }],
  ['different target Agent', { request: { ...sourceRequest, agentId: 'agent_other' } }],
  ['different conversation', { request: { ...sourceRequest, conversationId: 'other-chat' } }],
  ['different source message', { message: { ...assembledSourceMessage, messageId: 'other' } }],
  ['different parent', { message: { ...assembledSourceMessage, parentMessageId: 'other' } }],
  ['conflicting existing owner', { message: { ...assembledSourceMessage, user: 'other' } }],
  [
    'conflicting existing source',
    {
      message: {
        ...assembledSourceMessage,
        socialSource: { kind: 'openim', agentId: 'agent_other', agentName: 'Other Agent' },
      },
    },
  ],
  ['user-submitted message', { message: { ...assembledSourceMessage, isUserSubmitted: true } }],
  ['missing sender name', { proof: { ...proof, senderAgentName: undefined } }],
])('does not stamp the source owner when the %s does not match', (_label, overrides) => {
  expect(
    getVerifiedOpenIMSourceStamp({
      proof,
      request: sourceRequest,
      message: assembledSourceMessage,
      ...overrides,
    }),
  ).toBeUndefined();
});

it('sends one explicit #DM reply to the verified source Agent without a tool call', async () => {
  const send = jest.fn(async (message: { clientMsgID: string }) => ({
    serverMsgID: 'message-2',
    clientMsgID: message.clientMsgID,
  }));
  await expect(
    dispatchOpenIMReplyDirective({
      proof,
      request,
      responseMessageId: 'response-1',
      response: { text: '#DM @Master Agent: 45' },
      responseMessageReferenceDurable: true,
      send,
    }),
  ).resolves.toBe('sent');
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId: 'tenant-1',
      senderAgentId: 'agent_staff',
      recipientAgentId: 'agent_master',
      text: '45',
      clientMsgID: expect.stringMatching(/^[0-9a-f-]{36}$/),
    }),
  );
});

it.each([
  { request: { ...request, agentId: 'agent_other' }, text: '#DM @Master Agent: 45' },
  { request: { ...request, conversationId: 'other-chat' }, text: '#DM @Master Agent: 45' },
  { request: { ...request, provider: 'openai' }, text: '#DM @Master Agent: 45' },
  { request: { ...request, tenantId: 'other-tenant' }, text: '#DM @Master Agent: 45' },
  { request, text: '#DM @Operating Agent: 45' },
  { request, text: 'The answer is 45.' },
])(
  'does not send without the exact authenticated source and explicit reply: %s',
  async (testCase) => {
    const send = jest.fn();
    await expect(
      dispatchOpenIMReplyDirective({
        proof,
        request: testCase.request,
        responseMessageId: 'response-1',
        response: { text: testCase.text },
        responseMessageReferenceDurable: true,
        send,
      }),
    ).resolves.toBe('not-requested');
    expect(send).not.toHaveBeenCalled();
  },
);

it('gives the Agent the fixed, one-way reply syntax without exposing a tool', () => {
  const instructions = getOpenIMReplyInstructions('Master Agent');
  expect(instructions).toContain('#DM @Master Agent: <message>');
  expect(instructions).toContain('The arrival of a message never triggers an acknowledgment');
  expect(instructions).toContain(
    'decide whether a separate one-way message to the sender is part of your work',
  );
  expect(instructions).toContain('without tools or waiting for a receipt');
  expect(instructions).toContain('Do not send an acknowledgment just because the message arrived');
});

it('dispatches an explicit directive from the persisted terminal content when text is empty', async () => {
  const send = jest.fn(async (message: { clientMsgID: string }) => ({
    serverMsgID: 'message-2',
    clientMsgID: message.clientMsgID,
  }));
  await expect(
    dispatchOpenIMReplyDirective({
      proof,
      request,
      response: {
        text: '',
        content: [{ type: 'text', text: '#DM @Master Agent: 53' }],
      },
      responseMessageId: 'response-1',
      responseMessageReferenceDurable: true,
      send,
    }),
  ).resolves.toBe('sent');
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: '53' }));
});

it.each([
  {
    name: 'conflicting final text sources',
    response: {
      text: '#DM @Master Agent: 53',
      content: [{ type: 'text', text: '#DM @Master Agent: 54' }],
    },
  },
  {
    name: 'multiple final text blocks',
    response: {
      text: '',
      content: [
        { type: 'text', text: '#DM @Master Agent: 5' },
        { type: 'text', text: '3' },
      ],
    },
  },
  {
    name: 'tool or reasoning content without final text',
    response: {
      text: '',
      content: [
        { type: 'reasoning', text: '#DM @Master Agent: 53' },
        { type: 'tool_call', text: '#DM @Master Agent: 53' },
      ],
    },
  },
])('does not dispatch from $name', async ({ response }) => {
  const send = jest.fn();
  await expect(
    dispatchOpenIMReplyDirective({
      proof,
      request,
      response,
      responseMessageId: 'response-1',
      responseMessageReferenceDurable: true,
      send,
    }),
  ).resolves.toBe('not-requested');
  expect(send).not.toHaveBeenCalled();
});

it('only adds reply instructions when the exact authenticated source message is proven', () => {
  const header = getOpenIMSourceMessageHeader({
    proof,
    request: sourceRequest,
    message: sourceMessage,
  });
  expect(header).toContain('Message from agent "Master Agent" (ID: "agent_master"):');
  expect(header).toContain('#DM @Master Agent: <message>');
});

it.each([
  ['wrong authenticated user', { request: { ...sourceRequest, userId: 'other' } }],
  ['wrong provider', { request: { ...sourceRequest, provider: 'openai' } }],
  ['wrong tenant', { request: { ...sourceRequest, tenantId: 'other' } }],
  ['wrong target Agent', { request: { ...sourceRequest, agentId: 'agent_other' } }],
  ['wrong conversation', { request: { ...sourceRequest, conversationId: 'other' } }],
  ['wrong current message', { request: { ...sourceRequest, overrideUserMessageId: 'other' } }],
  [
    'request and assembled message changed to the same noncanonical ID',
    {
      request: { ...sourceRequest, overrideUserMessageId: 'attacker-chosen' },
      message: { ...sourceMessage, messageId: 'attacker-chosen' },
    },
  ],
  ['wrong message owner', { message: { ...sourceMessage, user: 'other' } }],
  ['wrong message conversation', { message: { ...sourceMessage, conversationId: 'other' } }],
  ['wrong message parent', { message: { ...sourceMessage, parentMessageId: 'other' } }],
  ['not a user-originated message', { message: { ...sourceMessage, isCreatedByUser: false } }],
  ['user-submitted message', { message: { ...sourceMessage, isUserSubmitted: true } }],
  [
    'mismatched source identity',
    {
      message: {
        ...sourceMessage,
        socialSource: { kind: 'openim', agentId: 'agent_other', agentName: 'Other' },
      },
    },
  ],
  ['missing signed lease', { proof: { ...proof, claimToken: '' } }],
  ['missing source name', { proof: { ...proof, senderAgentName: undefined } }],
])('withholds reply instructions on %s', (_label, overrides) => {
  const header = getOpenIMSourceMessageHeader({
    proof,
    request: sourceRequest,
    message: sourceMessage,
    ...overrides,
  });
  expect(header).not.toContain('#DM @Master Agent: <message>');
  expect(header).not.toContain('without tools or waiting for a receipt');
});

it('does not send a reply before the assistant response and its chat reference are durable', async () => {
  const send = jest.fn();
  await expect(
    dispatchOpenIMReplyDirective({
      proof,
      request,
      responseMessageId: 'response-1',
      response: { text: '#DM @Master Agent: 45' },
      responseMessageReferenceDurable: false,
      send,
    }),
  ).rejects.toThrow('OPENIM_AGENT_REPLY_RESPONSE_NOT_DURABLE');
  expect(send).not.toHaveBeenCalled();
});

it('deduplicates a retry by deriving the same OpenIM client message ID from the durable response', async () => {
  const send = jest.fn(async (message: { clientMsgID: string }) => ({
    serverMsgID: 'server-1',
    clientMsgID: message.clientMsgID,
  }));
  const input = {
    proof,
    request,
    responseMessageId: 'durable-response-1',
    response: { text: '#DM @Master Agent: 45' },
    responseMessageReferenceDurable: true,
    send,
  };
  await dispatchOpenIMReplyDirective(input);
  await dispatchOpenIMReplyDirective(input);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][0].clientMsgID).toBe(send.mock.calls[1][0].clientMsgID);
});

it('does not report a send when OpenIM returns an incomplete result or fails ambiguously', async () => {
  const incomplete = jest.fn().mockResolvedValue({ serverMsgID: '' });
  await expect(
    dispatchOpenIMReplyDirective({
      proof,
      request,
      responseMessageId: 'response-1',
      response: { text: '#DM @Master Agent: 45' },
      responseMessageReferenceDurable: true,
      send: incomplete,
    }),
  ).rejects.toThrow('OPENIM_AGENT_REPLY_SEND_FAILED');
  const ambiguous = jest.fn().mockRejectedValue(new Error('private transport detail'));
  await expect(
    dispatchOpenIMReplyDirective({
      proof,
      request,
      responseMessageId: 'response-1',
      response: { text: '#DM @Master Agent: 45' },
      responseMessageReferenceDurable: true,
      send: ambiguous,
    }),
  ).rejects.toThrow('OPENIM_AGENT_REPLY_SEND_FAILED');
});
