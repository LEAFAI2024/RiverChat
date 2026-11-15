import { createHash } from 'node:crypto';
import { createManualDraftSendService } from './draftManualSend';
import { buildPrivateDraftMime } from './draftMime';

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
const edit = { to: ['person@example.test'], cc: [], subject: 'Quotation', text: 'Revised' };
const source = buildPrivateDraftMime({
  from: 'owner@example.test',
  to: ['person@example.test'],
  cc: [],
  subject: 'Original',
  text: 'Original',
  operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
  attachments: [
    { filename: 'quote.pdf', contentType: 'application/pdf', content: Buffer.from([0, 1, 255]) },
  ],
});
const revision = createHash('sha256').update(source).digest('hex');
const assessment = {
  decision: 'requires_approval' as const,
  quotation: 'yes' as const,
  policyVersion: 1,
  policyGroupId: 'project',
  policyDigest: 'a'.repeat(64),
  report: { reasonCode: 'CRS_MANDATORY_APPROVAL', score: 9, threshold: 16 },
};

function setup() {
  let saved:
    | Parameters<Parameters<typeof createManualDraftSendService>[0]['issueReview']>[0]
    | null = null;
  let state: 'absent' | 'pending' | 'accepted' = 'absent';
  const authorize = jest.fn().mockResolvedValue(true);
  const revalidate = jest.fn().mockResolvedValue({ ok: true, mime: source });
  const authorizeAndBegin = jest.fn().mockResolvedValue(true);
  const send = jest.fn(
    async (_plan: unknown, _ticket: string, _mime: Buffer, before: () => Promise<void>) => {
      await before();
      return 'accepted' as const;
    },
  );
  const service = createManualDraftSendService({
    authorize,
    revalidate,
    assess: jest.fn().mockResolvedValue(assessment),
    issueReview: async (plan) => {
      saved = plan;
      return 'ticket';
    },
    readReview: async () => saved,
    lookup: async () => (state === 'accepted' ? 'sent' : state),
    reserve: async () => {
      if (state === 'accepted') return 'accepted';
      if (state === 'pending') return 'pending';
      state = 'pending';
      return 'acquired';
    },
    authorizeAndBegin,
    releaseBeforeDispatch: async () => {
      state = 'absent';
    },
    readAccepted: async () => null,
    complete: async () => {
      state = 'accepted';
    },
    send,
  });
  return { service, authorize, revalidate, send, authorizeAndBegin };
}

test('review never sends; an explicit user decision sends once with the original attachment', async () => {
  const f = setup();
  const reviewed = await f.service.review(scope, draft, revision, edit);
  expect(reviewed).toEqual({ ok: true, ticket: 'ticket', assessment });
  expect(f.send).not.toHaveBeenCalled();
  expect(await f.service.send(scope, 'ticket')).toEqual({ ok: true, status: 'accepted' });
  expect(f.send).toHaveBeenCalledTimes(1);
  expect(f.send.mock.calls[0][2].includes(Buffer.from('AAH/'))).toBe(true);
  f.revalidate.mockResolvedValue({ ok: false, code: 'EMAIL_DRAFT_STALE' });
  expect(await f.service.send(scope, 'ticket')).toEqual({ ok: true, status: 'accepted' });
  expect(f.send).toHaveBeenCalledTimes(1);
});

test('does not send a stale draft or a review belonging to a different user', async () => {
  const f = setup();
  await f.service.review(scope, draft, revision, edit);
  expect(await f.service.send({ ...scope, userId: 'another' }, 'ticket')).toEqual({
    ok: false,
    code: 'EMAIL_SEND_REVIEW_REQUIRED',
  });
  f.revalidate.mockResolvedValue({ ok: false, code: 'EMAIL_DRAFT_STALE' });
  expect(await f.service.send(scope, 'ticket')).toEqual({ ok: false, code: 'EMAIL_DRAFT_STALE' });
  expect(f.send).not.toHaveBeenCalled();
});

test('does not dispatch when access changes before the user sends', async () => {
  const f = setup();
  await f.service.review(scope, draft, revision, edit);
  f.authorize.mockResolvedValue(false);
  expect(await f.service.send(scope, 'ticket')).toEqual({ ok: false, code: 'EMAIL_DRAFT_DENIED' });
  expect(f.send).not.toHaveBeenCalled();
});

test('stops before provider dispatch when the approval or policy changes', async () => {
  const f = setup();
  await f.service.review(scope, draft, revision, edit);
  f.authorizeAndBegin.mockResolvedValue(false);
  expect(await f.service.send(scope, 'ticket')).toEqual({
    ok: false,
    code: 'EMAIL_SEND_REVIEW_REQUIRED',
  });
  expect(f.authorizeAndBegin).toHaveBeenCalledTimes(1);
});

test('does not retry after an uncertain provider outcome', async () => {
  const f = setup();
  await f.service.review(scope, draft, revision, edit);
  f.send.mockImplementationOnce(async (_plan, _ticket, _mime, before) => {
    await before();
    throw new Error('transport failed after dispatch');
  });
  expect(await f.service.send(scope, 'ticket')).toEqual({
    ok: false,
    code: 'EMAIL_SEND_OUTCOME_UNCERTAIN',
  });
  expect(await f.service.send(scope, 'ticket')).toEqual({
    ok: false,
    code: 'EMAIL_SEND_OUTCOME_UNCERTAIN',
  });
  expect(f.send).toHaveBeenCalledTimes(1);
});

test('does not prepare an email without a recipient or with duplicate recipients', async () => {
  const f = setup();
  expect(await f.service.review(scope, draft, revision, { ...edit, to: [] })).toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_INVALID',
  });
  expect(await f.service.review(scope, draft, revision, { ...edit, cc: edit.to })).toEqual({
    ok: false,
    code: 'EMAIL_DRAFT_INVALID',
  });
  expect(f.revalidate).not.toHaveBeenCalled();
  expect(f.send).not.toHaveBeenCalled();
});

test('rechecks the draft immediately before provider dispatch', async () => {
  const f = setup();
  await f.service.review(scope, draft, revision, edit);
  f.revalidate
    .mockResolvedValueOnce({ ok: true, mime: source })
    .mockResolvedValueOnce({ ok: false, code: 'EMAIL_DRAFT_STALE' });
  expect(await f.service.send(scope, 'ticket')).toEqual({
    ok: false,
    code: 'EMAIL_SEND_REVIEW_REQUIRED',
  });
  expect(f.authorizeAndBegin).not.toHaveBeenCalled();
});
