import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { tenantStorage, createPrivateEmailSendJournal } from '@librechat/data-schemas';
import type { PrivateEmailSendReservation } from '@librechat/data-schemas';
import type { createPrivateEmailDraftSource } from './draftSource';
import type { createPrivateEmailSendProvider } from './sendHost';
import { createManualDraftHost } from './draftManualHost';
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
const edit = { to: ['recipient@example.test'], cc: [], subject: 'Quotation', text: 'Test' };
const mime = buildPrivateDraftMime({
  from: 'owner@example.test',
  ...edit,
  operationId: '5ba66f5d-f41c-476e-97fa-3f5d457ff1a8',
  attachments: [
    { filename: 'quote.pdf', contentType: 'application/pdf', content: Buffer.from([1, 2, 255]) },
  ],
});
const revision = createHash('sha256').update(mime).digest('hex');
let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

test('binds a manual user send to the real journal and checks it again at grant redemption', async () => {
  const sentCopy = { folder: 'Sent', uid: '7', uidValidity: '8' };
  const journal = {
    ...createPrivateEmailSendJournal(mongoose.connection),
    listDraftSent: jest.fn().mockResolvedValue([sentCopy]),
  };
  const runAsOwner = <T>(
    owner: { tenantId: string; userId: string },
    operation: () => Promise<T>,
  ) => tenantStorage.run(owner, operation);
  const source = {
    revalidate: jest.fn().mockResolvedValue({ ok: true, mime, revision }),
  } as unknown as ReturnType<typeof createPrivateEmailDraftSource>;
  let capturedReservation: PrivateEmailSendReservation | undefined;
  let capturedIntent: string | null = null;
  const provider = jest.fn(
    async (...args: Parameters<ReturnType<typeof createPrivateEmailSendProvider>>) => {
      const dispatch = args[3];
      await dispatch.beforeDispatch();
      const sealed = await runAsOwner(scope, () => journal.readIntent(dispatch.reservation));
      expect(sealed).toBeTruthy();
      capturedReservation = dispatch.reservation;
      capturedIntent = sealed;
      expect(await host.authorizeGrant(dispatch.reservation, sealed!)).toBe(true);
      return { status: 'accepted' as const, sent: sentCopy };
    },
  ) as unknown as ReturnType<typeof createPrivateEmailSendProvider>;
  const host = createManualDraftHost({
    key: Buffer.alloc(32, 4),
    reviewLifetimeMs: 60000,
    now: () => 1000,
    source,
    journal,
    runAsOwner,
    authorize: async (candidate) => candidate.userId === scope.userId,
    connectionFor: async () => ({
      emailAddress: 'owner@example.test',
      authMode: 'password',
      secret: 'secret',
      identity: {
        username: 'owner@example.test',
        storageHost: 'mail.example.test',
        storagePort: 993,
        storageSecurity: 'ssl',
      },
    }),
    provider,
  });
  const review = await host.service.review(scope, draft, revision, edit);
  expect(review.ok).toBe(true);
  expect(provider).not.toHaveBeenCalled();
  if (!review.ok) return;
  expect(await host.service.send(scope, review.ticket)).toEqual({
    ok: true,
    status: 'accepted',
    sent: {
      mailboxId: draft.mailboxId,
      mailboxRevision: 1,
      folder: 'Sent',
      uid: '7',
      uidValidity: '8',
    },
  });
  expect(await host.service.send(scope, review.ticket)).toEqual({
    ok: true,
    status: 'accepted',
    sent: {
      mailboxId: draft.mailboxId,
      mailboxRevision: 1,
      folder: 'Sent',
      uid: '7',
      uidValidity: '8',
    },
  });
  expect(provider).toHaveBeenCalledTimes(1);
  expect(await host.listReceipts?.(scope, draft)).toEqual([
    { ...sentCopy, mailboxId: draft.mailboxId, mailboxRevision: draft.mailboxRevision },
  ]);
  await expect(host.listReceipts?.({ ...scope, userId: 'other' }, draft)).rejects.toThrow(
    'EMAIL_DRAFT_DENIED',
  );
  expect(capturedReservation).toBeDefined();
  expect(capturedIntent).toBeTruthy();
  if (!capturedReservation || !capturedIntent) throw new Error('Missing dispatch evidence');
  expect(await host.authorizeGrant(capturedReservation, capturedIntent)).toBe(true);
  expect(
    await host.authorizeGrant({ ...capturedReservation, userId: 'other' }, capturedIntent),
  ).toBe(false);
});
