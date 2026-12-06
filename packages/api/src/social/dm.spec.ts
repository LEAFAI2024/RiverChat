import express from 'express';
import request from 'supertest';
import { createHash } from 'node:crypto';
import { createDirectMessageHandler, parseDirectMessage } from './dm';
import { createDirectChatDelivery } from './directDelivery';

type MessageFenceStore = ReturnType<
  NonNullable<Parameters<typeof createDirectMessageHandler>[0]['createMessageFenceStore']>
>;

const conversationId = 'cf121d42-0cf4-44c5-a1b7-96a752325cc2';
function setup(
  createMessageFenceStore?:
    | Parameters<typeof createDirectMessageHandler>[0]['createMessageFenceStore']
    | null,
  authorizeSenderAction?:
    | Parameters<typeof createDirectMessageHandler>[0]['authorizeSenderAction']
    | null,
  reportAgentSendRejection = jest.fn(),
) {
  const reserveFence = jest
    .fn<ReturnType<MessageFenceStore['reserve']>, Parameters<MessageFenceStore['reserve']>>()
    .mockResolvedValue({ status: 'reserved', reservationId: 'fence-reservation' });
  const releaseFence = jest
    .fn<ReturnType<MessageFenceStore['release']>, Parameters<MessageFenceStore['release']>>()
    .mockResolvedValue(true);
  const defaultFenceStore: NonNullable<
    Parameters<typeof createDirectMessageHandler>[0]['createMessageFenceStore']
  > = (authorize, authorizeRelease) => ({
    reserve: async (...args) => {
      if (!(await authorize(args[0]))) throw new Error('AGENT_MESSAGE_FENCE_FORBIDDEN');
      return reserveFence(...args);
    },
    release: async (key, reservationId) => {
      if (!(await authorizeRelease(key, reservationId)))
        throw new Error('AGENT_MESSAGE_FENCE_FORBIDDEN');
      return releaseFence(key, reservationId);
    },
  });
  const effectiveCreateMessageFenceStore =
    createMessageFenceStore === null ? undefined : (createMessageFenceStore ?? defaultFenceStore);
  const effectiveAuthorizeSenderAction =
    authorizeSenderAction === null
      ? undefined
      : (authorizeSenderAction ?? jest.fn().mockResolvedValue(true));
  const send: jest.MockedFunction<Parameters<typeof createDirectMessageHandler>[0]['send']> =
    jest.fn(async (_req, message) => ({
      serverMsgID: 'server-1',
      clientMsgID: message.clientMsgID,
    }));
  const getMessages = jest.fn().mockResolvedValue([]);
  const saveUserMessage = jest.fn().mockImplementation(async (_req, message) => message);
  const statuses: Array<{ messageId?: string; socialDelivery?: { state?: string } }> = [];
  const saveStatus = jest.fn().mockImplementation(async (_ctx, message) => {
    const index = statuses.findIndex((status) => status.messageId === message.messageId);
    if (index < 0) {
      if (message.socialDelivery?.state !== 'pending') return undefined;
      statuses.push(message);
      return message;
    }
    if (statuses[index].socialDelivery?.state !== 'pending') return undefined;
    statuses[index] = message;
    return message;
  });
  const authorize = jest.fn().mockResolvedValue(true);
  const getAgentTenantId = jest.fn().mockResolvedValue('tenant-1');
  const agents = [
    { id: 'agent_master', name: 'Master Agent', tenantId: 'tenant-1' },
    { id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' },
    { id: 'agent_marketing', name: 'Marketing Agent', tenantId: 'tenant-1' },
    { id: 'agent_operations', name: 'Operations Agent', tenantId: 'tenant-1' },
    { id: 'agent_sales', name: 'Sales Agent', tenantId: 'tenant-1' },
    { id: 'agent_staff_colon', name: 'Staff Agent:', tenantId: 'tenant-1' },
    { id: 'agent_staff_colon_hello', name: 'Staff Agent: Hello', tenantId: 'tenant-1' },
    { id: 'agent_staff_assistant', name: 'Staff Agent Assistant', tenantId: 'tenant-1' },
    { id: 'agent_staff_time', name: 'Staff Agent 請在14', tenantId: 'tenant-1' },
    { id: 'agent_staff_url', name: 'Staff Agent 請查 https', tenantId: 'tenant-1' },
    { id: 'agent_staff_chinese_colon', name: 'Staff Agent 請注意', tenantId: 'tenant-1' },
    { id: 'agent_operating', name: 'Operating Agent', tenantId: 'tenant-1' },
    { id: 'agent_to_agent', name: 'To Agent', tenantId: 'tenant-1' },
    { id: 'agent_agent', name: 'Agent', tenantId: 'tenant-1' },
    { id: 'agent_given_agent', name: '給Agent', tenantId: 'tenant-1' },
    { id: 'agent_given_space_agent', name: '給 Agent', tenantId: 'tenant-1' },
    { id: 'agent_give_space_agent', name: '给 Agent', tenantId: 'tenant-1' },
    { id: 'agent_research_development', name: 'Research and Development', tenantId: 'tenant-1' },
    { id: 'agent_research', name: 'Research', tenantId: 'tenant-1' },
    { id: 'agent_development', name: 'Development', tenantId: 'tenant-1' },
    { id: 'agent_chinese_full', name: '研和發', tenantId: 'tenant-1' },
    { id: 'agent_chinese_research', name: '研', tenantId: 'tenant-1' },
    { id: 'agent_chinese_development', name: '發', tenantId: 'tenant-1' },
    { id: 'agent_tony', name: 'Tony', tenantId: 'tenant-1' },
    { id: 'agent_tommy', name: 'Tommy', tenantId: 'tenant-1' },
    { id: 'agent_toby', name: 'Toby', tenantId: 'tenant-1' },
  ].map((agent) => ({ ...agent, resourceId: `resource-${agent.id}` }));
  const findAgentsByName = jest
    .fn()
    .mockImplementation(async (name) =>
      agents.filter((agent) => agent.name.toLowerCase() === name.toLowerCase()),
    );
  const getAccessibleAgentIds = jest
    .fn()
    .mockResolvedValue(agents.map((agent) => agent.resourceId));
  const listAgents = jest
    .fn()
    .mockImplementation(async (accessibleAgentIds) =>
      agents.filter(
        (agent) => accessibleAgentIds == null || accessibleAgentIds.includes(agent.resourceId),
      ),
    );
  const logCommunicationContextUnavailable = jest.fn();
  const logSocialCommunicationBinding = jest.fn();
  const logAgentCommunicationAvailability = jest.fn();
  const claim = jest.fn().mockResolvedValue({ claimed: true });
  const initializeModel = jest.fn((_req, res) => res.sendStatus(204));
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    Object.assign(req, {
      user: {
        id: 'user-1',
        provider: req.headers['x-test-provider'] === 'local' ? 'local' : 'leaf',
        name: 'Lin',
      },
    });
    if (req.headers['x-test-social'] === '1') Object.assign(req, { _isSocialAgentTrigger: true });
    if (req.headers['x-test-unbound'] !== '1') {
      Object.assign(res.locals, {
        leafMasterConversation: req.headers['x-test-special'] !== '1',
        leafMasterAgentId: req.headers['x-test-special'] === '1' ? null : 'agent_master',
        leafCanonicalMasterRecipientId:
          req.headers['x-test-no-canonical'] === '1' ? null : 'agent_master',
        leafSpecialAgentId:
          req.headers['x-test-marketing'] === '1'
            ? 'agent_marketing'
            : req.headers['x-test-special'] === '1'
              ? 'agent_staff'
              : null,
        leafMasterTenantId: 'tenant-1',
      });
    }
    next();
  });
  app.use(
    createDirectMessageHandler({
      enabled: true,
      tenantId: 'tenant-1',
      reportAgentSendRejection,
      getAccessibleAgentIds,
      listAgents,
      logCommunicationContextUnavailable,
      logSocialCommunicationBinding,
      logAgentCommunicationAvailability,
      findAgentsByName,
      getAgentTenantId,
      authorize,
      ...(effectiveAuthorizeSenderAction && {
        authorizeSenderAction: effectiveAuthorizeSenderAction,
      }),
      send,
      claim,
      getMessages,
      saveStatus,
      saveUserMessage,
      ...(effectiveCreateMessageFenceStore && {
        createMessageFenceStore: effectiveCreateMessageFenceStore,
        getMessageFenceKey: () => 'ab'.repeat(32),
        inMessageFenceOwnerScope: async (_user, _tenant, fn) => fn(),
      }),
    }),
  );
  app.post('/', initializeModel);
  app.post('/resume', initializeModel);
  return {
    app,
    send,
    getMessages,
    saveUserMessage,
    saveStatus,
    statuses,
    authorize,
    getAgentTenantId,
    findAgentsByName,
    getAccessibleAgentIds,
    listAgents,
    logCommunicationContextUnavailable,
    logSocialCommunicationBinding,
    logAgentCommunicationAvailability,
    claim,
    initializeModel,
    reportAgentSendRejection,
    reserveFence,
    releaseFence,
  };
}
const body = {
  generationProtocolVersion: 2,
  text: '#DM Staff Agent\nHello',
  messageId: 'user-message-1',
  conversationId,
};
it('fails closed for LEAF when the message action authority is unavailable', async () => {
  const s = setup(undefined, null);
  await request(s.app).post('/').send(body).expect(403);
  expect(s.authorize).not.toHaveBeenCalledWith(expect.anything(), 'agent_master', 'edit');
  expect(s.send).not.toHaveBeenCalled();
});

