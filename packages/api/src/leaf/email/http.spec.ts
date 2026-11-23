import express from 'express';
import request from 'supertest';
import { RoundcubeSourceStaleError } from './readTransport';
import { LeafFeatureError } from '../features/permissions';
import { createPrivateEmailReadRouter } from './http';
import { createPrivateEmailReader } from './private';

function setup() {
  const actor = {
    userId: 'owner',
    tenantId: 'tenant',
    sessionId: 'session',
    surface: 'human' as const,
    projectId: null,
  };
  const deps = {
    authorizeResponse: jest.fn().mockResolvedValue(undefined),
    isSessionValid: jest.fn().mockResolvedValue(true),
    canReadEmail: jest.fn().mockResolvedValue(true),
    isProjectAllowed: jest.fn().mockResolvedValue(true),
    isPrivateContext: jest.fn().mockResolvedValue(true),
    findMailbox: jest.fn().mockResolvedValue({
      id: 'mailbox',
      tenantId: 'tenant',
      ownerUserId: 'owner',
      active: true,
      revision: 1,
    }),
    readMailbox: jest.fn().mockResolvedValue({ folders: ['private content'] }),
    readSourceAttachment: jest.fn().mockResolvedValue({
      ok: true,
      data: {
        partId: '2.1',
        filename: 'quote.pdf',
        mimeType: 'application/pdf',
        size: 7,
        contentBase64: 'cGRmZGF0YQ==',
      },
    }),
  };
  const app = express();
  app.use(
    '/email',
    createPrivateEmailReadRouter({
      authorizeResponse: deps.authorizeResponse,
      requireAuth: (req, res, next) => {
        if (req.header('x-test-auth') !== 'allowed') {
          res.sendStatus(401);
          return;
        }
        next();
      },
      resolveContext: async () => ({ actor, mailboxId: 'mailbox' }),
      read: createPrivateEmailReader(deps),
      requireCsrf: (req, res, next) => {
        if (req.header('x-test-csrf') !== 'allowed') {
          res.sendStatus(403);
          return;
        }
        next();
      },
      readSourceAttachment: deps.readSourceAttachment,
      maxBodyBytes: 1024,
      maxResponseBytes: 1024,
    }),
  );
  return { app, deps };
}

it('returns a safe conflict for an expired batch selection', async () => {
  const { app, deps } = setup();
  deps.readMailbox.mockRejectedValue(new RoundcubeSourceStaleError('private provider detail'));
  const response = await request(app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'read_many', folder: 'INBOX', uids: ['1'], uidValidity: '12' })
    .expect(409);
  expect(response.body).toEqual({ code: 'EMAIL_SOURCE_STALE' });
});

it('requires authentication and returns the owner’s mail with no-store', async () => {
  const { app, deps } = setup();
  await request(app).post('/email/read').send({ operation: 'folders' }).expect(401);
  expect(deps.readMailbox).not.toHaveBeenCalled();
  const response = await request(app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'folders' })
    .expect(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body).toEqual({
    data: { folders: ['private content'] },
    source: {
      classification: 'private_personal',
      tenantId: 'tenant',
      ownerUserId: 'owner',
      mailboxId: 'mailbox',
      mailboxRevision: 1,
      responseSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    },
  });
});

it('refuses user-supplied owner or mailbox identity', async () => {
  const { app, deps } = setup();
  await request(app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'folders', userId: 'other', mailboxId: 'other' })
    .expect(400);
  expect(deps.readMailbox).not.toHaveBeenCalled();
});

it('rejects control characters in mailbox and search arguments', async () => {
  const { app, deps } = setup();
  await request(app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'search', folder: 'INBOX', query: 'hello\r\nother' })
    .expect(400);
  expect(deps.readMailbox).not.toHaveBeenCalled();
});

it('does not return a different owner’s mailbox or revoked data', async () => {
  const { app, deps } = setup();
  deps.findMailbox.mockResolvedValue({
    id: 'mailbox',
    tenantId: 'tenant',
    ownerUserId: 'other',
    active: true,
    revision: 1,
  });
  await request(app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'folders' })
    .expect(403);
  expect(deps.readMailbox).not.toHaveBeenCalled();

  const revoked = setup();
  revoked.deps.canReadEmail.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const response = await request(revoked.app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'folders' })
    .expect(403);
  expect(JSON.stringify(response.body)).not.toContain('private content');
});

it('drops search results when the permission is revoked during the provider call', async () => {
  const { app, deps } = setup();
  deps.readMailbox.mockImplementationOnce(async () => {
    deps.authorizeResponse.mockRejectedValueOnce(new LeafFeatureError('LEAF_FEATURE_DENIED', 403));
    return { messages: [], truncated: false, uidValidity: '12' };
  });
  const response = await request(app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'search', folder: 'INBOX', query: '邀請' })
    .expect(403);
  expect(deps.authorizeResponse).toHaveBeenCalledTimes(1);
  expect(response.body).toEqual({ code: 'EMAIL_ACCESS_DENIED' });
});

