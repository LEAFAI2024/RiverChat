import express from 'express';
import request from 'supertest';
import { createManualDraftRouter } from './draftManualHttp';

const scope = { tenantId: 'tenant', userId: 'owner', sessionId: 'd'.repeat(64) };
const draft = {
  folder: 'Drafts',
  mailboxId: 'a'.repeat(24),
  mailboxRevision: 1,
  projectId: 'project',
  conversationId: 'chat',
  uid: 1,
  uidValidity: 2,
};
const input = {
  draft,
  revision: 'b'.repeat(64),
  edit: { to: ['person@example.test'], cc: [], subject: 'Test', text: 'Body' },
};
const pass: import('express').RequestHandler = (_req, _res, next) => next();

test('review does not send, and send is a distinct authenticated action', async () => {
  const service = {
    review: jest
      .fn()
      .mockResolvedValue({ ok: true, ticket: 'ticket', assessment: { report: { score: 9 } } }),
    send: jest.fn().mockResolvedValue({ ok: true, status: 'accepted' }),
  };
  const app = express().use(
    '/manual',
    createManualDraftRouter({
      requireAuth: pass,
      requireCsrf: pass,
      resolveScope: async () => scope,
      service,
    }),
  );
  const reviewed = await request(app).post('/manual/review').send(input).expect(200);
  expect(reviewed.body).toEqual({ ticket: 'ticket', score: 9 });
  expect(service.send).not.toHaveBeenCalled();
  const sent = await request(app).post('/manual/send').send({ ticket: 'ticket' }).expect(200);
  expect(sent.body).toEqual({ status: 'accepted' });
  expect(service.send).toHaveBeenCalledWith(scope, 'ticket');
});

test('rejects invalid input and CSRF failures before invoking the service', async () => {
  const service = { review: jest.fn(), send: jest.fn() };
  const deny: import('express').RequestHandler = (_req, res) => {
    res.sendStatus(403);
  };
  const app = express().use(
    '/manual',
    createManualDraftRouter({
      requireAuth: pass,
      requireCsrf: deny,
      resolveScope: async () => scope,
      service,
    }),
  );
  await request(app).post('/manual/send').send({ ticket: 'ticket' }).expect(403);
  expect(service.send).not.toHaveBeenCalled();
});

test('does not expose provider exceptions or claim success when sending is uncertain', async () => {
  const service = {
    review: jest.fn(),
    send: jest.fn().mockRejectedValue(new Error('private provider data')),
  };
  const app = express().use(
    '/manual',
    createManualDraftRouter({
      requireAuth: pass,
      requireCsrf: pass,
      resolveScope: async () => scope,
      service,
    }),
  );
  const response = await request(app).post('/manual/send').send({ ticket: 'ticket' }).expect(503);
  expect(response.body).toEqual({ code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' });
});

test('returns the verified sent email reference after acceptance', async () => {
  const sent = {
    mailboxId: 'a'.repeat(24),
    mailboxRevision: 1,
    folder: 'Sent',
    uid: '7',
    uidValidity: '8',
  };
  const service = {
    review: jest.fn(),
    send: jest.fn().mockResolvedValue({ ok: true, status: 'accepted', sent }),
  };
  const app = express().use(
    '/manual',
    createManualDraftRouter({
      requireAuth: pass,
      requireCsrf: pass,
      resolveScope: async () => scope,
      service,
    }),
  );
  const response = await request(app).post('/manual/send').send({ ticket: 'ticket' }).expect(200);
  expect(response.body).toEqual({ status: 'accepted', sent });
});

test('reads saved receipts only through the authenticated scoped draft lookup', async () => {
  const sent = [
    { mailboxId: draft.mailboxId, mailboxRevision: 1, folder: 'Sent', uid: '7', uidValidity: '8' },
  ];
  const listReceipts = jest.fn().mockResolvedValue(sent);
  const app = express().use(
    '/manual',
    createManualDraftRouter({
      requireAuth: pass,
      requireCsrf: pass,
      resolveScope: async () => scope,
      service: { review: jest.fn(), send: jest.fn() },
      listReceipts,
    }),
  );
  const response = await request(app).post('/manual/receipts').send(draft).expect(200);
  expect(response.body).toEqual({ sent });
  expect(response.headers['cache-control']).toBe('no-store');
  expect(listReceipts).toHaveBeenCalledWith(scope, draft);
  await request(app)
    .post('/manual/receipts')
    .send({ ...draft, mailboxId: 'bad' })
    .expect(400);
  expect(listReceipts).toHaveBeenCalledTimes(1);
});