it('allows the sender action without granting Agent configuration EDIT', async () => {
  const action = jest.fn().mockResolvedValue(true);
  const s = setup(undefined, action);
  s.authorize.mockImplementation(async (_req, _id, permission) => permission !== 'edit');
  await request(s.app).post('/').send(body).expect(200);
  expect(action).toHaveBeenCalled();
  expect(s.send).toHaveBeenCalledTimes(1);
});

it('denies #DM when the request-bound sender action policy denies', async () => {
  const action = jest.fn().mockResolvedValue(false);
  const s = setup(undefined, action);
  await request(s.app).post('/').send(body).expect(403);
  expect(action).toHaveBeenCalledWith(
    expect.objectContaining({ user: expect.objectContaining({ id: 'user-1' }) }),
    { senderAgentId: 'agent_master', conversationId },
  );
  expect(s.send).not.toHaveBeenCalled();
  expect(s.saveUserMessage).not.toHaveBeenCalled();
  expect(s.saveStatus).not.toHaveBeenCalled();
  expect(s.reportAgentSendRejection).toHaveBeenCalledTimes(1);
  expect(s.reportAgentSendRejection).toHaveBeenCalledWith('sender_action_denied', 'initial');
});

it('reports recipient VIEW denial without logging message or identity data', async () => {
  const report = jest.fn();
  const s = setup(undefined, jest.fn().mockResolvedValue(true), report);
  s.authorize.mockImplementation(async (_req, _id, permission) => permission !== 'view');

  await request(s.app).post('/').send(body).expect(403);

  expect(report).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith('recipient_view_denied', 'initial');
  expect(s.send).not.toHaveBeenCalled();
  expect(s.saveUserMessage).not.toHaveBeenCalled();
  expect(s.saveStatus).not.toHaveBeenCalled();
});

it('reports a missing server-bound sender and does not persist the command', async () => {
  const report = jest.fn();
  const s = setup(undefined, undefined, report);

  await request(s.app).post('/').set('x-test-provider', 'local').send(body).expect(403);

  expect(report).toHaveBeenCalledTimes(1);
  expect(report).toHaveBeenCalledWith('sender_binding_missing', 'initial');
  expect(s.authorize).not.toHaveBeenCalled();
  expect(s.saveUserMessage).not.toHaveBeenCalled();
  expect(s.send).not.toHaveBeenCalled();
});

