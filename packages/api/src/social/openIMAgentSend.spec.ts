import { createOpenIMAgentChatSendPort, resolveOpenIMAgentSenderId } from './openIMAgentSend';

describe('resolveOpenIMAgentSenderId', () => {
  it('uses the server-bound Master or Special Agent identity', () => {
    expect(
      resolveOpenIMAgentSenderId({
        provider: 'leaf',
        isMasterConversation: true,
        masterAgentId: 'agent_master',
        specialAgentId: 'agent_staff',
      }),
    ).toBe('agent_master');
    expect(
      resolveOpenIMAgentSenderId({
        provider: 'leaf',
        isMasterConversation: false,
        masterAgentId: 'agent_master',
        specialAgentId: 'agent_staff',
      }),
    ).toBe('agent_staff');
  });

  it('rejects an unbound or non-LEAF identity', () => {
    expect(
      resolveOpenIMAgentSenderId({
        provider: 'leaf',
        isMasterConversation: false,
        masterAgentId: 'agent_master',
      }),
    ).toBeUndefined();
    expect(
      resolveOpenIMAgentSenderId({
        provider: 'openai',
        isMasterConversation: true,
        masterAgentId: 'agent_master',
      }),
    ).toBeUndefined();
  });
});

describe('createOpenIMAgentChatSendPort', () => {
  it('resolves one exact saved Agent and checks both Agents before direct send', async () => {
    const send = jest.fn().mockResolvedValue({ serverMsgID: 'server-1', clientMsgID: 'client-1' });
    const authorizeAgentResource = jest.fn().mockResolvedValue(true);
    const port = createOpenIMAgentChatSendPort({
      tenantId: 'tenant-1',
      senderAgentId: 'agent_master',
      turnId: 'turn-1',
      isSocialAgentTrigger: false,
      getAgentTenantId: async () => 'tenant-1',
      findAgentsByName: async () => [
        { id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' },
      ],
      authorizeAgentResource,
      send,
    });

    await expect(
      port({
        senderAgentId: 'agent_master',
        recipientAgentName: 'Staff Agent',
        text: 'Hello',
      }),
    ).resolves.toEqual({ serverMsgID: 'server-1', clientMsgID: 'client-1' });
    expect(authorizeAgentResource).toHaveBeenCalledWith('agent_master', 'edit');
    expect(authorizeAgentResource).toHaveBeenCalledWith('agent_staff', 'view');
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        senderAgentId: 'agent_master',
        recipientAgentId: 'agent_staff',
        text: 'Hello',
      }),
    );
  });

  it('rejects ambiguous recipient names without sending', async () => {
    const send = jest.fn();
    const port = createOpenIMAgentChatSendPort({
      tenantId: 'tenant-1',
      senderAgentId: 'agent_master',
      turnId: 'turn-1',
      isSocialAgentTrigger: false,
      getAgentTenantId: async () => 'tenant-1',
      findAgentsByName: async () => [
        { id: 'agent_1', name: 'Staff Agent', tenantId: 'tenant-1' },
        { id: 'agent_2', name: 'Staff Agent', tenantId: 'tenant-1' },
      ],
      authorizeAgentResource: async () => true,
      send,
    });

    await expect(
      port({
        senderAgentId: 'agent_master',
        recipientAgentName: 'Staff Agent',
        text: 'Hello',
      }),
    ).rejects.toMatchObject({ message: 'SOCIAL_AGENT_DM_UNAUTHORIZED' });
    expect(send).not.toHaveBeenCalled();
  });
});
