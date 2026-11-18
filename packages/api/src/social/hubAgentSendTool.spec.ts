import {
  createHubAgentChatSendPort,
  createHubAgentSendTool,
  resolveHubAgentSenderId,
} from './hubAgentSendTool';
import { discoverLeafTools } from '../agents/leafDiscovery';

const invokeSendTool = async (
  sendTool: ReturnType<typeof createHubAgentSendTool>,
  input: object,
  id: string,
) => {
  const result = await sendTool.invoke(input, {
    toolCall: { id, name: sendTool.name, args: input },
  });
  if (typeof result.content !== 'string') throw new Error('Expected string tool result');
  return JSON.parse(result.content);
};

describe('resolveHubAgentSenderId', () => {
  it('uses only the server-bound Master identity for a LEAF Master conversation', () => {
    expect(
      resolveHubAgentSenderId({
        provider: 'leaf',
        isMasterConversation: true,
        masterAgentId: 'agent_saved_master',
      }),
    ).toBe('agent_saved_master');
  });

  it('does not treat an ordinary conversation or selected endpoint as an Agent sender', () => {
    expect(
      resolveHubAgentSenderId({
        provider: 'leaf',
        isMasterConversation: false,
        masterAgentId: 'agent_saved_master',
      }),
    ).toBeUndefined();
    expect(
      resolveHubAgentSenderId({
        provider: 'leaf',
        isMasterConversation: false,
        masterAgentId: undefined,
        endpointAgentId: 'selected-agent',
        specialAgentId: 'bound-special',
      } as Parameters<typeof resolveHubAgentSenderId>[0]),
    ).toBeUndefined();
  });

  it('fails closed when the Master binding is missing, ephemeral, or from another provider', () => {
    expect(
      resolveHubAgentSenderId({
        provider: 'leaf',
        isMasterConversation: true,
        masterAgentId: undefined,
      }),
    ).toBeUndefined();
    expect(
      resolveHubAgentSenderId({
        provider: 'leaf',
        isMasterConversation: true,
        masterAgentId: 'ephemeral',
      }),
    ).toBeUndefined();
    expect(
      resolveHubAgentSenderId({
        provider: 'openid',
        isMasterConversation: true,
        masterAgentId: 'agent_saved_master',
      }),
    ).toBeUndefined();
  });
});

it('discovers and executes a direct saved-Agent send through the Social send service', async () => {
  const send = jest.fn().mockResolvedValue({ status: 'accepted', messageId: 'hub-message-1' });
  const authorizeAgentResource = jest.fn().mockResolvedValue(true);
  const findAgentsByName = jest
    .fn()
    .mockResolvedValue([{ id: 'agent-b', name: 'Staff Agent', tenantId: 'tenant-a' }]);
  const port = createHubAgentChatSendPort({
    tenantId: 'tenant-a',
    senderAgentId: 'agent-a',
    turnId: 'assistant-turn-1',
    isSocialAgentTrigger: false,
    findAgentsById: jest.fn(async (id: string) => [
      { id, name: id === 'agent-a' ? 'Master Agent' : 'Staff Agent', tenantId: 'tenant-a' },
    ]),
    findAgentsByName,
    authorizeAgentResource,
    send,
  });
  const tool = createHubAgentSendTool('agent-a', port);
  const discovery = discoverLeafTools([tool]);
  const search = discovery.tools.find((candidate) => candidate.name === 'tool_search');

  expect(search).toBeDefined();
  expect(
    JSON.stringify(await search!.invoke({ query: 'send a message to another Agent' })),
  ).toContain('leaf_messenger_hub_send');

  const result = await invokeSendTool(
    tool,
    { recipientAgentName: 'Staff Agent', text: 'POC test message' },
    'call-send-1',
  );
  expect(result).toEqual({ success: true, status: 'accepted', messageId: 'hub-message-1' });
  expect(findAgentsByName).toHaveBeenCalledWith('Staff Agent');
  expect(authorizeAgentResource.mock.calls).toEqual([
    ['agent-a', 'view'],
    ['agent-b', 'view'],
  ]);
  expect(send).toHaveBeenCalledWith({
    tenantId: 'tenant-a',
    senderAgentId: 'agent-a',
    recipientAgentId: 'agent-b',
    requestId: expect.any(String),
    requestedAt: expect.any(Number),
    text: 'POC test message',
  });

  await invokeSendTool(
    tool,
    { recipientAgentName: 'Staff Agent', text: 'POC test message' },
    'call-send-1',
  );
  expect(send.mock.calls[1][0].requestId).toBe(send.mock.calls[0][0].requestId);
  expect(send.mock.calls[1][0].requestedAt).toBe(send.mock.calls[0][0].requestedAt);

  await invokeSendTool(
    tool,
    { recipientAgentName: 'Staff Agent', text: 'POC test message' },
    'call-send-2',
  );
  expect(send.mock.calls[2][0].requestId).not.toBe(send.mock.calls[0][0].requestId);
});