it('rechecks the allowed sender action before #DM transport', async () => {
  const action = jest.fn().mockResolvedValue(true);
  const s = setup(undefined, action);
  await request(s.app).post('/').send(body).expect(200);
  expect(action.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(Math.max(...action.mock.invocationCallOrder)).toBeLessThan(
    s.send.mock.invocationCallOrder[0],
  );
  expect(s.send).toHaveBeenCalledTimes(1);
});

it('does not expose the communication port when sender action authorization denies', async () => {
  const action = jest.fn().mockResolvedValue(false);
  const s = setup(undefined, action);
  await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .send({ ...body, text: 'ordinary message' })
    .expect(204);
  const locals = s.initializeModel.mock.calls[0][1].locals;
  expect(locals.agentCommunicationSend).toBeUndefined();
  expect(locals.agentCommunicationContext).toBeUndefined();
  expect(action).toHaveBeenCalledWith(expect.anything(), {
    senderAgentId: 'agent_staff',
    conversationId,
  });
  expect(s.send).not.toHaveBeenCalled();
});
it('does not bind a direct-message turn to a compaction anchor', async () => {
  const s = setup();
  await request(s.app)
    .post('/')
    .send({ ...body, text: 'Summarize the conversation.', compact: true })
    .expect(204);

  const locals = s.initializeModel.mock.calls[0][1].locals;
  expect(locals.bindAgentCommunicationForConversation).toBeUndefined();
  expect(locals.agentCommunicationSend).toBeUndefined();
  expect(locals.agentCommunicationContext).toBeUndefined();
});

it('uses the server-validated conversation for a resume with no body conversation ID', async () => {
  const action = jest.fn().mockResolvedValue(true);
  const s = setup(null, action);
  await request(s.app)
    .post('/resume')
    .set('x-test-special', '1')
    .send({ text: 'resume', messageId: body.messageId })
    .expect(204);
  const locals = s.initializeModel.mock.calls[0][1].locals;
  await locals.bindResumedAgentCommunication({
    ownerUserId: 'user-1',
    conversationId,
    agentId: 'agent_staff',
    turnId: body.messageId,
  });
  await expect(
    locals.agentCommunicationSend({
      senderAgentId: 'agent_staff',
      recipientAgentName: 'Master Agent',
      text: 'test',
      toolCallId: 'call-1',
    }),
  ).rejects.toThrow('SOCIAL_AGENT_DM_FENCE_UNAVAILABLE');
  expect(action).toHaveBeenCalledWith(expect.anything(), {
    senderAgentId: 'agent_staff',
    conversationId,
  });
  expect(s.send).not.toHaveBeenCalled();
});

it('rechecks the action when reserving the fence after authorization is revoked', async () => {
  const action = jest.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  const store: NonNullable<
    Parameters<typeof createDirectMessageHandler>[0]['createMessageFenceStore']
  > = (authorize) => ({
    reserve: async (key) => {
      if (!(await authorize(key))) throw new Error('AGENT_MESSAGE_FENCE_FORBIDDEN');
      return { status: 'reserved', reservationId: 'reservation' };
    },
    release: async () => true,
  });
  const s = setup(store, action);
  await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .send({ ...body, text: 'ordinary message' })
    .expect(204);
  const port = s.initializeModel.mock.calls[0][1].locals.agentCommunicationSend;
  await expect(
    port({
      senderAgentId: 'agent_staff',
      recipientAgentName: 'Master Agent',
      text: 'test',
      toolCallId: 'call-1',
    }),
  ).rejects.toThrow();
  expect(action).toHaveBeenCalledTimes(2);
  expect(s.send).not.toHaveBeenCalled();
});
it('binds the message fence to the authenticated request and retains it after transport acceptance', async () => {
  const reserve = jest.fn().mockResolvedValue({ status: 'reserved', reservationId: 'reservation' });
  const release = jest.fn().mockImplementation(async (_key, id) => id === 'reservation');
  const createStore = jest.fn().mockReturnValue({ reserve, release });
  const s = setup(createStore);
  await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .set('x-test-social', '1')
    .send({ ...body, text: 'Please check this.' })
    .expect(204);
  const port = s.initializeModel.mock.calls[0][1].locals.agentCommunicationSend;
  await port({
    senderAgentId: 'agent_staff',
    recipientAgentName: 'Master Agent',
    text: 'Hello',
    toolCallId: 'call-1',
  });
  expect(reserve).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId: 'tenant-1',
      ownerUserId: 'user-1',
      conversationId,
      turnId: 'user-message-1',
      senderAgentId: 'agent_staff',
      recipientAgentId: 'agent_master',
    }),
    expect.stringMatching(/^[a-f0-9]{64}$/),
    expect.stringMatching(/^[a-f0-9-]{36}$/),
  );
  expect(s.send).toHaveBeenCalledTimes(1);
  expect(release).not.toHaveBeenCalled();
  expect(JSON.stringify(reserve.mock.calls)).not.toContain('Hello');
});
it('reports only safe binding state for an incoming Agent turn', async () => {
  const s = setup();
  await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .set('x-test-social', '1')
    .send({ ...body, text: 'private content' })
    .expect(204);
  expect(s.logSocialCommunicationBinding).toHaveBeenCalledWith({
    enabled: true,
    principal: true,
    senderBound: true,
    tenantMatches: true,
    freshTurn: true,
    turnIdPresent: true,
    channelBound: true,
  });
  expect(JSON.stringify(s.logSocialCommunicationBinding.mock.calls)).not.toContain(
    'private content',
  );
});
it('reports a replay turn without claiming a send channel was bound', async () => {
  const s = setup();
  await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .set('x-test-social', '1')
    .send({ ...body, isContinued: true })
    .expect(204);
  expect(s.logSocialCommunicationBinding).toHaveBeenCalledWith(
    expect.objectContaining({ freshTurn: false, channelBound: false }),
  );
});
it('reports exact normal-turn tool availability using safe facts only', async () => {
  const s = setup();
  await request(s.app)
    .post('/')
    .send({ ...body, text: 'A private synthetic request.' })
    .expect(204);
  const res = s.initializeModel.mock.calls[0][1];
  expect(res.locals.logAgentCommunicationAvailability).toBeInstanceOf(Function);
  res.locals.logAgentCommunicationAvailability({
    leafRequest: true,
    primaryAgent: true,
    toolAvailable: true,
  });
  expect(s.logAgentCommunicationAvailability).toHaveBeenCalledWith({
    enabled: true,
    principal: true,
    senderBound: true,
    tenantMatches: true,
    freshTurn: true,
    turnIdPresent: true,
    channelBound: true,
    leafRequest: true,
    primaryAgent: true,
    toolAvailable: true,
  });
  expect(JSON.stringify(s.logAgentCommunicationAvailability.mock.calls)).not.toContain(
    'A private synthetic request.',
  );
});
it('continues an incoming Agent turn when diagnostic logging fails', async () => {
  const s = setup();
  s.logSocialCommunicationBinding.mockImplementation(() => {
    throw new Error('diagnostic failure');
  });
  await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .set('x-test-social', '1')
    .send({ ...body, text: 'Please check this.' })
    .expect(204);
  expect(s.initializeModel).toHaveBeenCalledTimes(1);
  expect(s.initializeModel.mock.calls[0][1].locals.agentCommunicationSend).toBeInstanceOf(Function);
});
it('binds a new conversation only after its trusted owner and Agent scope are captured', async () => {
  const s = setup();
  await request(s.app)
    .post('/')
    .set('x-test-unbound', '1')
    .send({ ...body, text: 'Please tell Staff Agent good morning.' })
    .expect(204);

  const res = s.initializeModel.mock.calls[0][1];
  expect(res.locals.agentCommunicationSend).toBeUndefined();
  expect(res.locals.bindAgentCommunicationForConversation).toBeInstanceOf(Function);

  Object.assign(res.locals, {
    leafMasterConversation: true,
    leafMasterAgentId: 'agent_master',
    leafCanonicalMasterRecipientId: 'agent_master',
    leafSpecialAgentId: null,
    leafMasterTenantId: 'tenant-1',
  });
  const bind = res.locals.bindAgentCommunicationForConversation;
  await expect(
    bind({ ownerUserId: 'another-user', conversationId, turnId: 'user-message-1' }),
  ).resolves.toBe(false);
  await expect(
    bind({
      ownerUserId: 'user-1',
      conversationId: 'another-conversation',
      turnId: 'user-message-1',
    }),
  ).resolves.toBe(false);
  await expect(
    bind({ ownerUserId: 'user-1', conversationId, turnId: 'x'.repeat(129) }),
  ).resolves.toBe(false);
  await expect(
    bind({ ownerUserId: 'user-1', conversationId, turnId: 'user-message-1' }),
  ).resolves.toBe(true);

  expect(res.locals.agentCommunicationSenderId).toBe('agent_master');
  Object.assign(res.locals, {
    leafMasterConversation: false,
    leafMasterAgentId: null,
    leafSpecialAgentId: 'agent_staff',
  });
  await expect(
    res.locals.agentCommunicationSend({
      senderAgentId: 'agent_master',
      recipientAgentName: 'Staff Agent',
      text: 'Good morning.',
      directOperationId: 'assistant-response-id',
    }),
  ).rejects.toThrow('SOCIAL_AGENT_DM_UNAUTHORIZED');
  expect(s.send).not.toHaveBeenCalled();
  Object.assign(res.locals, {
    leafMasterConversation: true,
    leafMasterAgentId: 'agent_master',
    leafSpecialAgentId: null,
  });

  await res.locals.agentCommunicationSend({
    senderAgentId: 'agent_master',
    recipientAgentName: 'Staff Agent',
    text: 'Good morning.',
    directOperationId: 'assistant-response-id',
  });
  expect(s.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      senderAgentId: 'agent_master',
      recipientAgentId: 'agent_staff',
    }),
  );
  expect(s.reserveFence).toHaveBeenCalledWith(
    expect.objectContaining({
      ownerUserId: 'user-1',
      conversationId,
      turnId: 'user-message-1',
      senderAgentId: 'agent_master',
      recipientAgentId: 'agent_staff',
    }),
    expect.any(String),
    expect.any(String),
  );
  await expect(
    bind({ ownerUserId: 'another-user', conversationId, turnId: 'user-message-1' }),
  ).resolves.toBe(false);
  expect(res.locals.agentCommunicationSend).toBeUndefined();
  expect(res.locals.agentCommunicationSenderId).toBeUndefined();
  expect(s.send).toHaveBeenCalledTimes(1);
});
const agentMessagePeers = [
  ['Master', 'agent_master', 'Master Agent'],
  ['Staff', 'agent_staff', 'Staff Agent'],
  ['Marketing', 'agent_marketing', 'Marketing Agent'],
  ['Operations', 'agent_operations', 'Operations Agent'],
  ['Sales', 'agent_sales', 'Sales Agent'],
] as const;

