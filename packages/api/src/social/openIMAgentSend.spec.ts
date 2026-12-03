import {
  createOpenIMAgentChatSendPort,
  isOpenIMAgentPreflightFailure,
  resolveOpenIMAgentChatRecipient,
  resolveOpenIMAgentSenderId,
} from './openIMAgentSend';

describe('Agent send rejection diagnostics', () => {
  const request = {
    senderAgentId: 'agent_staff',
    recipientAgentName: 'Master Agent',
    text: 'synthetic',
  };
  const setup = () => ({
    tenantId: 'tenant',
    senderAgentId: 'agent_staff',
    masterAgentId: 'agent_master',
    turnId: 'turn',
    isSocialAgentTrigger: false,
    getAgentTenantId: jest.fn().mockResolvedValue('tenant'),
    findAgentsByName: jest.fn().mockResolvedValue([]),
    authorizeAgentResource: jest.fn().mockResolvedValue(true),
    send: jest.fn(),
    reportRejection: jest.fn(),
  });
  it.each([
    ['missing_tenant', { tenantId: '' }, {}],
    ['invalid_turn', { turnId: '' }, {}],
    ['social_trigger', { isSocialAgentTrigger: true }, {}],
    ['sender_mismatch', {}, { senderAgentId: 'other' }],
    ['master_binding_missing', { masterAgentId: '' }, {}],
    ['recipient_missing', {}, { recipientAgentName: 'nonexistent' }],
    ['recipient_same_sender', {}, { recipientAgentId: 'agent_staff' }],
    ['recipient_invalid', {}, { recipientAgentId: ' invalid ' }],
  ])('records %s only, without altering the public error', async (reason, overrides, changes) => {
    const deps = { ...setup(), ...overrides };
    await expect(resolveOpenIMAgentChatRecipient(deps, { ...request, ...changes })).rejects.toThrow(
      'SOCIAL_AGENT_DM_UNAUTHORIZED',
    );
    expect(deps.reportRejection).toHaveBeenCalledWith(reason, 'initial');
    expect(deps.send).not.toHaveBeenCalled();
  });
  it.each([
    ['sender_tenant_mismatch', 'other', 'tenant', true, true],
    ['recipient_tenant_mismatch', 'tenant', 'other', true, true],
    ['sender_edit_denied', 'tenant', 'tenant', false, true],
    ['recipient_view_denied', 'tenant', 'tenant', true, false],
  ])(
    'records %s after authorization',
    async (reason, senderTenant, recipientTenant, edit, view) => {
      const deps = setup();
      deps.getAgentTenantId
        .mockResolvedValueOnce(senderTenant)
        .mockResolvedValueOnce(recipientTenant);
      deps.authorizeAgentResource.mockResolvedValueOnce(edit).mockResolvedValueOnce(view);
      await expect(resolveOpenIMAgentChatRecipient(deps, request, 'recheck')).rejects.toThrow(
        'SOCIAL_AGENT_DM_UNAUTHORIZED',
      );
      expect(deps.reportRejection).toHaveBeenCalledWith(reason, 'recheck');
      expect(deps.send).not.toHaveBeenCalled();
    },
  );
  it('does not report an authorized request', async () => {
    const deps = setup();
    await expect(resolveOpenIMAgentChatRecipient(deps, request)).resolves.toBe('agent_master');
    expect(deps.reportRejection).not.toHaveBeenCalled();
  });
  it('preserves rejection when diagnostic logging fails', async () => {
    const deps = setup();
    deps.tenantId = '';
    deps.reportRejection.mockImplementation(() => {
      throw new Error('logger unavailable');
    });
    await expect(resolveOpenIMAgentChatRecipient(deps, request)).rejects.toThrow(
      'SOCIAL_AGENT_DM_UNAUTHORIZED',
    );
  });
});

it('fences a server-owned direct operation without creating tool history', async () => {
  const prepareHistory = jest.fn();
  const reserveMessage = jest.fn().mockResolvedValue({ release: jest.fn() });
  const send = jest.fn().mockResolvedValue({ serverMsgID: 'server-1', clientMsgID: 'client-1' });
  const port = createOpenIMAgentChatSendPort({
    tenantId: 'tenant-1',
    senderAgentId: 'agent_staff',
    masterAgentId: 'agent_master',
    turnId: 'turn-1',
    isSocialAgentTrigger: false,
    getAgentTenantId: async () => 'tenant-1',
    findAgentsByName: async () => [],
    authorizeAgentResource: async () => true,
    prepareHistory,
    reserveMessage,
    send,
  });
  await port({
    senderAgentId: 'agent_staff',
    recipientAgentName: 'Master Agent',
    text: 'Synthetic test',
    directOperationId: 'response-1',
  });
  expect(reserveMessage).toHaveBeenCalledTimes(1);
  expect(prepareHistory).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
});

