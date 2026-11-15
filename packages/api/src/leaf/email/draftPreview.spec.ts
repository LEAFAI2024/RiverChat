import express from 'express';
import request from 'supertest';
import { createHash } from 'node:crypto';
import { createPrivateEmailDraftPreviewRouter } from './draftPreview';
import { buildPrivateDraftMime } from './draftMime';

const owner = {
  tenantId: 'tenant',
  userId: 'owner',
  sessionId: 'session',
  surface: 'human' as const,
  projectId: null,
  conversationId: null,
};
const reference = {
  folder: 'Drafts',
  mailboxId: 'a'.repeat(24),
  mailboxRevision: 1,
  projectId: null,
  conversationId: 'conversation',
  uid: 5,
  uidValidity: 6,
};
const pass: import('express').RequestHandler = (_req, _res, next) => next();

test('returns the verified draft revision and attachment metadata without attachment bytes', async () => {
  const mime = buildPrivateDraftMime({
    from: 'owner@example.test',
    to: ['person@example.test'],
    cc: [],
    subject: 'Draft',
    text: 'Text',
    operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
    attachments: [
      {
        filename: 'quote.pdf',
        contentType: 'application/pdf',
        content: Buffer.from('private attachment'),
      },
    ],
  });
  const read = jest.fn().mockResolvedValue({ ok: true, revision: 'c'.repeat(64), mime });
  const source = { read, revalidate: jest.fn() };
  const app = express().use(
    '/preview',
    createPrivateEmailDraftPreviewRouter({
      requireAuth: pass,
      requireCsrf: pass,
      resolveActor: async () => owner,
      authorize: async () => {},
      source,
    }),
  );
  const response = await request(app).post('/preview').send(reference).expect(200);
  expect(response.body).toEqual({
    subject: 'Draft',
    to: 'person@example.test',
    cc: '',
    text: 'Text',
    revision: 'c'.repeat(64),
    attachments: [{ filename: 'quote.pdf', contentType: 'application/pdf', size: 18 }],
  });
  expect(JSON.stringify(response.body)).not.toContain('private attachment');
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({ surface: 'ai', conversationId: 'conversation' }),
    expect.objectContaining({ uid: 5 }),
  );
});

test('does not return a preview when an unrecognized hidden recipient is present', async () => {
  const mime = buildPrivateDraftMime({
    from: 'owner@example.test',
    to: ['person@example.test'],
    cc: [],
    subject: 'Draft',
    text: 'Text',
    operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
  })
    .toString('utf8')
    .replace('Cc:', 'Bcc: hidden@example.test\r\nCc:');
  const source = {
    read: jest
      .fn()
      .mockResolvedValue({ ok: true, revision: 'c'.repeat(64), mime: Buffer.from(mime) }),
    revalidate: jest.fn(),
  };
  const app = express().use(
    '/preview',
    createPrivateEmailDraftPreviewRouter({
      requireAuth: pass,
      requireCsrf: pass,
      resolveActor: async () => owner,
      authorize: async () => {},
      source,
    }),
  );
  const response = await request(app).post('/preview').send(reference).expect(422);
  expect(response.body).toEqual({ code: 'EMAIL_DRAFT_PREVIEW_UNAVAILABLE' });
});

test('revalidates the owned draft before preparing an edit and never returns attachment bytes', async () => {
  const mime = buildPrivateDraftMime({
    from: 'owner@example.test',
    to: ['person@example.test'],
    cc: [],
    subject: 'Draft',
    text: 'Text',
    operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
    attachments: [
      {
        filename: 'quote.pdf',
        contentType: 'application/pdf',
        content: Buffer.from('private attachment'),
      },
    ],
  });
  const revision = createHash('sha256').update(mime).digest('hex');
  const source = {
    read: jest.fn(),
    revalidate: jest.fn().mockResolvedValue({ ok: true, revision, mime }),
  };
  const app = express().use(
    '/preview',
    createPrivateEmailDraftPreviewRouter({
      requireAuth: pass,
      requireCsrf: pass,
      resolveActor: async () => owner,
      authorize: async () => {},
      source,
    }),
  );
  const response = await request(app)
    .post('/preview/review')
    .send({
      draft: reference,
      revision,
      edit: { to: ['new@example.test'], cc: [], subject: 'Edited', text: 'Edited text' },
    })
    .expect(200);
  expect(response.body).toEqual({
    sourceRevision: revision,
    editedRevision: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(response.body.editedRevision).not.toBe(revision);
  expect(JSON.stringify(response.body)).not.toContain('private attachment');
  expect(source.revalidate).toHaveBeenCalledWith(
    expect.objectContaining({ userId: 'owner', conversationId: 'conversation' }),
    expect.objectContaining({ uid: 5 }),
    revision,
  );
});

test('blocks preparation when the source draft changed', async () => {
  const source = {
    read: jest.fn(),
    revalidate: jest.fn().mockResolvedValue({ ok: false, code: 'EMAIL_DRAFT_STALE' }),
  };
  const app = express().use(
    '/preview',
    createPrivateEmailDraftPreviewRouter({
      requireAuth: pass,
      requireCsrf: pass,
      resolveActor: async () => owner,
      authorize: async () => {},
      source,
    }),
  );
  const response = await request(app)
    .post('/preview/review')
    .send({
      draft: reference,
      revision: 'a'.repeat(64),
      edit: { to: ['new@example.test'], cc: [], subject: 'Edited', text: 'Edited text' },
    })
    .expect(409);
  expect(response.body).toEqual({ code: 'EMAIL_DRAFT_STALE' });
});
