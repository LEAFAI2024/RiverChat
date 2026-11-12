import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createPrivateEmailSendJournal } from './privateEmailSendJournal';
import { tenantStorage } from '~/config/tenantContext';

const scope = {
  tenantId: 'tenant',
  userId: 'user',
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  operationId: 'operation',
  attemptId: 'attempt',
  digest: 'b'.repeat(64),
};
const receipt = { folder: 'INBOX.Sent', uid: '42', uidValidity: '7' };
const owner = <T>(fn: () => Promise<T>) => tenantStorage.run(scope, fn);

describe('private email send journal', () => {
  let mongo: MongoMemoryServer;
  let journal: ReturnType<typeof createPrivateEmailSendJournal>;
  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    journal = createPrivateEmailSendJournal(mongoose.connection);
  });
  beforeEach(async () => {
    const db = mongoose.connection.db;
    if (!db) throw new Error('Test database unavailable');
    await db.collection('private_email_send_journal').deleteMany({});
  });
  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  it('allows only one concurrent dispatch and returns the recorded result on retry', async () => {
    await owner(async () => {
      const attempts = [scope, { ...scope, attemptId: 'second' }];
      const result = await Promise.all(attempts.map((entry) => journal.reserve(entry)));
      expect(result.map((entry) => entry.status).sort()).toEqual(['acquired', 'pending']);
      const winner = attempts[result.findIndex((entry) => entry.status === 'acquired')];
      const dispatches = await Promise.allSettled([
        journal.markDispatch(winner),
        journal.markDispatch(winner),
      ]);
      expect(dispatches.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(dispatches.filter((result) => result.status === 'rejected')).toHaveLength(1);
      await journal.complete(winner, receipt);
      await expect(journal.reserve({ ...scope, attemptId: 'retry' })).resolves.toEqual({
        status: 'sent',
        receipt,
      });
      const db = mongoose.connection.db;
      if (!db) throw new Error('Test database unavailable');
      const stored = await db.collection('private_email_send_journal').findOne({});
      expect(JSON.stringify(stored)).not.toContain(scope.sessionId);
    });
  });

  it('binds a confirmed absent chat folder distinctly from a named folder', async () => {
    await owner(async () => {
      const reservation = { ...scope, projectId: null };
      await expect(journal.reserve(reservation)).resolves.toEqual({ status: 'acquired' });
      await expect(journal.lookup(scope)).resolves.toEqual({ status: 'conflict' });
      await journal.markDispatch(reservation);
      await journal.complete(reservation, receipt);
      await expect(journal.reserve({ ...reservation, attemptId: 'retry' })).resolves.toEqual({
        status: 'sent',
        receipt,
      });
    });
  });

  it.each(['', ' ', 'bad\nproject'])('rejects malformed folder %j', async (projectId) => {
    await owner(async () => {
      await expect(journal.reserve({ ...scope, projectId })).rejects.toThrow(
        'EMAIL_SEND_RESERVATION_INVALID',
      );
    });
  });

  it('consumes a bound send grant once across concurrent redeemers and prevents cancellation after consume', async () => {
    const grant = {
      ticketHash: '1'.repeat(64),
      mimeHash: '2'.repeat(64),
      sessionHash: '3'.repeat(64),
      envelopeHash: '4'.repeat(64),
      expiresAt: new Date(Date.now() + 60_000),
    };
    await owner(async () => {
      await journal.reserve(scope);
      await journal.armGrant(scope, grant);
      await expect(journal.consumeGrant(scope, grant)).resolves.toBe(false);
      await journal.markDispatch(scope);
      await expect(
        journal.consumeGrant(scope, { ...grant, envelopeHash: '5'.repeat(64) }),
      ).resolves.toBe(false);
      const results = await Promise.all([
        journal.consumeGrant(scope, grant),
        journal.consumeGrant(scope, grant),
      ]);
      expect(results.sort()).toEqual([false, true]);
      await expect(journal.cancelBeforeProviderCall(scope)).rejects.toThrow(
        'EMAIL_SEND_JOURNAL_CONFLICT',
      );
      await expect(journal.lookup(scope)).resolves.toEqual({ status: 'pending' });
    });
  });

  it('rejects expired grants using database time and forbids changing the armed grant', async () => {
    const grant = {
      ticketHash: '1'.repeat(64),
      mimeHash: '2'.repeat(64),
      sessionHash: '3'.repeat(64),
      envelopeHash: '4'.repeat(64),
      expiresAt: new Date(Date.now() - 1000),
    };
    await owner(async () => {
      await journal.reserve(scope);
      await journal.armGrant(scope, grant);
      await expect(
        journal.armGrant(scope, { ...grant, ticketHash: '5'.repeat(64) }),
      ).rejects.toThrow('EMAIL_SEND_JOURNAL_CONFLICT');
      await journal.markDispatch(scope);
      await expect(journal.consumeGrant(scope, grant)).resolves.toBe(false);
    });
  });

  it('keeps an uncertain dispatch reserved and refuses changed content or another owner', async () => {
    await owner(async () => {
      expect(await journal.reserve(scope)).toEqual({ status: 'acquired' });
      await journal.markDispatch(scope);
      await expect(journal.reserve({ ...scope, attemptId: 'retry' })).resolves.toEqual({
        status: 'pending',
      });
      await expect(journal.releaseBeforeDispatch(scope)).rejects.toThrow(
        'EMAIL_SEND_JOURNAL_CONFLICT',
      );
      await expect(journal.reserve({ ...scope, digest: 'c'.repeat(64) })).resolves.toEqual({
        status: 'conflict',
      });
    });
    await tenantStorage.run({ tenantId: scope.tenantId, userId: 'other' }, async () => {
      await expect(journal.reserve(scope)).rejects.toThrow('EMAIL_SEND_JOURNAL_SCOPE_MISMATCH');
      await expect(journal.reserve({ ...scope, userId: 'other' })).resolves.toEqual({
        status: 'conflict',
      });
    });
  });

  it('retains the content binding after a pre-dispatch release', async () => {
    await owner(async () => {
      expect(await journal.reserve(scope)).toEqual({ status: 'acquired' });
      await journal.releaseBeforeDispatch(scope);
      expect(await journal.lookup({ ...scope, digest: 'c'.repeat(64) })).toEqual({
        status: 'conflict',
      });
      expect(await journal.reserve({ ...scope, digest: 'c'.repeat(64) })).toEqual({
        status: 'conflict',
      });
      const attempts = [
        { ...scope, attemptId: 'retry-a' },
        { ...scope, attemptId: 'retry-b' },
      ];
      const results = await Promise.all(attempts.map((attempt) => journal.reserve(attempt)));
      expect(results.map((entry) => entry.status).sort()).toEqual(['acquired', 'pending']);
    });
  });

  it('persists intent together with dispatch and restricts reads to the exact attempt', async () => {
    await owner(async () => {
      await journal.reserve(scope);
      await expect(journal.readIntent(scope)).resolves.toBeNull();
      await journal.markDispatch(scope, 'encrypted-intent');
      await expect(journal.readIntent(scope)).resolves.toBe('encrypted-intent');
      await expect(journal.readIntent({ ...scope, attemptId: 'other' })).resolves.toBeNull();
    });
    await tenantStorage.run({ tenantId: scope.tenantId, userId: 'other' }, async () => {
      await expect(journal.readIntent(scope)).rejects.toThrow('EMAIL_SEND_JOURNAL_SCOPE_MISMATCH');
    });
  });
});