it('rechecks authorization before a direct operation reaches transport', async () => {
  const authorizeAgentResource = jest
    .fn()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const release = jest.fn().mockResolvedValue(true);
  const send = jest.fn();
  const port = createOpenIMAgentChatSendPort({
    tenantId: 'tenant-1',
    senderAgentId: 'agent_staff',
    masterAgentId: 'agent_master',
    turnId: 'turn-1',
    isSocialAgentTrigger: false,
    getAgentTenantId: async () => 'tenant-1',
    findAgentsByName: async () => [],
    authorizeAgentResource,
    reserveMessage: async () => ({ release }),
    send,
  });
  await expect(
    port({
      senderAgentId: 'agent_staff',
      recipientAgentName: 'Master Agent',
      text: 'Synthetic test',
      directOperationId: 'response-1',
    }),
  ).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  expect(release).toHaveBeenCalledTimes(1);
});

it('does not send the same direct operation twice when its fence is already reserved', async () => {
  const send = jest.fn().mockResolvedValue({ serverMsgID: 'server', clientMsgID: 'client' });
  const reserveMessage = jest
    .fn()
    .mockResolvedValueOnce({ release: jest.fn() })
    .mockResolvedValueOnce(null);
  const port = createOpenIMAgentChatSendPort({
    tenantId: 'tenant-1',
    senderAgentId: 'agent_staff',
    masterAgentId: 'agent_master',
    turnId: 'turn-1',
    isSocialAgentTrigger: false,
    getAgentTenantId: async () => 'tenant-1',
    findAgentsByName: async () => [],
    authorizeAgentResource: async () => true,
    reserveMessage,
    send,
  });
  const request = {
    senderAgentId: 'agent_staff',
    recipientAgentName: 'Master Agent',
    text: 'Synthetic test',
    directOperationId: 'response-1',
  };
  await port(request);
  await expect(port(request)).rejects.toThrow('SOCIAL_AGENT_DM_OUTCOME_UNCONFIRMED');
  expect(send).toHaveBeenCalledTimes(1);
  expect(reserveMessage.mock.calls[0][0].clientMsgID).toBe(
    reserveMessage.mock.calls[1][0].clientMsgID,
  );
});

