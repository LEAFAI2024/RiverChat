import express from 'express';
import request from 'supertest';
import { createAgentMessageHistoryMiddleware } from './messageHistoryRequest';
import { prepareAgentMessageHistoryForRequest } from './messageHistory';

function setup() {
  const prepare = jest.fn().mockResolvedValue({ status: 'prepared' });
  const settle = jest.fn().mockResolvedValue({ status: 'settled' });
  const save = jest.fn().mockResolvedValue({
    _id: 'object-id',
    messageId: 'response',
    conversationId: 'conversation',
    parentMessageId: 'user-turn',
    user: 'owner',
    isCreatedByUser: false,
  });
  const append = jest.fn().mockResolvedValue({ messages: ['object-id'] });
  const job = {
    createdAt: 123,
    status: 'running',
    metadata: { userId: 'owner' },
    abortController: new AbortController(),
  };
  const getJob = jest.fn().mockImplementation(async () => job);
  const active = jest.fn().mockResolvedValue(true);
  const deleting = jest.fn().mockResolvedValue(false);
  const app = express();
  app.use((req, res, next) => {
    Object.assign(req, { user: { id: 'owner' } });
    res.locals.agentCommunicationSenderId = 'agent_staff';
    next();
  });
  app.use(
    createAgentMessageHistoryMiddleware({
      store: {
        prepareAgentMessageHistory: prepare,
        settleAgentMessageHistory: settle,
        finalizeAgentMessageHistory: jest.fn().mockResolvedValue({ status: 'finalized' }),
      },
      getJob,
      isPrincipalActive: active,
      isConversationDeleting: deleting,
      saveMessage: save,
      appendReference: append,
    }),
  );
  app.post('/', async (req, res) => {
    try {
      res.locals.bindAgentMessageHistoryResponse({
        conversationId: 'conversation',
        responseMessageId: 'response',
        parentMessageId: 'user-turn',
        sender: 'Staff Agent',
        jobCreatedAt: 123,
      });
      const result = await prepareAgentMessageHistoryForRequest(req, {
        senderAgentId: 'agent_staff',
        toolCallId: 'call',
        clientMsgID: 'client',
        recipientAgentId: 'agent_master',
        recipient: 'Master Agent',
        message: 'Synthetic result',
      });
      if (result.status !== 'prepared') throw new Error('Expected new preparation');
      if (req.query.abort === 'true') job.abortController.abort();
      if (req.query.retire === 'true') getJob.mockResolvedValue(undefined);
      if (req.query.settle !== 'true') await result.assertCanSend();
      else await result.settle('{"status":"accepted"}');
      res.sendStatus(204);
    } catch {
      res.sendStatus(409);
    }
  });
  return { app, prepare, settle, save, append, job, getJob, active, deleting };
}

it('saves the exact trusted response and conversation reference before preparing', async () => {
  const s = setup();
  await request(s.app).post('/').expect(204);
  expect(s.save.mock.invocationCallOrder[0]).toBeLessThan(s.append.mock.invocationCallOrder[0]);
  expect(s.append.mock.invocationCallOrder[0]).toBeLessThan(s.prepare.mock.invocationCallOrder[0]);
  expect(s.prepare).toHaveBeenCalledWith(
    expect.objectContaining({
      ownerUserId: 'owner',
      tenantId: undefined,
      responseMessageId: 'response',
      senderAgentId: 'agent_staff',
    }),
  );
});

it.each(['owner', 'tenant', 'generation', 'deleted', 'principal'])(
  'rejects a changed %s before writing',
  async (changed) => {
    const s = setup();
    if (changed === 'owner') s.job.metadata.userId = 'other';
    if (changed === 'tenant') Object.assign(s.job.metadata, { tenantId: 'other' });
    if (changed === 'generation') s.job.createdAt = 124;
    if (changed === 'deleted') s.deleting.mockResolvedValue(true);
    if (changed === 'principal') s.active.mockResolvedValue(false);
    await request(s.app).post('/').expect(409);
    expect(s.save).not.toHaveBeenCalled();
    expect(s.prepare).not.toHaveBeenCalled();
  },
);

it('does not send when abort wins after preparation, but can persist the actual drained result', async () => {
  const first = setup();
  await request(first.app).post('/?abort=true').expect(409);
  expect(first.prepare).toHaveBeenCalledTimes(1);
  const second = setup();
  await request(second.app).post('/?abort=true&retire=true&settle=true').expect(204);
  expect(second.settle).toHaveBeenCalledTimes(1);
});

it('requires the durable response reference and rejects a mismatched stored row', async () => {
  const s = setup();
  s.append.mockResolvedValue({ messages: [] });
  await request(s.app).post('/').expect(409);
  expect(s.prepare).not.toHaveBeenCalled();
  const other = setup();
  other.save.mockResolvedValue({ messageId: 'response', user: 'other' });
  await request(other.app).post('/').expect(409);
  expect(other.append).not.toHaveBeenCalled();
});
