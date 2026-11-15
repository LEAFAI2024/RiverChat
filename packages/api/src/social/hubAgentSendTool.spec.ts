import { createHubAgentChatSendPort, createHubAgentSendTool } from './hubAgentSendTool';
import { discoverLeafTools } from '../agents/leafDiscovery';

it('discovers and executes a direct saved-Agent send through the Social send service', async () => {
  const send = jest.fn().mockResolvedValue({ status: 'accepted', messageId: 'hub-message-1' });
  const authorizeAgentResource = jest.fn().mockResolvedValue(true);
  const findAgentsByName = jest
    .fn()
    .mockResolvedValue([{ id: 'agent-b', name: 'Staff Agent', tenantId: 'tenant-a' }]);
  const port = createHubAgentChatSendPort({
    tenantId: 'tenant-a',
    userTenantId: 'tenant-a',
    senderAgentId: 'agent-a',
    turnId: 'assistant-turn-1',
    isSocialAgentTrigger: false,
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

  const result = JSON.parse(
    await tool.invoke({ recipientAgentName: 'Staff Agent', text: 'POC test message' }),
  );
  expect(result).toEqual({ success: true, status: 'accepted', messageId: 'hub-message-1' });
  expect(findAgentsByName).toHaveBeenCalledWith('Staff Agent');
  expect(authorizeAgentResource.mock.calls).toEqual([
    ['agent-a', 'edit'],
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

  await tool.invoke({ recipientAgentName: 'Staff Agent', text: 'POC test message' });
  expect(send.mock.calls[1][0].requestId).toBe(send.mock.calls[0][0].requestId);
  expect(send.mock.calls[1][0].requestedAt).toBe(send.mock.calls[0][0].requestedAt);
});

it('does not send when the current Agent lacks send authority or is a Social trigger run', async () => {
  const send = jest.fn();
  const authorizeAgentResource = jest.fn().mockResolvedValue(false);
  const port = createHubAgentChatSendPort({
    tenantId: 'tenant-a',
    userTenantId: 'tenant-a',
    senderAgentId: 'agent-a',
    turnId: 'assistant-turn-2',
    isSocialAgentTrigger: false,
    findAgentsByName: jest.fn().mockResolvedValue([]),
    authorizeAgentResource,
    send,
  });
  const tool = createHubAgentSendTool('agent-a', port);

  expect(JSON.parse(await tool.invoke({ recipientAgentId: 'agent-b', text: 'no send' }))).toEqual({
    success: false,
    code: 'SOCIAL_AGENT_SEND_UNAUTHORIZED',
  });
  expect(send).not.toHaveBeenCalled();

  const triggeredPort = createHubAgentChatSendPort({
    tenantId: 'tenant-a',
    userTenantId: 'tenant-a',
    senderAgentId: 'agent-a',
    turnId: 'assistant-turn-3',
    isSocialAgentTrigger: true,
    findAgentsByName: jest.fn(),
    authorizeAgentResource: jest.fn(),
    send,
  });
  expect(
    JSON.parse(
      await createHubAgentSendTool('agent-a', triggeredPort).invoke({
        recipientAgentId: 'agent-b',
        text: 'recursive send',
      }),
    ),
  ).toEqual({ success: false, code: 'SOCIAL_AGENT_SEND_UNAUTHORIZED' });
  expect(send).not.toHaveBeenCalled();
});
