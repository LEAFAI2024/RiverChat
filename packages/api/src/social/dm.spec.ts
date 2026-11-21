import express from 'express';
import request from 'supertest';
import { createHash } from 'node:crypto';
import { createDirectMessageHandler, parseDirectMessage } from './dm';

const conversationId = 'cf121d42-0cf4-44c5-a1b7-96a752325cc2';
function setup() {
  const send = jest.fn().mockResolvedValue({ serverMsgID: 'server-1', clientMsgID: 'client-1' });
  const getMessages = jest.fn().mockResolvedValue([]);
  const saveMessage = jest.fn().mockImplementation(async (_ctx, message) => message);
  const authorize = jest.fn().mockResolvedValue(true);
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
      findAgentsByName: async () => [
        { id: 'agent_staff', name: 'Staff Agent', tenantId: 'tenant-1' },
      ],
      getAgentTenantId: async () => 'tenant-1',
      authorize,
      send,
      claim,
      getMessages,
      saveMessage,
      reserveStatus: (context, message) => saveMessage(context, message),
      saveUserMessage: (req, message) => saveMessage({ userId: req.user?.id }, message),
    }),
  );
  app.post('/', initializeModel);
  return { app, send, getMessages, saveMessage, authorize, claim, initializeModel };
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
  expect(s.saveMessage).toHaveBeenCalledTimes(3);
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
  expect(s.saveMessage).not.toHaveBeenCalled();
});
it('never resends an accepted request', async () => {
  const s = setup();
  s.getMessages.mockResolvedValueOnce([{ text: body.text }]).mockResolvedValueOnce([
    {
      text: 'OpenIM accepted this message. Recipient receipt is not yet confirmed.',
      sender: 'OpenIM',
      isCreatedByUser: false,
      clientId: createHash('sha256')
        .update(JSON.stringify(['agent_master', 'agent_staff', body.text]))
        .digest('hex'),
    },
  ]);
  expect((await request(s.app).post('/').send(body)).status).toBe(200);
  expect(s.send).not.toHaveBeenCalled();
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('does not resend a pending/ambiguous attempt', async () => {
  const s = setup();
  s.getMessages
    .mockResolvedValueOnce([{ text: body.text }])
    .mockResolvedValueOnce([{ text: 'pending' }]);
  expect((await request(s.app).post('/').send(body)).status).toBe(409);
  expect(s.send).not.toHaveBeenCalled();
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('does not send if persistence fails', async () => {
  const s = setup();
  s.saveMessage.mockResolvedValue(undefined);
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
  expect(s.initializeModel).not.toHaveBeenCalled();
});
it('does not treat quoted/embedded #DM as a command', () => {
  expect(parseDirectMessage('please explain #DM')).toEqual({ kind: 'chat' });
});

it('rejects a conflicting user message instead of overwriting it', async () => {
  const s = setup();
  s.getMessages.mockResolvedValueOnce([{ text: 'original' }]);
  expect((await request(s.app).post('/').send(body)).status).toBe(409);
  expect(s.send).not.toHaveBeenCalled();
  expect(s.saveMessage).not.toHaveBeenCalled();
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
