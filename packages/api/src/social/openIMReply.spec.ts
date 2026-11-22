import { dispatchOpenIMReplyDirective, getOpenIMReplyInstructions } from './openIMReply';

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
};
const request = {
  userId: 'owner',
  provider: 'leaf',
  tenantId: 'tenant-1',
  agentId: 'agent_staff',
  conversationId: 'staff-conversation',
};

it('sends one explicit #DM reply to the verified source Agent without a tool call', async () => {
  const send = jest.fn().mockResolvedValue({ serverMsgID: 'message-2' });
  await expect(
    dispatchOpenIMReplyDirective({
      proof,
      request,
      responseMessageId: 'response-1',
      responseText: '#DM @Master Agent: 45',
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
        responseText: testCase.text,
        send,
      }),
    ).resolves.toBe('not-requested');
    expect(send).not.toHaveBeenCalled();
  },
);

it('gives the Agent the fixed, one-way reply syntax without exposing a tool', () => {
  const instructions = getOpenIMReplyInstructions('Master Agent');
  expect(instructions).toContain('#DM @Master Agent: <message>');
  expect(instructions).toContain('If it asks you to return a result to the sender');
  expect(instructions).toContain('without tools or waiting for a receipt');
  expect(instructions).toContain('Do not acknowledge receipt just because the message arrived');
});