it('returns a safe failure when the provider fails', async () => {
  const { app, deps } = setup();
  deps.readMailbox.mockRejectedValue(new Error('sensitive provider detail'));
  const response = await request(app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'folders' })
    .expect(503);
  expect(response.body).toEqual({ code: 'EMAIL_READ_FAILED' });
});

it('rejects a missing selected mailbox without leaking provider data', async () => {
  const app = express();
  app.use(
    '/email',
    createPrivateEmailReadRouter({
      requireAuth: (_req, _res, next) => next(),
      resolveContext: async () => {
        throw new Error('EMAIL_MAILBOX_SELECTION_REQUIRED');
      },
      read: jest.fn(),
      authorizeResponse: jest.fn(),
      maxBodyBytes: 1024,
      maxResponseBytes: 1024,
    }),
  );
  const response = await request(app)
    .post('/email/read')
    .send({ operation: 'folders' })
    .expect(400);
  expect(response.body).toEqual({ code: 'EMAIL_MAILBOX_SELECTION_REQUIRED' });
});

it('enforces the route request bound after an upstream JSON parser has run', async () => {
  const { app, deps } = setup();
  const wrapped = express();
  wrapped.use(express.json({ limit: '10kb' }));
  wrapped.use(app);
  const response = await request(wrapped)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'search', folder: 'INBOX', query: 'x'.repeat(2048) })
    .expect(413);
  expect(response.body).toEqual({ code: 'EMAIL_REQUEST_TOO_LARGE' });
  expect(deps.readMailbox).not.toHaveBeenCalled();
});

it('rejects an upstream response containing unexpected credential fields', async () => {
  const { app, deps } = setup();
  deps.readMailbox.mockResolvedValue({ folders: [], credential: 'sensitive secret' });
  const response = await request(app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'folders' })
    .expect(502);
  expect(response.body).toEqual({ code: 'EMAIL_RESPONSE_INVALID' });
});

it('rejects oversized provider results', async () => {
  const { app, deps } = setup();
  deps.readMailbox.mockResolvedValue({ folders: ['x'.repeat(2048)] });
  const response = await request(app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'folders' })
    .expect(502);
  expect(response.body).toEqual({ code: 'EMAIL_RESPONSE_TOO_LARGE' });
});

it('does not expose malformed or oversized request contents', async () => {
  const { app, deps } = setup();
  const malformed = await request(app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .set('content-type', 'application/json')
    .send('{"secret":"sensitive"')
    .expect(400);
  expect(malformed.body).toEqual({ code: 'EMAIL_REQUEST_INVALID' });
  const oversized = await request(app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'search', folder: 'INBOX', query: 'x'.repeat(2048) })
    .expect(413);
  expect(oversized.body).toEqual({ code: 'EMAIL_REQUEST_TOO_LARGE' });
  expect(deps.readMailbox).not.toHaveBeenCalled();
});

it('returns server-calculated search counts through the authenticated HTTP boundary', async () => {
  const { app, deps } = setup();
  deps.readMailbox.mockResolvedValueOnce({ messages: [], truncated: true, uidValidity: '12' });
  const response = await request(app)
    .post('/email/read')
    .set('x-test-auth', 'allowed')
    .send({ operation: 'search', folder: 'INBOX', query: '中文' })
    .expect(200);
  expect(response.body.searchSummary).toEqual({ returnedCount: 0, hasMore: true });
});

it('authenticates, checks CSRF, and returns only the authorized source attachment', async () => {
  const { app, deps } = setup();
  const payload = { handle: 'opaque-reference', partId: '2.1' };
  await request(app).post('/email/source-attachments').send(payload).expect(401);
  await request(app)
    .post('/email/source-attachments')
    .set('x-test-auth', 'allowed')
    .send(payload)
    .expect(403);
  expect(deps.readSourceAttachment).not.toHaveBeenCalled();

  const response = await request(app)
    .post('/email/source-attachments')
    .set('x-test-auth', 'allowed')
    .set('x-test-csrf', 'allowed')
    .send(payload)
    .expect(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body).toEqual({ data: expect.objectContaining({ partId: '2.1' }) });
  expect(deps.readSourceAttachment).toHaveBeenCalledWith(
    expect.objectContaining({ userId: 'owner', tenantId: 'tenant' }),
    'mailbox',
    'opaque-reference',
    '2.1',
  );
  expect(deps.authorizeResponse).toHaveBeenCalledTimes(1);
});

it('rejects malformed source attachment requests and preserves stale-source status', async () => {
  const { app, deps } = setup();
  const headers = { 'x-test-auth': 'allowed', 'x-test-csrf': 'allowed' };
  await request(app)
    .post('/email/source-attachments')
    .set(headers)
    .send({ handle: 'opaque-reference', partId: '../2.1' })
    .expect(400);
  expect(deps.readSourceAttachment).not.toHaveBeenCalled();

  deps.readSourceAttachment.mockResolvedValueOnce({ ok: false, code: 'EMAIL_SOURCE_STALE' });
  const response = await request(app)
    .post('/email/source-attachments')
    .set(headers)
    .send({ handle: 'opaque-reference', partId: '2.1' })
    .expect(409);
  expect(response.body).toEqual({ code: 'EMAIL_SOURCE_STALE' });
});