it('passes the server-resolved chat binding and refuses an unavailable chat', async () => {
  const binding = {
    userId: 'user-a',
    sourceConversationId: 'master-chat',
    conversationId: 'staff-chat',
    sessionHash: 'a'.repeat(64),
  };
  const resolveChatBinding = jest.fn().mockResolvedValueOnce(binding).mockResolvedValueOnce(null);
  const send = jest.fn().mockResolvedValue({ status: 'accepted', messageId: 'hub-message' });
  const port = createHubAgentChatSendPort({
    tenantId: 'tenant-a',
    senderAgentId: 'agent-a',
    turnId: 'turn-1',
    isSocialAgentTrigger: false,
    findAgentsById: async (id) => [{ id, tenantId: 'tenant-a' }],
    findAgentsByName: async () => [],
    authorizeAgentResource: async () => true,
    resolveChatBinding,
    send,
  });
  const request = {
    senderAgentId: 'agent-a',
    recipientAgentId: 'agent-b',
    toolCallId: 'call-1',
    text: 'message',
  };
  await port(request);
  expect(resolveChatBinding).toHaveBeenCalledWith('agent-b');
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ chatBinding: binding }));
  await expect(port(request)).rejects.toThrow('SOCIAL_AGENT_SEND_UNAUTHORIZED');
  expect(send).toHaveBeenCalledTimes(1);
});

it('does not send when the current Agent lacks send authority or is a Social trigger run', async () => {
  const send = jest.fn();
  const authorizeAgentResource = jest.fn().mockResolvedValue(false);
  const port = createHubAgentChatSendPort({
    tenantId: 'tenant-a',
    senderAgentId: 'agent-a',
    turnId: 'assistant-turn-2',
    isSocialAgentTrigger: false,
    findAgentsById: jest.fn(async (id: string) => [{ id, tenantId: 'tenant-a' }]),
    findAgentsByName: jest.fn().mockResolvedValue([]),
    authorizeAgentResource,
    send,
  });
  const tool = createHubAgentSendTool('agent-a', port);

  expect(
    await invokeSendTool(tool, { recipientAgentId: 'agent-b', text: 'no send' }, 'call-denied'),
  ).toEqual({ success: false, code: 'SOCIAL_AGENT_SEND_UNAUTHORIZED' });
  expect(send).not.toHaveBeenCalled();

  const triggeredPort = createHubAgentChatSendPort({
    tenantId: 'tenant-a',
    senderAgentId: 'agent-a',
    turnId: 'assistant-turn-3',
    isSocialAgentTrigger: true,
    findAgentsById: jest.fn(),
    findAgentsByName: jest.fn(),
    authorizeAgentResource: jest.fn(),
    send,
  });
  expect(
    await invokeSendTool(
      createHubAgentSendTool('agent-a', triggeredPort),
      { recipientAgentId: 'agent-b', text: 'recursive send' },
      'call-triggered',
    ),
  ).toEqual({ success: false, code: 'SOCIAL_AGENT_SEND_UNAUTHORIZED' });
  expect(send).not.toHaveBeenCalled();
});

it('fails closed when LangChain does not provide a tool-call ID', async () => {
  const send = jest.fn();
  const tool = createHubAgentSendTool(
    'agent-a',
    createHubAgentChatSendPort({
      tenantId: 'tenant-a',
      senderAgentId: 'agent-a',
      turnId: 'assistant-turn-no-call-id',
      isSocialAgentTrigger: false,
      findAgentsById: jest.fn(),
      findAgentsByName: jest.fn(),
      authorizeAgentResource: jest.fn(),
      send,
    }),
  );

  const result = await tool.invoke({ recipientAgentId: 'agent-b', text: 'message' });
  expect(JSON.parse(result as string)).toEqual({
    success: false,
    code: 'SOCIAL_AGENT_SEND_UNAVAILABLE',
  });
  expect(send).not.toHaveBeenCalled();
});

it.each(['unknown', 'unknown_delivery', 'conflict', 'pending'])(
  'does not report a %s Hub result as a successful send',
  async (status) => {
    const port = createHubAgentChatSendPort({
      tenantId: 'tenant-a',
      senderAgentId: 'agent-a',
      turnId: `assistant-turn-${status}`,
      isSocialAgentTrigger: false,
      findAgentsById: jest.fn(async (id: string) => [{ id, tenantId: 'tenant-a' }]),
      findAgentsByName: jest
        .fn()
        .mockResolvedValue([{ id: 'agent-b', name: 'Staff Agent', tenantId: 'tenant-a' }]),
      authorizeAgentResource: jest.fn().mockResolvedValue(true),
      send: jest.fn().mockResolvedValue({ status, deliveryId: 'delivery-1' }),
    });

    const result = await invokeSendTool(
      createHubAgentSendTool('agent-a', port),
      { recipientAgentName: 'Staff Agent', text: 'do not claim an unconfirmed delivery' },
      `call-${status}`,
    );

    expect(result).toEqual({
      success: false,
      status,
      code: status === 'conflict' ? 'SOCIAL_AGENT_SEND_CONFLICT' : 'SOCIAL_AGENT_SEND_UNCONFIRMED',
    });
  },
);