it.each(
  agentMessagePeers.flatMap(([senderName, senderId]) =>
    agentMessagePeers
      .filter(([, recipientId]) => recipientId !== senderId)
      .map(([, recipientId, recipientName]) => [
        senderName,
        senderId,
        recipientName,
        recipientId,
      ]),
  ),
)(
  'applies the same new-conversation send contract to %s',
  async (_name, senderId, recipientName, recipientId) => {
    const action = jest.fn().mockResolvedValue(true);
    const s = setup(undefined, action);
    await request(s.app)
      .post('/')
      .set('x-test-unbound', '1')
      .send({ ...body, text: 'Please tell Staff good morning.' })
      .expect(204);
    const res = s.initializeModel.mock.calls[0][1];
    const isMaster = senderId === 'agent_master';
    Object.assign(res.locals, {
      leafMasterConversation: isMaster,
      leafMasterAgentId: isMaster ? senderId : null,
      leafCanonicalMasterRecipientId: 'agent_master',
      leafSpecialAgentId: isMaster ? null : senderId,
      leafMasterTenantId: 'tenant-1',
    });

    await expect(
      res.locals.bindAgentCommunicationForConversation({
        ownerUserId: 'user-1',
        conversationId,
        turnId: 'server-assigned-turn',
      }),
    ).resolves.toBe(true);
    await res.locals.agentCommunicationSend({
      senderAgentId: senderId,
      recipientAgentName: recipientName,
      text: 'Good morning.',
      directOperationId: 'assistant-response-id',
    });

    expect(action).toHaveBeenCalledWith(expect.anything(), {
      senderAgentId: senderId,
      conversationId,
    });
    expect(s.authorize).toHaveBeenCalledWith(expect.anything(), recipientId, 'view');
    expect(s.send).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ senderAgentId: senderId, recipientAgentId: recipientId }),
    );
    expect(s.reserveFence).toHaveBeenCalledWith(
      expect.objectContaining({ senderAgentId: senderId, recipientAgentId: recipientId }),
      expect.any(String),
      expect.any(String),
    );
  },
);
it('does not bind a new conversation when sender action authorization denies', async () => {
  const action = jest.fn().mockResolvedValue(false);
  const s = setup(undefined, action);
  await request(s.app)
    .post('/')
    .set('x-test-unbound', '1')
    .send({ ...body, text: 'Please tell Staff Agent good morning.' })
    .expect(204);

  const res = s.initializeModel.mock.calls[0][1];
  Object.assign(res.locals, {
    leafMasterConversation: true,
    leafMasterAgentId: 'agent_master',
    leafCanonicalMasterRecipientId: 'agent_master',
    leafSpecialAgentId: null,
    leafMasterTenantId: 'tenant-1',
  });
  await expect(
    res.locals.bindAgentCommunicationForConversation({
      ownerUserId: 'user-1',
      conversationId,
      turnId: 'user-message-1',
    }),
  ).resolves.toBe(false);

  expect(action).toHaveBeenCalledWith(expect.anything(), {
    senderAgentId: 'agent_master',
    conversationId,
  });
  expect(res.locals.agentCommunicationSenderId).toBeUndefined();
  expect(res.locals.agentCommunicationSend).toBeUndefined();
  expect(res.locals.agentCommunicationContext).toBeUndefined();
  expect(s.send).not.toHaveBeenCalled();
});
it('binds an incoming continuation using its server-assigned user message ID', async () => {
  const s = setup();
  await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .set('x-test-social', '1')
    .send({
      generationProtocolVersion: 2,
      conversationId,
      text: 'Please check the update.',
      overrideUserMessageId: 'server-message',
      isContinued: false,
      isRegenerate: false,
    })
    .expect(204);
  const res = s.initializeModel.mock.calls[0][1];
  await res.locals.agentCommunicationSend({
    senderAgentId: 'agent_staff',
    recipientAgentName: 'Master Agent',
    text: 'The update is ready.',
  });
  expect(s.logSocialCommunicationBinding).toHaveBeenCalledWith(
    expect.objectContaining({ turnIdPresent: true, channelBound: true }),
  );
  expect(s.send).toHaveBeenCalledTimes(1);
});
it('records resolver rejection as failed instead of unknown and exposes only a fixed code', async () => {
  const s = setup();
  const rawSend = jest.fn();
  const begin = jest.fn();
  const delivery = createDirectChatDelivery({
    tenantId: 'tenant-1',
    resolve: async () => null,
    send: rawSend,
    inOwnerScope: (_owner, _tenant, fn) => fn(),
    inIdentityScope: (_tenant, fn) => fn(),
    attempts: { begin, markAccepted: jest.fn(), findRoute: jest.fn() },
    verify: jest.fn(),
    getPeer: jest.fn(),
    getSender: jest.fn(),
    authorizeRecipient: jest.fn(),
    getConversation: jest.fn(),
    getMessages: jest.fn(),
    getJob: jest.fn(),
    schedule: jest.fn(),
  });
  s.send.mockImplementation(delivery.send);
  const response = await request(s.app).post('/').send(body);
  expect(response.status).toBe(403);
  expect(response.body).toEqual({ code: 'SOCIAL_AGENT_DM_UNAUTHORIZED' });
  expect(s.statuses.map((status) => status.socialDelivery?.state)).toEqual(['failed']);
  expect(rawSend).not.toHaveBeenCalled();
  expect(begin).not.toHaveBeenCalled();
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it.each([
  [false, false, 'agent_master', 'Staff Agent', 'agent_staff'],
  [true, false, 'agent_staff', 'Master Agent', 'agent_master'],
  [true, true, 'agent_staff', 'Master Agent', 'agent_master'],
])(
  'binds the same output channel for a natural or incoming Agent turn',
  async (special, incoming, sender, recipientAgentName, recipient) => {
    const s = setup();
    await request(s.app)
      .post('/')
      .set('x-test-special', special ? '1' : '0')
      .set('x-test-social', incoming ? '1' : '0')
      .send({ ...body, text: '請幫我問一下同事的工作進展。' })
      .expect(204);
    const res = s.initializeModel.mock.calls[0][1];
    expect(res.locals.agentCommunicationSenderId).toBe(sender);
    await res.locals.agentCommunicationSend({
      senderAgentId: sender,
      recipientAgentName,
      text: '今天的工作進展如何？',
    });
    expect(s.send).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ senderAgentId: sender, recipientAgentId: recipient }),
    );
  },
);
it('provides the model with the sender role and only authorized colleague names', async () => {
  const s = setup();
  s.getAccessibleAgentIds.mockResolvedValue(['resource-agent_master', 'resource-agent_staff']);

  await request(s.app)
    .post('/')
    .send({ ...body, text: 'Ask Staff Agent to check this.' })
    .expect(204);

  const context = s.initializeModel.mock.calls[0][1].locals.agentCommunicationContext;
  expect(context).toEqual({
    role: 'Master Agent',
    userName: 'Lin',
    colleagues: [{ name: 'Staff Agent', role: 'Special Agent' }],
  });
  expect(JSON.stringify(context)).not.toContain('agent_staff');
  expect(JSON.stringify(context)).not.toContain('agent_operations');
  expect(s.authorize).not.toHaveBeenCalled();
  expect(s.listAgents).toHaveBeenCalledWith(['resource-agent_master', 'resource-agent_staff']);
});
it('identifies a Special Agent and includes an authorized Master colleague', async () => {
  const s = setup();
  s.getAccessibleAgentIds.mockResolvedValue(['resource-agent_master', 'resource-agent_staff']);

  await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .send({ ...body, text: 'Hello.' })
    .expect(204);

  expect(s.initializeModel.mock.calls[0][1].locals.agentCommunicationContext).toEqual({
    role: 'Special Agent',
    canonicalMasterBound: true,
    userName: 'Lin',
    colleagues: [{ name: 'Master Agent', role: 'Master Agent' }],
  });
});
it('exposes the canonical Master route to a Special Agent and sends through its binding', async () => {
  const s = setup();
  s.getAccessibleAgentIds.mockResolvedValue(['resource-agent_staff']);

  await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .send({ ...body, text: 'Find the requested information and report back.' })
    .expect(204);

  const res = s.initializeModel.mock.calls[0][1];
  expect(res.locals.agentCommunicationContext.canonicalMasterBound).toBe(true);
  const sendAgentMessage = res.locals.agentCommunicationSend;
  await sendAgentMessage({
    senderAgentId: 'agent_staff',
    recipientAgentName: 'Master Agent',
    text: 'Search result: no matching synthetic file.',
  });
  expect(s.findAgentsByName).not.toHaveBeenCalledWith('Master Agent');
  expect(s.authorize).toHaveBeenCalledWith(expect.anything(), 'agent_master', 'view');
  expect(s.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      senderAgentId: 'agent_staff',
      recipientAgentId: 'agent_master',
      text: 'Search result: no matching synthetic file.',
    }),
  );
});
it('does not advertise names that are ambiguous across saved Agents', async () => {
  const s = setup();
  s.listAgents.mockResolvedValue([
    {
      id: 'agent_master',
      name: 'Master Agent',
      tenantId: 'tenant-1',
    },
    { id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' },
    { id: 'agent_staff_duplicate', name: 'staff agent', tenantId: 'tenant-1' },
  ]);

  await request(s.app)
    .post('/')
    .send({ ...body, text: 'Hello.' })
    .expect(204);

  expect(s.initializeModel.mock.calls[0][1].locals.agentCommunicationContext.colleagues).toEqual(
    [],
  );
  expect(s.send).not.toHaveBeenCalled();
});
it('continues ordinary chat without colleague names when directory loading fails', async () => {
  const s = setup();
  s.getAccessibleAgentIds.mockRejectedValue(new Error('ACL unavailable'));

  await request(s.app)
    .post('/')
    .send({ ...body, text: 'Hello.' })
    .expect(204);

  expect(s.initializeModel.mock.calls[0][1].locals.agentCommunicationContext).toEqual({
    role: 'Master Agent',
    userName: 'Lin',
    colleagues: [],
  });
  expect(s.logCommunicationContextUnavailable).toHaveBeenCalledTimes(1);
  expect(s.send).not.toHaveBeenCalled();
});

it.each([{ isRegenerate: true }, { isContinued: true }, { editedContent: 'edited' }])(
  'does not install a new send channel for replay mode %j',
  async (mode) => {
    const s = setup();
    await request(s.app)
      .post('/')
      .send({ ...body, ...mode, text: '請幫我問一下同事。' })
      .expect(204);
    expect(s.initializeModel.mock.calls[0][1].locals.agentCommunicationSend).toBeUndefined();
    expect(s.send).not.toHaveBeenCalled();
  },
);
it('sends literal body once, persists status, never initializes a model', async () => {
  const s = setup();
  const response = await request(s.app).post('/').send(body);
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({
    status: 'settled',
    conversationId,
    generationProtocolVersion: 2,
  });
  expect(response.headers['x-librechat-generation-protocol']).toBe('2');
  expect(s.send).toHaveBeenCalledTimes(1);
  expect(s.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      senderAgentId: 'agent_master',
      recipientAgentId: 'agent_staff',
      text: 'Hello',
    }),
  );
  expect(s.saveUserMessage).toHaveBeenCalledTimes(1);
  expect(s.saveStatus).toHaveBeenCalledTimes(2);
  expect(s.statuses.map((status) => (status.socialDelivery as { state: string }).state)).toEqual([
    'accepted',
  ]);
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('reserves a recovery fence for terminal #DM before OpenIM transport', async () => {
  const s = setup();
  const response = await request(s.app).post('/').send(body);

  expect(response.status).toBe(200);
  expect(s.reserveFence).toHaveBeenCalledTimes(1);
  const [key, fingerprint, reservedClientMsgID] = s.reserveFence.mock.calls[0];
  expect(key).toMatchObject({
    tenantId: 'tenant-1',
    ownerUserId: 'user-1',
    conversationId,
    turnId: body.messageId,
    senderAgentId: 'agent_master',
    recipientAgentId: 'agent_staff',
  });
  expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(reservedClientMsgID).toBe(s.send.mock.calls[0][1].clientMsgID);
  expect(s.reserveFence.mock.invocationCallOrder[0]).toBeLessThan(
    s.send.mock.invocationCallOrder[0],
  );
  expect(s.statuses.map((status) => (status.socialDelivery as { state: string }).state)).toEqual([
    'accepted',
  ]);
});
it('fails closed before OpenIM send when terminal #DM recovery fencing is unavailable', async () => {
  const s = setup(null);
  const response = await request(s.app).post('/').send(body);

  expect(response.status).toBe(503);
  expect(response.body).toEqual({ code: 'DM_NOT_SENT' });
  expect(s.reserveFence).not.toHaveBeenCalled();
  expect(s.send).not.toHaveBeenCalled();
  expect(s.statuses.map((status) => (status.socialDelivery as { state: string }).state)).toEqual([
    'failed',
  ]);
});
it('routes inline #DM commands, including lowercase recipient names, before model discovery', async () => {
  const s = setup();
  const text = '你幫我傳#DM給staff agent 請他幫忙計算3+90 然後請他計算後回覆信息給你';
  expect(parseDirectMessage(text)).toEqual({
    kind: 'dm',
    candidates: [
      {
        recipientNames: ['staff agent'],
        text: '請他幫忙計算3+90 然後請他計算後回覆信息給你',
        sendable: true,
      },
    ],
  });

  const response = await request(s.app)
    .post('/')
    .send({ ...body, text });

  expect(response.status).toBe(200);
  expect(s.findAgentsByName).toHaveBeenCalledWith('staff agent');
  expect(s.send).toHaveBeenCalledTimes(1);
  expect(s.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ recipientAgentId: 'agent_staff' }),
  );
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it.each([
  ['請你幫我傳#DM給staff agent 請他回覆', 'agent_staff', '請他回覆'],
  ['帮我发#DM给staff agent请他回复', 'agent_staff', '请他回复'],
  ['#DM@staff agent hello', 'agent_staff', 'hello'],
  ['#DM @Staff Agent: hello', 'agent_staff', 'hello'],
])(
  'routes an explicit single-recipient DM form before model discovery: %s',
  async (text, recipientAgentId, messageText) => {
    const s = setup();
    const response = await request(s.app)
      .post('/')
      .send({ ...body, text });
    expect(response.status).toBe(200);
    expect(s.send).toHaveBeenCalledTimes(1);
    expect(s.send).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recipientAgentId, text: messageText }),
    );
    expect(s.initializeModel).not.toHaveBeenCalled();
  },
);
it.each([
  ['#DM Staff Agent: 請幫忙', '請幫忙'],
  ['#DM Staff Agent: please review', 'please review'],
])('uses the colon as the recipient/body boundary: %s', async (text, messageText) => {
  const s = setup();
  const response = await request(s.app)
    .post('/')
    .send({ ...body, text });
  expect(response.status).toBe(200);
  expect(s.findAgentsByName).toHaveBeenCalledWith('Staff Agent');
  expect(s.findAgentsByName).not.toHaveBeenCalledWith('Staff Agent:');
  expect(s.send).toHaveBeenCalledTimes(1);
  expect(s.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ recipientAgentId: 'agent_staff', text: messageText }),
  );
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('uses the first-line colon as the boundary even if the whole line matches another Agent', async () => {
  const s = setup();
  const response = await request(s.app)
    .post('/')
    .send({ ...body, text: '#DM Staff Agent: Hello\nWorld' });
  expect(response.status).toBe(200);
  expect(s.findAgentsByName).toHaveBeenCalledWith('Staff Agent');
  expect(s.findAgentsByName).not.toHaveBeenCalledWith('Staff Agent: Hello');
  expect(s.send).toHaveBeenCalledTimes(1);
  expect(s.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ recipientAgentId: 'agent_staff', text: 'Hello\nWorld' }),
  );
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('keeps all following lines in the body when only the colon recipient resolves', async () => {
  const s = setup();
  s.findAgentsByName.mockImplementation(async (name) =>
    name === 'Staff Agent'
      ? [{ id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' }]
      : [],
  );
  const response = await request(s.app)
    .post('/')
    .send({ ...body, text: '#DM Staff Agent: Hello\nWorld' });
  expect(response.status).toBe(200);
  expect(s.send).toHaveBeenCalledTimes(1);
  expect(s.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ recipientAgentId: 'agent_staff', text: 'Hello\nWorld' }),
  );
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('does not reinterpret the whole first line as a colon-containing Agent name', async () => {
  const s = setup();
  s.findAgentsByName.mockImplementation(async (name) =>
    name === 'Staff Agent: Hello'
      ? [{ id: 'agent_staff_colon_hello', name: 'Staff Agent: Hello', tenantId: 'tenant-1' }]
      : [],
  );
  expect(parseDirectMessage('#DM Staff Agent: Hello\nWorld')).toEqual({
    kind: 'dm',
    candidates: [{ recipientNames: ['Staff Agent'], text: 'Hello\nWorld', sendable: true }],
  });
  const response = await request(s.app)
    .post('/')
    .send({ ...body, text: '#DM Staff Agent: Hello\nWorld' });
  expect(response.status).toBe(403);
  expect(response.body).toEqual({ code: 'SOCIAL_AGENT_DM_UNAUTHORIZED' });
  expect(s.findAgentsByName).toHaveBeenCalledWith('Staff Agent');
  expect(s.findAgentsByName).not.toHaveBeenCalledWith('Staff Agent: Hello');
  expect(s.send).not.toHaveBeenCalled();
  expect(s.saveUserMessage).not.toHaveBeenCalled();
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it.each([
  ['#DM Staff Agent 請在14:30回覆', 'Staff Agent 請在14'],
  ['#DM Staff Agent 請查 https://example.com', 'Staff Agent 請查 https'],
  ['#DM Staff Agent 請注意：明天', 'Staff Agent 請注意'],
])(
  'rejects a body punctuation collision with a saved Agent name: %s',
  async (text, collisionName) => {
    const s = setup();
    const response = await request(s.app)
      .post('/')
      .send({ ...body, text });
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ code: 'AMBIGUOUS_DM_RECIPIENT' });
    expect(s.findAgentsByName).toHaveBeenCalledWith(collisionName);
    expect(s.send).not.toHaveBeenCalled();
    expect(s.saveUserMessage).not.toHaveBeenCalled();
    expect(s.saveStatus).not.toHaveBeenCalled();
    expect(s.claim).not.toHaveBeenCalled();
    expect(s.initializeModel).not.toHaveBeenCalled();
  },
);
it.each([
  ['請在14:30回覆', '#DM Staff Agent 請在14:30回覆'],
  ['請查 https://example.com', '#DM Staff Agent 請查 https://example.com'],
  ['請注意：明天', '#DM Staff Agent 請注意：明天'],
])(
  'preserves the complete inline body when punctuation is not a recipient match: %s',
  async (messageText, text) => {
    const s = setup();
    s.findAgentsByName.mockImplementation(async (name) =>
      name === 'Staff Agent'
        ? [{ id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' }]
        : [],
    );
    const response = await request(s.app)
      .post('/')
      .send({ ...body, text });
    expect(response.status).toBe(200);
    expect(s.send).toHaveBeenCalledTimes(1);
    expect(s.send).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recipientAgentId: 'agent_staff', text: messageText }),
    );
    expect(s.initializeModel).not.toHaveBeenCalled();
  },
);
it.each([
  ['#DM To Agent: hello', 'Agent', 'agent_agent', 'To Agent'],
  ['#DM給Agent: hello', 'Agent', 'agent_agent', '給Agent'],
  ['#DM给 Agent: hello', 'Agent', 'agent_agent', '给 Agent'],
])(
  'treats a plain recipient prefix as syntax, independent of saved names: %s',
  async (text, recipientName, recipientId, literalName) => {
    const s = setup();
    const response = await request(s.app)
      .post('/')
      .send({ ...body, text });
    expect(response.status).toBe(200);
    expect(s.findAgentsByName).toHaveBeenCalledWith(recipientName);
    expect(s.findAgentsByName).not.toHaveBeenCalledWith(literalName);
    expect(s.send).toHaveBeenCalledTimes(1);
    expect(s.send).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recipientAgentId: recipientId, text: 'hello' }),
    );
    expect(s.initializeModel).not.toHaveBeenCalled();
  },
);
it.each([
  ['#DM@To Agent: hello', 'To Agent', 'agent_to_agent', 'Agent'],
  ['#DM@給Agent: hello', '給Agent', 'agent_given_agent', 'Agent'],
  ['#DM@给 Agent: hello', '给 Agent', 'agent_give_space_agent', 'Agent'],
])(
  'treats @ as an exact saved Agent name: %s',
  async (text, literalName, recipientId, prefixName) => {
    const s = setup();
    const response = await request(s.app)
      .post('/')
      .send({ ...body, text });
    expect(response.status).toBe(200);
    expect(s.findAgentsByName).toHaveBeenCalledWith(literalName);
    expect(s.findAgentsByName).not.toHaveBeenCalledWith(prefixName);
    expect(s.send).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ recipientAgentId: recipientId, text: 'hello' }),
    );
    expect(s.initializeModel).not.toHaveBeenCalled();
  },
);
it.each([
  ['#DM To Agent: hello', 'To Agent', 'Agent'],
  ['#DM給Agent: hello', '給Agent', 'Agent'],
  ['#DM给 Agent: hello', '给 Agent', 'Agent'],
])(
  'does not send when only the literal-prefixed name exists: %s',
  async (text, literalName, recipientName) => {
    const s = setup();
    s.findAgentsByName.mockImplementation(async (name) =>
      name === literalName
        ? [{ id: 'wrong_literal_match', name: literalName, tenantId: 'tenant-1' }]
        : [],
    );
    expect(parseDirectMessage(text)).toEqual({
      kind: 'dm',
      candidates: [{ recipientNames: [recipientName], text: 'hello', sendable: true }],
    });
    const response = await request(s.app)
      .post('/')
      .send({ ...body, text });
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ code: 'SOCIAL_AGENT_DM_UNAUTHORIZED' });
    expect(s.findAgentsByName).toHaveBeenCalledWith(recipientName);
    expect(s.findAgentsByName).not.toHaveBeenCalledWith(literalName);
    expect(s.send).not.toHaveBeenCalled();
    expect(s.saveUserMessage).not.toHaveBeenCalled();
    expect(s.initializeModel).not.toHaveBeenCalled();
  },
);
it.each([
  ['#DM Tony\nHello', 'Tony', 'Hello'],
  ['#DM Tony: hello', 'Tony', 'hello'],
  ['#DM Tommy: hello', 'Tommy', 'hello'],
  ['#DM Toby: hello', 'Toby', 'hello'],
  ['#DM to Tony\nHello', 'Tony', 'Hello'],
])('preserves recipient names that begin with "To": %s', (text, recipientAgentName, message) => {
  const parsed = parseDirectMessage(text);
  expect(parsed.kind).toBe('dm');
  if (parsed.kind !== 'dm') return;
  expect(parsed.candidates).toContainEqual({
    recipientNames: [recipientAgentName],
    text: message,
    sendable: true,
  });
});
it('uses an explicit separator for an Agent name containing Agent and Assistant', async () => {
  const s = setup();
  const response = await request(s.app)
    .post('/')
    .send({ ...body, text: '#DM給Staff Agent Assistant: hello' });
  expect(response.status).toBe(200);
  expect(s.findAgentsByName).toHaveBeenCalledWith('Staff Agent Assistant');
  expect(s.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ recipientAgentId: 'agent_staff_assistant', text: 'hello' }),
  );
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('uses an explicit @ separator for an Agent name containing Agent and Assistant', async () => {
  const s = setup();
  const response = await request(s.app)
    .post('/')
    .send({ ...body, text: '#DM@Staff Agent Assistant: hello' });
  expect(response.status).toBe(200);
  expect(s.findAgentsByName).toHaveBeenCalledWith('Staff Agent Assistant');
  expect(s.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ recipientAgentId: 'agent_staff_assistant', text: 'hello' }),
  );
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it.each([
  '請幫我告訴 Staff Agent：今天先把辦公室的工作依照緊急程度整理好，謝謝。請他在自己的工作聊天中確認收到即可。',
  '請你幫我聯絡 Staff Agent 跟 Operating Agent。要特別注意這兩天來的抱怨。',
  '請幫我問 Staff Agent 最近 WhatsApp 的抱怨，並請他回覆我。',
])(
  'passes natural-language requests to the model without attempting a direct send: %s',
  async (text) => {
    const s = setup();
    expect(parseDirectMessage(text)).toEqual({ kind: 'chat' });
    const response = await request(s.app)
      .post('/')
      .send({ ...body, text });
    expect(response.status).toBe(204);
    expect(s.initializeModel).toHaveBeenCalledTimes(1);
    expect(s.findAgentsByName).not.toHaveBeenCalled();
    expect(s.send).not.toHaveBeenCalled();
  },
);
it('does not send to any Agent if one recipient is unresolved', async () => {
  const s = setup();
  s.findAgentsByName.mockImplementation(async (name) =>
    name === 'Staff Agent'
      ? [{ id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' }]
      : [],
  );
  const text = '#DM Staff Agent 和 Operating Agent: 請特別注意這兩天來的抱怨。';

  expect(
    (
      await request(s.app)
        .post('/')
        .send({ ...body, text })
    ).status,
  ).toBe(403);
  expect(s.send).not.toHaveBeenCalled();
  expect(s.saveUserMessage).not.toHaveBeenCalled();
  expect(s.saveStatus).not.toHaveBeenCalled();
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('keeps a mixed two-recipient send truthful when the second OpenIM call fails', async () => {
  const s = setup();
  s.send
    .mockResolvedValueOnce({ serverMsgID: 'server-staff', clientMsgID: 'client-staff' })
    .mockRejectedValueOnce(new Error('private upstream detail'));
  const text = '#DM Staff Agent 和 Operating Agent: 請特別注意這兩天來的抱怨。';

  const response = await request(s.app)
    .post('/')
    .send({ ...body, text });

  expect(response.status).toBe(503);
  expect(JSON.stringify(response.body)).not.toContain('private upstream detail');
  expect(s.send).toHaveBeenCalledTimes(2);
  expect(s.statuses.map((status) => (status.socialDelivery as { state: string }).state)).toEqual([
    'accepted',
    'unknown',
  ]);
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('passes normal chat to the existing model path', async () => {
  const s = setup();
  expect(
    (
      await request(s.app)
        .post('/')
        .send({ ...body, text: 'hello' })
    ).status,
  ).toBe(204);
  expect(s.initializeModel).toHaveBeenCalledTimes(1);
  expect(s.send).not.toHaveBeenCalled();
});
it('sends to the server-bound Master ID when a Special Agent uses the Master alias', async () => {
  const s = setup();
  s.findAgentsByName.mockResolvedValue([]);
  const response = await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .send({ ...body, text: '#DM @Master Agent: RC-DM-B2A-R1' });
  expect(response.status).toBe(200);
  expect(s.send).toHaveBeenCalledTimes(1);
  expect(s.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({
      senderAgentId: 'agent_staff',
      recipientAgentId: 'agent_master',
      text: 'RC-DM-B2A-R1',
    }),
  );
  expect(s.findAgentsByName).not.toHaveBeenCalled();
  expect(s.authorize).toHaveBeenCalledWith(expect.anything(), 'agent_master', 'view');
  expect(s.statuses[0].socialDelivery).toMatchObject({
    senderAgentId: 'agent_staff',
    recipientAgentId: 'agent_master',
  });
  expect(s.initializeModel).not.toHaveBeenCalled();
});

it('fails closed when the Master alias has no server-bound ID, even if a name match exists', async () => {
  const report = jest.fn();
  const s = setup(undefined, jest.fn().mockResolvedValue(true), report);
  s.findAgentsByName.mockResolvedValue([
    { id: 'agent_master', name: 'Master Agent', tenantId: 'tenant-1' },
  ]);

  const response = await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .set('x-test-no-canonical', '1')
    .send({ ...body, text: '#DM @Master Agent: RC-DM-B2A-NOBIND' })
    .expect(403);

  expect(response.body).toEqual({ code: 'SOCIAL_AGENT_DM_UNAUTHORIZED' });
  expect(report).toHaveBeenCalledWith('master_binding_missing', 'initial');
  expect(s.findAgentsByName).not.toHaveBeenCalled();
  expect(s.authorize).not.toHaveBeenCalled();
  expect(s.saveUserMessage).not.toHaveBeenCalled();
  expect(s.saveStatus).not.toHaveBeenCalled();
  expect(s.send).not.toHaveBeenCalled();
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('treats an incoming Agent message starting with #DM as content, without sending it', async () => {
  const s = setup();
  expect((await request(s.app).post('/').set('x-test-social', '1').send(body)).status).toBe(204);
  expect(s.initializeModel).toHaveBeenCalledTimes(1);
  expect(s.send).not.toHaveBeenCalled();
});
it.each([
  '#DM',
  '#DM Staff Agent',
  '#DM Staff Agent\n',
  '#DM給staff agent',
  '#DM Staff Agent and Operating Agent hello',
  '#DM給staff agent和operating agent請他回覆',
  '#DM@',
  '#DM@staff agent',
  '#DM給Staff Agent Assistant hello',
  '#DM@Staff Agent Assistant hello',
  '#DM@staff agent and operating agent hello',
  '帮我发#DM给staff agent',
  '#DM Staff Agent\n' + 'x'.repeat(4097),
])('rejects malformed command without model or send: %s', async (text) => {
  const s = setup();
  expect(
    (
      await request(s.app)
        .post('/')
        .send({ ...body, text })
    ).status,
  ).toBe(400);
  expect(s.initializeModel).not.toHaveBeenCalled();
  expect(s.send).not.toHaveBeenCalled();
});
it('rejects denied permissions before persistence/send', async () => {
  const s = setup();
  s.authorize.mockResolvedValue(false);
  expect((await request(s.app).post('/').send(body)).status).toBe(403);
  expect(s.send).not.toHaveBeenCalled();
  expect(s.saveUserMessage).not.toHaveBeenCalled();
  expect(s.saveStatus).not.toHaveBeenCalled();
});
it('never resends an accepted request', async () => {
  const s = setup();
  s.getMessages.mockResolvedValueOnce([{ text: body.text }]).mockResolvedValueOnce([
    {
      text: 'OpenIM accepted this message. Recipient receipt is not yet confirmed.',
      sender: 'OpenIM',
      isCreatedByUser: false,
      parentMessageId: body.messageId,
      clientId: createHash('sha256')
        .update(JSON.stringify(['agent_master', 'agent_staff', body.text]))
        .digest('hex'),
      socialDelivery: {
        kind: 'openim',
        state: 'accepted',
        parentMessageId: body.messageId,
        senderAgentId: 'agent_master',
        recipientAgentId: 'agent_staff',
      },
    },
  ]);
  expect((await request(s.app).post('/').send(body)).status).toBe(200);
  expect(s.send).not.toHaveBeenCalled();
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('does not resend a pending/ambiguous attempt', async () => {
  const s = setup();
  s.getMessages.mockResolvedValueOnce([{ text: body.text }]).mockResolvedValueOnce([
    {
      text: 'OpenIM send status is unconfirmed.',
      sender: 'OpenIM',
      isCreatedByUser: false,
      parentMessageId: body.messageId,
      clientId: createHash('sha256')
        .update(JSON.stringify(['agent_master', 'agent_staff', body.text]))
        .digest('hex'),
      socialDelivery: {
        kind: 'openim',
        state: 'unknown',
        parentMessageId: body.messageId,
        senderAgentId: 'agent_master',
        recipientAgentId: 'agent_staff',
      },
    },
  ]);
  expect((await request(s.app).post('/').send(body)).status).toBe(409);
  expect(s.send).not.toHaveBeenCalled();
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('does not send if persistence fails', async () => {
  const s = setup();
  s.saveUserMessage.mockResolvedValue(undefined);
  expect((await request(s.app).post('/').send(body)).status).toBe(503);
  expect(s.send).not.toHaveBeenCalled();
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('reports network ambiguity without falling into generation', async () => {
  const s = setup();
  s.send.mockRejectedValue(new Error('secret upstream details'));
  const result = await request(s.app).post('/').send(body);
  expect(result.status).toBe(503);
  expect(JSON.stringify(result.body)).not.toContain('secret');
  expect(s.statuses.map((status) => (status.socialDelivery as { state: string }).state)).toEqual([
    'unknown',
  ]);
  expect(s.initializeModel).not.toHaveBeenCalled();
});

it('does not persist or send when the recipient belongs to another tenant', async () => {
  const s = setup();
  s.getAgentTenantId.mockResolvedValue('other-tenant');
  expect((await request(s.app).post('/').send(body)).status).toBe(403);
  expect(s.send).not.toHaveBeenCalled();
  expect(s.saveUserMessage).not.toHaveBeenCalled();
  expect(s.saveStatus).not.toHaveBeenCalled();
});
it('does not treat quoted/embedded #DM as a command', () => {
  expect(parseDirectMessage('please explain #DM')).toEqual({ kind: 'chat' });
  expect(parseDirectMessage('說明#DM是什麼')).toEqual({ kind: 'chat' });
});
it.each(['#DM 研和發: hello', '#DM Research and Development: hello'])(
  'rejects a full-name versus split-name recipient ambiguity: %s',
  async (text) => {
    const s = setup();
    const response = await request(s.app)
      .post('/')
      .send({ ...body, text });
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ code: 'AMBIGUOUS_DM_RECIPIENT' });
    expect(s.send).not.toHaveBeenCalled();
    expect(s.saveUserMessage).not.toHaveBeenCalled();
    expect(s.saveStatus).not.toHaveBeenCalled();
    expect(s.claim).not.toHaveBeenCalled();
    expect(s.initializeModel).not.toHaveBeenCalled();
  },
);
it('resolves a connector-containing Agent name when no split recipients exist', async () => {
  const s = setup();
  s.findAgentsByName.mockImplementation(async (name) =>
    name === 'Research and Development'
      ? [
          {
            id: 'agent_research_development',
            name: 'Research and Development',
            tenantId: 'tenant-1',
          },
        ]
      : [],
  );
  const response = await request(s.app)
    .post('/')
    .send({ ...body, text: '#DM Research and Development: hello' });
  expect(response.status).toBe(200);
  expect(s.send).toHaveBeenCalledTimes(1);
  expect(s.send).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ recipientAgentId: 'agent_research_development', text: 'hello' }),
  );
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it.each([
  '請你幫我用#DM給 Staff Agent: hello',
  '請用 #DM 給 Staff Agent: hello',
  '麻煩幫我傳#DM給 Staff Agent: hello',
  '請透過 #DM 給 Staff Agent: hello',
  '請通過 #DM 發送給 Staff Agent: hello',
  'Please send via #DM to Staff Agent: hello',
])('blocks an explicit but noncanonical #DM request before model discovery: %s', async (text) => {
  const s = setup();
  const response = await request(s.app)
    .post('/')
    .send({ ...body, text });
  expect(response.status).toBe(400);
  expect(response.body).toEqual({ code: 'INVALID_DM_COMMAND' });
  expect(s.send).not.toHaveBeenCalled();
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('keeps ordinary discussion of #DM on the existing chat path', async () => {
  const s = setup();
  const response = await request(s.app)
    .post('/')
    .send({ ...body, text: '說明#DM是什麼' });
  expect(response.status).toBe(204);
  expect(s.initializeModel).toHaveBeenCalledTimes(1);
  expect(s.send).not.toHaveBeenCalled();
});
it('accepts multiple exact recipients in the #DM header', () => {
  expect(parseDirectMessage('#DM Staff Agent 跟 Operating Agent\nHello')).toEqual({
    kind: 'dm',
    candidates: [
      {
        recipientNames: ['Staff Agent 跟 Operating Agent'],
        text: 'Hello',
        sendable: true,
      },
      { recipientNames: ['Staff Agent', 'Operating Agent'], text: 'Hello', sendable: true },
    ],
  });
});
it('accepts multiple recipients in the inline #DM form', () => {
  expect(
    parseDirectMessage('#DM給Staff Agent 和 Operating Agent 請特別注意這兩天的抱怨。'),
  ).toEqual({
    kind: 'dm',
    candidates: [
      {
        recipientNames: ['Staff Agent 和 Operating Agent'],
        text: '請特別注意這兩天的抱怨。',
        sendable: true,
      },
      {
        recipientNames: ['Staff Agent', 'Operating Agent'],
        text: '請特別注意這兩天的抱怨。',
        sendable: true,
      },
    ],
  });
});

it('rejects a conflicting user message instead of overwriting it', async () => {
  const s = setup();
  s.getMessages.mockResolvedValueOnce([{ text: 'original' }]);
  expect((await request(s.app).post('/').send(body)).status).toBe(409);
  expect(s.send).not.toHaveBeenCalled();
  expect(s.saveUserMessage).not.toHaveBeenCalled();
  expect(s.saveStatus).not.toHaveBeenCalled();
});
it('rejects old clients before sending', async () => {
  const s = setup();
  expect(
    (
      await request(s.app)
        .post('/')
        .send({ ...body, generationProtocolVersion: 1 })
    ).status,
  ).toBe(400);
  expect(s.send).not.toHaveBeenCalled();
  expect(s.initializeModel).not.toHaveBeenCalled();
});

it('binds a resumed send only to the claimed original turn and does not replay its payload', async () => {
  const reservations = new Set<string>();
  const reserve = jest.fn(async (key: Parameters<MessageFenceStore['reserve']>[0]) => {
    const fingerprint = JSON.stringify(key);
    if (reservations.has(fingerprint)) return { status: 'unconfirmed' as const };
    reservations.add(fingerprint);
    return { status: 'reserved' as const, reservationId: 'resume-reservation' };
  });
  const release = jest.fn().mockResolvedValue(true);
  const s = setup(() => ({ reserve, release }));
  const posted = {
    ...body,
    text: 'Find the synthetic records and tell Master.',
    messageId: 'untrusted-resume-id',
  };
  const bind = async () => {
    await request(s.app).post('/resume').set('x-test-special', '1').send(posted).expect(204);
    const calls = s.initializeModel.mock.calls;
    const locals = calls[calls.length - 1][1].locals;
    expect(locals.agentCommunicationSend).toBeUndefined();
    await locals.bindResumedAgentCommunication({
      ownerUserId: 'user-1',
      conversationId,
      agentId: 'agent_staff',
      turnId: 'original-paused-turn',
    });
    return locals.agentCommunicationSend;
  };
  const input = {
    senderAgentId: 'agent_staff',
    recipientAgentName: 'Master Agent',
    text: 'Synthetic lookup found three records.',
    toolCallId: 'original-call-id',
  };
  await (
    await bind()
  )(input);
  expect(reserve).toHaveBeenCalledWith(
    expect.objectContaining({ turnId: 'original-paused-turn' }),
    expect.any(String),
    expect.any(String),
  );
  await expect((await bind())({ ...input, toolCallId: 'replayed-call-id' })).rejects.toThrow(
    'SOCIAL_AGENT_DM_OUTCOME_UNCONFIRMED',
  );
  expect(s.send).toHaveBeenCalledTimes(1);
  expect(release).not.toHaveBeenCalled();
});

it('retains unknown sends across a resume and rechecks current permissions', async () => {
  const reservations = new Set<string>();
  const reserve = jest.fn(async (key: Parameters<MessageFenceStore['reserve']>[0]) => {
    const fingerprint = JSON.stringify(key);
    if (reservations.has(fingerprint)) return { status: 'unconfirmed' as const };
    reservations.add(fingerprint);
    return { status: 'reserved' as const, reservationId: 'resume-reservation' };
  });
  const s = setup(() => ({ reserve, release: jest.fn() }));
  const open = async () => {
    await request(s.app)
      .post('/resume')
      .set('x-test-special', '1')
      .send({ ...body, text: 'Synthetic work' })
      .expect(204);
    const calls = s.initializeModel.mock.calls;
    const locals = calls[calls.length - 1][1].locals;
    await locals.bindResumedAgentCommunication({
      ownerUserId: 'user-1',
      conversationId,
      agentId: 'agent_staff',
      turnId: 'original-turn',
    });
    return locals.agentCommunicationSend;
  };
  const port = await open();
  const input = {
    senderAgentId: 'agent_staff',
    recipientAgentName: 'Master Agent',
    text: 'Synthetic result.',
    toolCallId: 'send-call',
  };
  s.send.mockRejectedValueOnce(new Error('REMOTE_RESULT_LOST'));
  await expect(port(input)).rejects.toThrow('REMOTE_RESULT_LOST');
  await expect((await open())(input)).rejects.toThrow('SOCIAL_AGENT_DM_OUTCOME_UNCONFIRMED');
  expect(s.send).toHaveBeenCalledTimes(1);
  s.authorize.mockResolvedValue(false);
  await expect((await open())({ ...input, text: 'Another result.' })).rejects.toThrow(
    'SOCIAL_AGENT_DM_UNAUTHORIZED',
  );
  expect(s.send).toHaveBeenCalledTimes(1);
});

it('rejects mismatched trusted resume identity and keeps regenerated turns without a send channel', async () => {
  const s = setup();
  await request(s.app)
    .post('/resume')
    .set('x-test-special', '1')
    .send({ ...body, text: 'Synthetic work' })
    .expect(204);
  const locals = s.initializeModel.mock.calls[0][1].locals;
  await expect(
    locals.bindResumedAgentCommunication({
      ownerUserId: 'another-user',
      conversationId,
      agentId: 'agent_staff',
      turnId: 'original-turn',
    }),
  ).rejects.toThrow('SOCIAL_AGENT_DM_RESUME_BINDING_INVALID');
  expect(locals.agentCommunicationSend).toBeUndefined();
  await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .send({ ...body, text: 'Synthetic work', isRegenerate: true })
    .expect(204);
  const regenerated = s.initializeModel.mock.calls[1][1].locals;
  expect(regenerated.agentCommunicationSend).toBeUndefined();
  expect(regenerated.bindResumedAgentCommunication).toBeUndefined();
});

it('binds a resumed Agent send to the server-claimed conversation when the request omits it', async () => {
  const s = setup();
  await request(s.app)
    .post('/resume')
    .set('x-test-special', '1')
    .send({ text: 'Synthetic work' })
    .expect(204);

  const locals = s.initializeModel.mock.calls[0][1].locals;
  await locals.bindResumedAgentCommunication({
    ownerUserId: 'user-1',
    conversationId,
    agentId: 'agent_staff',
    turnId: 'server-claimed-user-message',
  });

  expect(locals.agentCommunicationSend).toBeInstanceOf(Function);
  expect(s.initializeModel.mock.calls[0][1].locals.agentCommunicationSenderId).toBe('agent_staff');
});

it('resolves the reserved Master alias and saved LEAF Assistant name to the same recipient from a Staff chat', async () => {
  const s = setup();
  s.findAgentsByName.mockResolvedValue([
    { id: 'agent_master', name: 'LEAF Assistant', tenantId: 'tenant-1' },
  ]);
  await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .send({ ...body, text: 'Synthetic work' })
    .expect(204);
  const locals = s.initializeModel.mock.calls[0][1].locals;
  expect(locals.leafMasterConversation).toBe(false);
  expect(locals.leafMasterAgentId).toBeNull();
  expect(locals.agentCommunicationContext).toMatchObject({
    role: 'Special Agent',
    canonicalMasterBound: true,
  });
  for (const recipientAgentName of ['Master Agent', 'LEAF Assistant']) {
    await locals.agentCommunicationSend({
      senderAgentId: 'agent_staff',
      recipientAgentName,
      text: 'Synthetic completed work.',
    });
  }
  expect(s.send).toHaveBeenCalledTimes(2);
  for (const call of s.send.mock.calls) expect(call[1].recipientAgentId).toBe('agent_master');
  expect(s.findAgentsByName).toHaveBeenCalledTimes(1);
});

it('does not resolve an unbound Master alias through a similarly named saved Agent', async () => {
  const s = setup();
  await request(s.app)
    .post('/')
    .set('x-test-special', '1')
    .set('x-test-no-canonical', '1')
    .send({ ...body, text: 'Synthetic work' })
    .expect(204);
  const locals = s.initializeModel.mock.calls[0][1].locals;
  await expect(
    locals.agentCommunicationSend({
      senderAgentId: 'agent_staff',
      recipientAgentName: 'Master Agent',
      text: 'Synthetic result.',
    }),
  ).rejects.toThrow('SOCIAL_AGENT_DM_UNAUTHORIZED');
  expect(s.findAgentsByName).not.toHaveBeenCalled();
  expect(s.send).not.toHaveBeenCalled();
});
