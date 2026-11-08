import express from 'express';
import request from 'supertest';
import { createPrivateEmailAttachmentService } from './attachment';
import { LeafFeatureError } from '../features/permissions';
import { createPrivateEmailReadRouter } from './http';

async function setup(maxResponseBytes = 4096) {
  const actor = {
    tenantId: 'tenant',
    userId: 'owner',
    sessionId: 'session',
    surface: 'human' as const,
    projectId: null,
  };
  const selection = { folder: 'INBOX', uid: '42', uidValidity: '12' };
  const value = {
    message: {
      uid: '42',
      subject: '會議',
      from: 'sender@example.test',
      to: 'owner@example.test',
      cc: '',
      date: '',
      size: 10,
      flags: [],
    },
    body: 'Synthetic private detail',
    bodyTruncated: false,
    bodyUnavailable: false,
    attachments: [],
    attachmentsTruncated: false,
    uidValidity: '12',
  };
  const read = jest.fn().mockResolvedValue({
    ok: true,
    source: {
      classification: 'private_personal',
      tenantId: 'tenant',
      ownerUserId: 'owner',
      mailboxId: 'mailbox',
      mailboxRevision: 1,
    },
    value,
  });
  const service = createPrivateEmailAttachmentService({ key: Buffer.alloc(32, 9), read });
  const reference = await service.issue(actor, 'mailbox', selection);
  if (!reference.ok) throw new Error(reference.code);
  read.mockClear();
  const authorizeResponse = jest.fn().mockResolvedValue(undefined);
  const app = express();
  app.use(
    '/email',
    createPrivateEmailReadRouter({
      requireAuth: (req, res, next) => {
        if (req.header('x-test-auth') !== 'owner') {
          res.sendStatus(401);
          return;
        }
        next();
      },
      requireCsrf: (req, res, next) => {
        if (req.header('x-test-csrf') !== 'valid') {
          res.sendStatus(403);
          return;
        }
        next();
      },
      resolveContext: async () => ({ actor, mailboxId: 'mailbox' }),
      authorizeResponse,
      read: jest.fn(),
      readSourceDetail: service.detail,
      maxBodyBytes: 2048,
      maxResponseBytes,
    }),
  );
  const call = (body: object = { handle: reference.handle }) =>
    request(app)
      .post('/email/source-detail')
      .set('x-test-auth', 'owner')
      .set('x-test-csrf', 'valid')
      .send(body);
  return { app, call, read, authorizeResponse, reference, value };
}

it('authenticates and returns only the revalidated detail with no-store', async () => {
  const f = await setup();
  await request(f.app)
    .post('/email/source-detail')
    .send({ handle: f.reference.handle })
    .expect(401);
  await request(f.app)
    .post('/email/source-detail')
    .set('x-test-auth', 'owner')
    .send({ handle: f.reference.handle })
    .expect(403);
  expect(f.read).not.toHaveBeenCalled();
  const response = await f.call().expect(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.body).toEqual({
    data: {
      message: f.value.message,
      body: f.value.body,
      bodyTruncated: false,
      bodyUnavailable: false,
      attachments: [],
      attachmentsTruncated: false,
    },
    source: { sourceId: f.reference.sourceId, sourceRevision: f.reference.sourceRevision },
  });
  expect(f.authorizeResponse).toHaveBeenCalledTimes(1);
});

it.each([{ handle: 'invalid', owner: 'other' }, { folder: 'INBOX', uid: '42' }, {}])(
  'rejects caller-supplied source identities: %j',
  async (body) => {
    const f = await setup();
    await f.call(body).expect(400);
    expect(f.read).not.toHaveBeenCalled();
  },
);

it('drops private detail when permission is revoked before response', async () => {
  const f = await setup();
  f.read.mockImplementationOnce(async () => {
    f.authorizeResponse.mockRejectedValueOnce(new LeafFeatureError('LEAF_FEATURE_DENIED', 403));
    return {
      ok: true,
      source: {
        classification: 'private_personal',
        tenantId: 'tenant',
        ownerUserId: 'owner',
        mailboxId: 'mailbox',
        mailboxRevision: 1,
      },
      value: f.value,
    };
  });
  const response = await f.call().expect(403);
  expect(response.body).toEqual({ code: 'EMAIL_ACCESS_DENIED' });
  expect(JSON.stringify(response.body)).not.toContain(f.value.body);
});

it('maps stale source to409, provider failure to503 and oversized response to502', async () => {
  const stale = await setup();
  stale.read.mockResolvedValue({
    ok: true,
    source: {
      classification: 'private_personal',
      tenantId: 'tenant',
      ownerUserId: 'owner',
      mailboxId: 'mailbox',
      mailboxRevision: 2,
    },
    value: stale.value,
  });
  expect((await stale.call().expect(409)).body).toEqual({ code: 'EMAIL_SOURCE_STALE' });
  const outage = await setup();
  outage.read.mockRejectedValue(new Error('private provider credential must never escape'));
  expect((await outage.call().expect(503)).body).toEqual({ code: 'EMAIL_SOURCE_UNAVAILABLE' });
  const oversized = await setup(1);
  expect((await oversized.call().expect(502)).body).toEqual({ code: 'EMAIL_RESPONSE_TOO_LARGE' });
  expect(oversized.authorizeResponse).not.toHaveBeenCalled();
});
