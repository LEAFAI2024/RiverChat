import { getVerifiedOpenIMSourceStamp, getOpenIMSourceMessageHeader } from './openIMReply';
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
  ).toContain('Message body:');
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

it('only adds reply instructions when the exact authenticated source message is proven', () => {
  const header = getOpenIMSourceMessageHeader({
    proof,
    request: sourceRequest,
    message: sourceMessage,
  });
  expect(header).toContain('Message from agent "Master Agent":');
  expect(header).toContain('Message body:');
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
  expect(header).not.toContain('Message body:');
  expect(header).not.toContain('without tools or waiting for a receipt');
});
