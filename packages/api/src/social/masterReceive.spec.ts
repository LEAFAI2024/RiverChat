import { createMasterChatReceiveHost, createMasterChatReceiver } from './masterReceive';

type ReceiverInput = Parameters<ReturnType<typeof createMasterChatReceiver>>[0];

const input = {
  tenantId: 'tenant',
  recipientAgentId: 'staff',
  message: {
    id: 'hub-1',
    senderPrincipalId: 'master',
    recipientPrincipalId: 'staff',
    body: 'one-way',
  },
  source: {
    messageId: 'hub-1',
    recipientBinding: { principalId: 'staff' },
    messageAuthorization: {
      sender: {
        tenantId: 'tenant',
        principalId: 'master',
        agentAuthorization: { mode: 'direct', agentId: 'master', executionId: 'rc-chat:route-1' },
      },
    },
  },
} as unknown as ReceiverInput;
const accepted = {
  tenantId: 'tenant',
  ownerUserId: 'owner',
  state: 'accepted' as const,
  messageId: 'hub-1',
  route: {
    sourceConversationId: 'master-chat',
    targetConversationId: 'staff-chat',
    responseMessageId: 'route-1',
    senderAgentId: 'master',
    recipientAgentId: 'staff',
    leafSessionHash: 'session',
  },
};

it('waits for the durable binding before writing the exact authorized conversation', async () => {
  const findRoute = jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(accepted);
  const authorize = jest.fn(async () => true);
  const persist = jest.fn(async () => undefined);
  const receive = createMasterChatReceiver({ findRoute, authorize, persist });
  await expect(receive(input)).resolves.toEqual({ status: 'pending' });
  expect(persist).not.toHaveBeenCalled();
  await expect(receive(input)).resolves.toEqual({ status: 'complete' });
  expect(findRoute).toHaveBeenLastCalledWith({
    tenantId: 'tenant',
    senderAgentId: 'master',
    recipientAgentId: 'staff',
    responseMessageId: 'route-1',
  });
  expect(authorize).toHaveBeenCalledWith(accepted);
  expect(persist).toHaveBeenCalledTimes(1);
});

it('does not write if the binding does not match the message or current authorization', async () => {
  const findRoute = jest.fn().mockResolvedValue({ ...accepted, messageId: 'other' });
  const authorize = jest.fn(async () => true);
  const persist = jest.fn(async () => undefined);
  const receive = createMasterChatReceiver({ findRoute, authorize, persist });
  await expect(receive(input)).rejects.toThrow('SOCIAL_MASTER_RECEIVE_UNAUTHORIZED');
  findRoute.mockResolvedValue(accepted);
  authorize.mockResolvedValue(false);
  await expect(receive(input)).rejects.toThrow('SOCIAL_MASTER_RECEIVE_UNAUTHORIZED');
  expect(persist).not.toHaveBeenCalled();
});

it('accepts legacy native conversations only when the injected native-scope authority confirms them', async () => {
  const write = jest.fn(async () => undefined);
  const getConversation = jest
    .fn()
    .mockResolvedValueOnce({ user: 'owner', agent_id: 'master' })
    .mockResolvedValueOnce({ user: 'owner', agent_id: 'staff' });
  const receive = createMasterChatReceiveHost({
    findRoute: async () => accepted,
    inScope: async (_userId, _tenantId, fn) => fn(),
    getConversation,
    isConversationInScope: (conversation) => conversation?.tenantId === undefined,
    isActive: async () => true,
    notBanned: async () => true,
    authorizeBinding: async () => true,
    getJob: async () => undefined,
    write,
  });

  await expect(receive(input)).resolves.toEqual({ status: 'complete' });
  expect(write).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId: 'tenant',
      userId: 'owner',
      conversationId: 'staff-chat',
    }),
  );
});