describe('Agent message history transport barrier', () => {
  const request = {
    senderAgentId: 'agent_staff',
    recipientAgentName: 'Master Agent',
    text: 'Synthetic result',
    toolCallId: 'call-history',
  };
  function historySetup() {
    const settle = jest.fn().mockResolvedValue(undefined);
    const assertCanSend = jest.fn().mockResolvedValue(undefined);
    const prepareHistory = jest
      .fn()
      .mockResolvedValue({ status: 'prepared', settle, assertCanSend });
    const release = jest.fn().mockResolvedValue(true);
    const reserveMessage = jest.fn().mockResolvedValue({ release });
    const authorize = jest.fn().mockResolvedValue(true);
    const send = jest.fn(async (message: { clientMsgID: string }) => ({
      serverMsgID: 'server',
      clientMsgID: message.clientMsgID,
    }));
    const port = createOpenIMAgentChatSendPort({
      tenantId: 'tenant',
      senderAgentId: 'agent_staff',
      masterAgentId: 'agent_master',
      turnId: 'turn',
      isSocialAgentTrigger: false,
      getAgentTenantId: async () => 'tenant',
      findAgentsByName: async () => [],
      authorizeAgentResource: authorize,
      reserveMessage,
      send,
      prepareHistory,
    });
    return {
      port,
      send,
      prepareHistory,
      reserveMessage,
      release,
      settle,
      assertCanSend,
      authorize,
    };
  }
  it('persists canonical payload before transport and receipt before returning accepted', async () => {
    const s = historySetup();
    await s.port(request);
    expect(s.prepareHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        senderAgentId: 'agent_staff',
        recipientAgentId: 'agent_master',
        recipient: 'Master Agent',
        message: 'Synthetic result',
        toolCallId: 'call-history',
      }),
    );
    expect(s.prepareHistory.mock.invocationCallOrder[0]).toBeLessThan(
      s.send.mock.invocationCallOrder[0],
    );
    expect(s.send.mock.invocationCallOrder[0]).toBeLessThan(s.settle.mock.invocationCallOrder[0]);
    expect(s.settle).toHaveBeenCalledWith('{"status":"accepted"}');
    expect(s.authorize).toHaveBeenCalledTimes(4);
  });
  it('does not send an already prepared or settled call again', async () => {
    const s = historySetup();
    s.prepareHistory.mockResolvedValue({ status: 'existing', output: '{"status":"accepted"}' });
    await expect(s.port(request)).rejects.toThrow('OUTCOME_UNCONFIRMED');
    expect(s.send).not.toHaveBeenCalled();
    expect(s.reserveMessage).not.toHaveBeenCalled();
  });
  it('does not send when durable history preparation fails', async () => {
    const s = historySetup();
    s.prepareHistory.mockRejectedValue(new Error('private storage failure'));
    const error = await s.port(request).catch((cause: unknown) => cause);
    expect(isOpenIMAgentPreflightFailure(error)).toBe(true);
    expect(s.send).not.toHaveBeenCalled();
  });
  it('settles an abort before transport as not sent and releases only its own fence', async () => {
    const s = historySetup();
    s.assertCanSend.mockRejectedValue(new Error('aborted'));
    const error = await s.port(request).catch((cause: unknown) => cause);
    expect(isOpenIMAgentPreflightFailure(error)).toBe(true);
    expect(s.send).not.toHaveBeenCalled();
    expect(s.settle).toHaveBeenCalledWith('{"status":"not_sent","code":"PRECHECK_FAILED"}');
    expect(s.release).toHaveBeenCalledTimes(1);
  });
  it('does not trust history preparation when live Agent access was revoked during persistence', async () => {
    const s = historySetup();
    s.prepareHistory.mockImplementation(async () => {
      s.authorize.mockResolvedValue(false);
      return { status: 'prepared', settle: s.settle, assertCanSend: s.assertCanSend };
    });
    await expect(s.port(request)).rejects.toThrow('PRECHECK_FAILED');
    expect(s.send).not.toHaveBeenCalled();
    expect(s.settle).toHaveBeenCalledWith('{"status":"not_sent","code":"PRECHECK_FAILED"}');
  });
  it('keeps accepted transport with failed receipt persistence unknown and retains the fence', async () => {
    const s = historySetup();
    s.settle.mockRejectedValue(new Error('receipt store unavailable'));
    const error = await s.port(request).catch((cause: unknown) => cause);
    expect(isOpenIMAgentPreflightFailure(error)).toBe(false);
    expect(s.send).toHaveBeenCalledTimes(1);
    expect(s.release).not.toHaveBeenCalled();
    expect(s.settle).toHaveBeenLastCalledWith(
      '{"status":"unknown","code":"SEND_OUTCOME_UNCONFIRMED"}',
    );
  });
});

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

  it('routes the reserved Master Agent label through the server-bound Master identity', async () => {
    const send = jest.fn().mockResolvedValue({ serverMsgID: 'server-1', clientMsgID: 'client-1' });
    const findAgentsByName = jest.fn().mockResolvedValue([]);
    const authorizeAgentResource = jest.fn().mockResolvedValue(true);
    const port = createOpenIMAgentChatSendPort({
      tenantId: 'tenant-1',
      senderAgentId: 'agent_staff',
      masterAgentId: 'agent_master',
      turnId: 'turn-1',
      isSocialAgentTrigger: false,
      getAgentTenantId: async () => 'tenant-1',
      findAgentsByName,
      authorizeAgentResource,
      send,
    });

    await expect(
      port({
        senderAgentId: 'agent_staff',
        recipientAgentName: 'Master Agent',
        text: 'Search result: no matching synthetic file.',
      }),
    ).resolves.toMatchObject({ serverMsgID: 'server-1' });
    expect(findAgentsByName).not.toHaveBeenCalled();
    expect(authorizeAgentResource).toHaveBeenCalledWith('agent_master', 'view');
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ recipientAgentId: 'agent_master' }),
    );
  });

  it('fails closed when the canonical Master binding is absent or unauthorized', async () => {
    const findAgentsByName = jest
      .fn()
      .mockResolvedValue([{ id: 'other-agent', name: 'Master Agent', tenantId: 'tenant-1' }]);
    const send = jest.fn();
    const base = {
      tenantId: 'tenant-1',
      senderAgentId: 'agent_staff',
      turnId: 'turn-1',
      isSocialAgentTrigger: false,
      getAgentTenantId: async () => 'tenant-1',
      findAgentsByName,
      authorizeAgentResource: async () => true,
      send,
    };
    await expect(
      resolveOpenIMAgentChatRecipient(base, {
        senderAgentId: 'agent_staff',
        recipientAgentName: 'Master Agent',
        text: 'Hello',
      }),
    ).rejects.toMatchObject({ message: 'SOCIAL_AGENT_DM_UNAUTHORIZED' });
    expect(findAgentsByName).not.toHaveBeenCalled();

    const unauthorized = createOpenIMAgentChatSendPort({
      ...base,
      masterAgentId: 'agent_master',
      authorizeAgentResource: async (_id, permission) => permission !== 'view',
    });
    await expect(
      unauthorized({
        senderAgentId: 'agent_staff',
        recipientAgentName: 'Master Agent',
        text: 'Hello',
      }),
    ).rejects.toMatchObject({ message: 'SOCIAL_AGENT_DM_UNAUTHORIZED' });
    expect(send).not.toHaveBeenCalled();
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
