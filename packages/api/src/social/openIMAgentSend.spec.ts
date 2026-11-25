import {
  createOpenIMAgentChatSendPort,
  isOpenIMAgentPreflightFailure,
  resolveOpenIMAgentChatRecipient,
  resolveOpenIMAgentSenderId,
} from './openIMAgentSend';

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
  it('resolves a recipient before staging and rechecks authorization before sending', async () => {
    const send = jest.fn();
    const authorize = jest.fn().mockResolvedValue(true);
    const deps = {
      tenantId: 'tenant-1',
      senderAgentId: 'agent_master',
      turnId: 'turn-1',
      isSocialAgentTrigger: false,
      getAgentTenantId: async () => 'tenant-1',
      findAgentsByName: async () => [
        { id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' },
      ],
      authorizeAgentResource: authorize,
      send,
    };
    const request = {
      senderAgentId: 'agent_master',
      recipientAgentName: 'Staff Agent',
      text: 'Hello',
    };
    expect(await resolveOpenIMAgentChatRecipient(deps, request)).toBe('agent_staff');
    authorize.mockResolvedValue(false);
    const failure = await createOpenIMAgentChatSendPort(deps)({
      ...request,
      recipientAgentId: 'agent_staff',
    }).catch((error: unknown) => error);
    expect(isOpenIMAgentPreflightFailure(failure)).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it('uses the trusted tool call identity to distinguish separate sends while keeping retries stable', async () => {
    const send = jest.fn(async (message: { clientMsgID: string }) => ({
      serverMsgID: 'server',
      clientMsgID: message.clientMsgID,
    }));
    const port = createOpenIMAgentChatSendPort({
      tenantId: 'tenant-1',
      senderAgentId: 'agent_master',
      turnId: 'turn-1',
      isSocialAgentTrigger: false,
      getAgentTenantId: async () => 'tenant-1',
      findAgentsByName: async () => [
        { id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' },
      ],
      authorizeAgentResource: async () => true,
      reserveMessage: async () => ({ release: async () => true }),
      send,
    });
    const input = {
      senderAgentId: 'agent_master',
      recipientAgentName: 'Staff Agent',
      text: 'Hello',
    };
    await port({ ...input, toolCallId: 'call-1' });
    await port({ ...input, toolCallId: 'call-1' });
    await port({ ...input, toolCallId: 'call-2' });
    expect(send.mock.calls[0][0].clientMsgID).toBe(send.mock.calls[1][0].clientMsgID);
    expect(send.mock.calls[0][0].clientMsgID).not.toBe(send.mock.calls[2][0].clientMsgID);
  });

  it('retains the reservation if the transport outcome is unknown', async () => {
    const release = jest.fn().mockResolvedValue(true);
    const send = jest.fn().mockRejectedValue(new Error('network lost'));
    const port = createOpenIMAgentChatSendPort({
      tenantId: 'tenant-1',
      senderAgentId: 'agent_master',
      turnId: 'turn-1',
      isSocialAgentTrigger: false,
      getAgentTenantId: async () => 'tenant-1',
      findAgentsByName: async () => [
        { id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' },
      ],
      authorizeAgentResource: async () => true,
      reserveMessage: async () => ({ release }),
      send,
    });
    await expect(
      port({
        senderAgentId: 'agent_master',
        recipientAgentName: 'Staff Agent',
        text: 'Hello',
        toolCallId: 'call-1',
      }),
    ).rejects.toThrow('network lost');
    expect(release).not.toHaveBeenCalled();
  });

  it('fails before transport if durable fencing is unavailable', async () => {
    const send = jest.fn();
    const port = createOpenIMAgentChatSendPort({
      tenantId: 'tenant-1',
      senderAgentId: 'agent_master',
      turnId: 'turn-1',
      isSocialAgentTrigger: false,
      getAgentTenantId: async () => 'tenant-1',
      findAgentsByName: async () => [
        { id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' },
      ],
      authorizeAgentResource: async () => true,
      send,
    });
    await expect(
      port({
        senderAgentId: 'agent_master',
        recipientAgentName: 'Staff Agent',
        text: 'Hello',
        toolCallId: 'call-1',
      }),
    ).rejects.toThrow('SOCIAL_AGENT_DM_FENCE_UNAVAILABLE');
    expect(send).not.toHaveBeenCalled();
  });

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
