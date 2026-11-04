import express from 'express';
import request from 'supertest';
import { createPrivateEmailMailboxesRouter } from './mailboxesHttp';

const owner = {
  userId: 'owner',
  tenantId: 'tenant',
  sessionId: 'session',
  surface: 'human' as const,
  projectId: null,
};
const mailbox = {
  id: '0123456789abcdef01234567',
  tenantId: 'tenant',
  ownerUserId: 'owner',
  emailAddress: 'owner@example.test',
  authMode: 'password' as const,
  active: true,
  revision: 1,
  sealedCredential: 'must-not-leak',
};

function setup() {
  const listMailboxes = jest.fn().mockResolvedValue([mailbox]);
  const app = express();
  app.use(
    '/mailboxes',
    createPrivateEmailMailboxesRouter({
      requireAuth: (req, res, next) => {
        if (req.header('x-test-auth') === 'allowed') {
          next();
          return;
        }
        res.sendStatus(401);
      },
      resolveActor: async () => owner,
      listMailboxes,
    }),
  );
  return { app, listMailboxes };
}

it('requires authentication and returns only the current owner’s safe mailbox summaries', async () => {
  const { app, listMailboxes } = setup();
  await request(app).get('/mailboxes').expect(401);
  const response = await request(app).get('/mailboxes').set('x-test-auth', 'allowed').expect(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body).toEqual({
    mailboxes: [
      {
        id: mailbox.id,
        emailAddress: mailbox.emailAddress,
        authMode: 'password',
        active: true,
        revision: 1,
      },
    ],
  });
  expect(response.text).not.toContain('must-not-leak');
  expect(listMailboxes).toHaveBeenCalledWith({ tenantId: owner.tenantId, userId: owner.userId });
});

it('rejects non-human surfaces and malformed repository summaries', async () => {
  const { app } = setup();
  const denied = express();
  denied.use(
    '/mailboxes',
    createPrivateEmailMailboxesRouter({
      requireAuth: (_req, _res, next) => next(),
      resolveActor: async () => ({ ...owner, surface: 'ai' }),
      listMailboxes: jest.fn(),
    }),
  );
  const deniedResponse = await request(denied).get('/mailboxes').expect(403);
  expect(deniedResponse.status).toBe(403);
  const malformed = express();
  malformed.use(
    '/mailboxes',
    createPrivateEmailMailboxesRouter({
      requireAuth: (_req, _res, next) => next(),
      resolveActor: async () => owner,
      listMailboxes: async () => [{ ...mailbox, id: 'bad' }],
    }),
  );
  const malformedResponse = await request(malformed).get('/mailboxes').expect(503);
  expect(malformedResponse.status).toBe(503);
  await request(app).get('/mailboxes').set('x-test-auth', 'allowed').expect(200);
});
