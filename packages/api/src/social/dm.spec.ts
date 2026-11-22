import express from 'express';
import request from 'supertest';
import { createHash } from 'node:crypto';
import { createDirectMessageHandler, parseDirectMessage } from './dm';

const conversationId = 'cf121d42-0cf4-44c5-a1b7-96a752325cc2';
function setup() {
  const send = jest.fn().mockResolvedValue({ serverMsgID: 'server-1', clientMsgID: 'client-1' });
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
    { id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' },
    { id: 'agent_operating', name: 'Operating Agent', tenantId: 'tenant-1' },
  ];
  const findAgentsByName = jest
    .fn()
    .mockImplementation(async (name) => agents.filter((agent) => agent.name === name));
  const claim = jest.fn().mockResolvedValue({ claimed: true });
  const initializeModel = jest.fn((_req, res) => res.sendStatus(204));
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    Object.assign(req, { user: { id: 'user-1', provider: 'leaf' } });
    if (req.headers['x-test-social'] === '1') Object.assign(req, { _isSocialAgentTrigger: true });
    Object.assign(res.locals, {
      leafMasterConversation: true,
      leafMasterAgentId: 'agent_master',
      leafMasterTenantId: 'tenant-1',
    });
    next();
  });
  app.use(
    createDirectMessageHandler({
      enabled: true,
      tenantId: 'tenant-1',
      findAgentsByName,
      getAgentTenantId,
      authorize,
      send,
      claim,
      getMessages,
      saveStatus,
      saveUserMessage,
    }),
  );
  app.post('/', initializeModel);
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
    claim,
    initializeModel,
  };
}
const body = {
  generationProtocolVersion: 2,
  text: '#DM Staff Agent\nHello',
  messageId: 'user-message-1',
  conversationId,
};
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
it('sends the exact natural-language body once to both named Agents without model or Hub tools', async () => {
  const s = setup();
  const text = '請你幫我聯絡 Staff Agent 跟 Operating Agent。要特別注意這兩天來的抱怨。';
  const parsed = parseDirectMessage(text);
  expect(parsed).toEqual({
    kind: 'dm',
    recipientAgentNames: ['Staff Agent', 'Operating Agent'],
    text: '要特別注意這兩天來的抱怨。',
  });

  const response = await request(s.app)
    .post('/')
    .send({ ...body, text });
  expect(response.status).toBe(200);
  expect(s.send).toHaveBeenCalledTimes(2);
  expect(s.send.mock.calls.map(([, message]) => message)).toEqual([
    expect.objectContaining({
      senderAgentId: 'agent_master',
      recipientAgentId: 'agent_staff',
      text: '要特別注意這兩天來的抱怨。',
    }),
    expect.objectContaining({
      senderAgentId: 'agent_master',
      recipientAgentId: 'agent_operating',
      text: '要特別注意這兩天來的抱怨。',
    }),
  ]);
  expect(s.findAgentsByName.mock.calls).toEqual([['Staff Agent'], ['Operating Agent']]);
  expect(s.saveUserMessage).toHaveBeenCalledTimes(1);
  expect(s.statuses).toHaveLength(2);
  expect(s.statuses.map((status) => (status.socialDelivery as { state: string }).state)).toEqual([
    'accepted',
    'accepted',
  ]);
  expect(s.claim).toHaveBeenCalledTimes(1);
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('extracts the message body from the explicit DirectMessage instruction form', () => {
  expect(
    parseDirectMessage(
      '請以 OpenIM DirectMessage 分別單向通知 Staff Agent 和 Operating Agent，每位只傳一次以下內容：「請特別注意這兩天來的抱怨。」',
    ),
  ).toEqual({
    kind: 'dm',
    recipientAgentNames: ['Staff Agent', 'Operating Agent'],
    text: '請特別注意這兩天來的抱怨。',
  });
});
it('does not send to any Agent if one recipient is unresolved', async () => {
  const s = setup();
  s.findAgentsByName.mockImplementation(async (name) =>
    name === 'Staff Agent'
      ? [{ id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' }]
      : [],
  );
  const text =
    '請以 OpenIM DirectMessage 分別單向通知 Staff Agent 和 Operating Agent，每位只傳一次以下內容：「請特別注意這兩天來的抱怨。」';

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
  const text =
    '請以 OpenIM DirectMessage 分別單向通知 Staff Agent 和 Operating Agent，每位只傳一次以下內容：「請特別注意這兩天來的抱怨。」';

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
it('treats an incoming Agent message starting with #DM as content, without sending it', async () => {
  const s = setup();
  expect((await request(s.app).post('/').set('x-test-social', '1').send(body)).status).toBe(204);
  expect(s.initializeModel).toHaveBeenCalledTimes(1);
  expect(s.send).not.toHaveBeenCalled();
});
it.each(['#DM', '#DM Staff Agent', '#DM Staff Agent\n', '#DM Staff Agent\n' + 'x'.repeat(4097)])(
  'rejects malformed command without model or send: %s',
  async (text) => {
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
  },
);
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
});
it('accepts multiple exact recipients in the #DM header', () => {
  expect(parseDirectMessage('#DM Staff Agent 跟 Operating Agent\nHello')).toEqual({
    kind: 'dm',
    recipientAgentNames: ['Staff Agent', 'Operating Agent'],
    text: 'Hello',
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
