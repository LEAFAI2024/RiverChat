import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createPrivateDraftJournal } from './privateDraftJournal';
import { tenantStorage } from '~/config/tenantContext';

const reservation = {
  tenantId: 'tenant-a',
  userId: 'user-a',
  sessionId: 'd'.repeat(64),
  projectId: 'project-a',
  conversationId: 'conversation-a',
  mailboxId: 'mailbox-a',
  mailboxRevision: 1,
  operationId: 'operation-a',
  attemptId: 'attempt-a',
  digest: 'digest-a',
};
const receipt = { uid: 2, uidValidity: 1 };
const asOwner = <T>(fn: () => Promise<T>) => tenantStorage.run(reservation, fn);

describe('private draft journal', () => {
  let server: MongoMemoryServer;
  let journal: ReturnType<typeof createPrivateDraftJournal>;

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    await mongoose.connect(server.getUri());
    journal = createPrivateDraftJournal(mongoose.connection);
  });

  beforeEach(async () => {
    const db = mongoose.connection.db;
    if (!db) throw new Error('Test database is unavailable');
    await db.collection('private_email_draft_journal').deleteMany({});
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await server?.stop();
  });

  async function dispatch(value: typeof reservation) {
    const grant = {
      ticketHash: 'a'.repeat(64),
      mimeHash: 'b'.repeat(64),
      sessionHash: 'c'.repeat(64),
      expiresAt: new Date(Date.now() + 60_000),
    };
    await journal.armDispatch(value, grant);
    expect(await journal.consumeDispatch(value, grant)).toBe(true);
  }

  it('gives concurrent attempts only one reservation and replays a completed receipt', async () => {
    const attempts = [reservation, { ...reservation, attemptId: 'attempt-b' }];
    await asOwner(async () => {
      const results = await Promise.all(attempts.map((attempt) => journal.reserve(attempt)));
      expect(results.map(({ status }) => status).sort()).toEqual(['acquired', 'pending']);
      const db = mongoose.connection.db;
      if (!db) throw new Error('Test database is unavailable');
      const stored = await db.collection('private_email_draft_journal').findOne({});
      expect(JSON.stringify(stored)).not.toContain(reservation.sessionId);
      expect(stored).not.toHaveProperty('sessionId');
      const winner = attempts[results.findIndex(({ status }) => status === 'acquired')];
      await dispatch(winner);
      await journal.complete(winner, receipt);
      const reloaded = createPrivateDraftJournal(mongoose.connection);
      await expect(reloaded.reserve({ ...reservation, attemptId: 'attempt-c' })).resolves.toEqual({
        status: 'saved',
        draft: receipt,
      });
    });
  });

  it('serializes different update operations targeting the same draft identity', async () => {
    const previous = { uid: 18, uidValidity: 7 };
    const first = { ...reservation, operationId: 'update-a', previous };
    const second = { ...reservation, operationId: 'update-b', previous };
    await asOwner(async () => {
      const results = await Promise.all([journal.reserve(first), journal.reserve(second)]);
      expect(results.map(({ status }) => status).sort()).toEqual(['acquired', 'pending']);
      const winner = results[0].status === 'acquired' ? first : second;
      const waiting = winner === first ? second : first;
      await dispatch(winner);
      await journal.complete(winner, { uid: 19, uidValidity: 7 });
      await expect(journal.reserve(waiting)).resolves.toEqual({ status: 'acquired' });
    });
  });

  it.each([
    { digest: 'changed' },
    { projectId: 'other-project' },
    { conversationId: 'other' },
    { sessionId: 'b'.repeat(64) },
    { mailboxRevision: 2 },
  ])('rejects reuse of an operation ID with a different binding', async (change) => {
    await asOwner(async () => {
      await journal.reserve(reservation);
      await expect(journal.reserve({ ...reservation, ...change })).resolves.toEqual({
        status: 'conflict',
      });
    });
  });

  it('does not let another account receive the receipt', async () => {
    await asOwner(async () => {
      await journal.reserve(reservation);
      await dispatch(reservation);
      await journal.complete(reservation, receipt);
    });
    await tenantStorage.run({ tenantId: reservation.tenantId, userId: 'user-b' }, async () => {
      await expect(journal.reserve(reservation)).rejects.toThrow(
        'EMAIL_DRAFT_JOURNAL_SCOPE_MISMATCH',
      );
      await expect(journal.reserve({ ...reservation, userId: 'user-b' })).resolves.toEqual({
        status: 'conflict',
      });
    });
  });

  it('retains scoped attachment identities for the final authorization fence', async () => {
    const binding = { fileId: 'file-a', version: 'version-a', sha256: 'b'.repeat(64), size: 12 };
    await asOwner(async () => {
      expect(await journal.reserve(reservation, [binding])).toEqual({ status: 'acquired' });
      expect(await journal.readPendingFileBindings(reservation)).toEqual([binding]);
      expect(
        await journal.readPendingFileBindings({ ...reservation, attemptId: 'other' }),
      ).toBeNull();
      expect(
        await journal.reserve({ ...reservation, attemptId: 'new' }, [
          { ...binding, version: 'other' },
        ]),
      ).toEqual({ status: 'conflict' });
      const db = mongoose.connection.db;
      if (!db) throw new Error('Test database is unavailable');
      const record = await db.collection('private_email_draft_journal').findOne({});
      expect(record?.fileBindings).toEqual([binding]);
      expect(JSON.stringify(record)).not.toContain('file contents');
      await journal.releaseBeforeDispatch(reservation);
      expect(await journal.readPendingFileBindings(reservation)).toBeNull();
    });
    await tenantStorage.run({ tenantId: reservation.tenantId, userId: 'other' }, async () => {
      await expect(journal.readPendingFileBindings(reservation)).rejects.toThrow(
        'EMAIL_DRAFT_JOURNAL_SCOPE_MISMATCH',
      );
    });
  });

  it('rejects invalid or duplicate attachment bindings before reserving', async () => {
    const binding = { fileId: 'file-a', version: 'version-a', sha256: 'b'.repeat(64), size: 12 };
    await asOwner(async () => {
      await expect(journal.reserve(reservation, [binding, binding])).rejects.toThrow(
        'EMAIL_DRAFT_FILE_BINDING_INVALID',
      );
      await expect(
        journal.reserve(reservation, [{ ...binding, sha256: 'invalid' }]),
      ).rejects.toThrow('EMAIL_DRAFT_FILE_BINDING_INVALID');
      expect(await journal.readPendingFileBindings(reservation)).toBeNull();
    });
  });

  it('refuses grant consumption if attachment bindings change after being read', async () => {
    const binding = { fileId: 'file-a', version: 'version-a', sha256: 'b'.repeat(64), size: 12 };
    const grant = {
      ticketHash: 'a'.repeat(64),
      mimeHash: 'b'.repeat(64),
      sessionHash: 'c'.repeat(64),
      expiresAt: new Date(Date.now() + 60_000),
    };
    await asOwner(async () => {
      await journal.reserve(reservation, [binding]);
      await journal.armDispatch(reservation, grant);
      const read = await journal.readPendingFileBindings(reservation);
      if (!read) throw new Error('Expected pending file bindings');
      const db = mongoose.connection.db;
      if (!db) throw new Error('Test database is unavailable');
      await db
        .collection('private_email_draft_journal')
        .updateOne({}, { $set: { 'fileBindings.0.version': 'changed' } });
      expect(await journal.consumeDispatch(reservation, grant, read)).toBe(false);
    });
  });

  it('rejects late updates from an attempt released before dispatch', async () => {
    await asOwner(async () => {
      await journal.reserve(reservation);
      await journal.releaseBeforeDispatch(reservation);
      const next = { ...reservation, attemptId: 'attempt-b' };
      await expect(journal.reserve(next)).resolves.toEqual({ status: 'acquired' });
      await expect(journal.complete(reservation, receipt)).rejects.toThrow(
        'EMAIL_DRAFT_JOURNAL_CONFLICT',
      );
      await expect(journal.releaseBeforeDispatch(reservation)).rejects.toThrow(
        'EMAIL_DRAFT_JOURNAL_CONFLICT',
      );
      await dispatch(next);
      await journal.complete(next, receipt);
    });
  });

  it('consumes a grant once, binds it to the message and session, and blocks release after dispatch', async () => {
    const grant = {
      ticketHash: 'a'.repeat(64),
      mimeHash: 'b'.repeat(64),
      sessionHash: 'c'.repeat(64),
      expiresAt: new Date(Date.now() + 60_000),
    };
    await asOwner(async () => {
      await journal.reserve(reservation);
      await expect(journal.complete(reservation, receipt)).rejects.toThrow(
        'EMAIL_DRAFT_JOURNAL_CONFLICT',
      );
      await journal.armDispatch(reservation, grant);
      const db = mongoose.connection.db;
      if (!db) throw new Error('Test database is unavailable');
      const armed = await db.collection('private_email_draft_journal').findOne({});
      expect(JSON.stringify(armed)).not.toContain(reservation.sessionId);
      expect(armed).not.toHaveProperty('sessionId');
      await expect(journal.complete(reservation, receipt)).rejects.toThrow(
        'EMAIL_DRAFT_JOURNAL_CONFLICT',
      );
      await expect(
        journal.consumeDispatch(reservation, { ...grant, mimeHash: 'd'.repeat(64) }),
      ).resolves.toBe(false);
      await expect(
        journal.consumeDispatch(reservation, { ...grant, sessionHash: 'e'.repeat(64) }),
      ).resolves.toBe(false);
      const results = await Promise.all([
        journal.consumeDispatch(reservation, grant),
        journal.consumeDispatch(reservation, grant),
      ]);
      expect(results.sort()).toEqual([false, true]);
      await expect(journal.armDispatch(reservation, grant)).rejects.toThrow(
        'EMAIL_DRAFT_JOURNAL_CONFLICT',
      );
      await expect(journal.releaseBeforeDispatch(reservation)).rejects.toThrow(
        'EMAIL_DRAFT_JOURNAL_CONFLICT',
      );
      await expect(journal.reserve({ ...reservation, attemptId: 'another' })).resolves.toEqual({
        status: 'pending',
      });
      await journal.complete(reservation, receipt);
    });
  });

  it('rejects expired or invalid grants and another user cannot consume one', async () => {
    const grant = {
      ticketHash: 'a'.repeat(64),
      mimeHash: 'b'.repeat(64),
      sessionHash: 'c'.repeat(64),
      expiresAt: new Date(Date.now() + 60_000),
    };
    await asOwner(async () => {
      await journal.reserve(reservation);
      await expect(
        journal.armDispatch(reservation, { ...grant, expiresAt: new Date(0) }),
      ).rejects.toThrow('EMAIL_DRAFT_GRANT_INVALID');
      await expect(
        journal.armDispatch(reservation, { ...grant, ticketHash: 'bad' }),
      ).rejects.toThrow('EMAIL_DRAFT_GRANT_INVALID');
      await journal.armDispatch(reservation, grant);
    });
    await tenantStorage.run({ tenantId: reservation.tenantId, userId: 'user-b' }, async () => {
      await expect(journal.consumeDispatch(reservation, grant)).rejects.toThrow(
        'EMAIL_DRAFT_JOURNAL_SCOPE_MISMATCH',
      );
    });
    await asOwner(async () => {
      await expect(
        journal.consumeDispatch(reservation, { ...grant, expiresAt: new Date(0) }),
      ).resolves.toBe(false);
      await expect(journal.consumeDispatch(reservation, grant)).resolves.toBe(true);
    });
  });

  it('rejects a grant that expired after issuance', async () => {
    const grant = {
      ticketHash: 'a'.repeat(64),
      mimeHash: 'b'.repeat(64),
      sessionHash: 'c'.repeat(64),
      expiresAt: new Date(Date.now() + 200),
    };
    await asOwner(async () => {
      await journal.reserve(reservation);
      await journal.armDispatch(reservation, grant);
      await new Promise((resolve) => setTimeout(resolve, 250));
      await expect(journal.consumeDispatch(reservation, grant)).resolves.toBe(false);
    });
  });

  it('checks expiry at database execution even when the request is delayed', async () => {
    const grant = {
      ticketHash: 'a'.repeat(64),
      mimeHash: 'b'.repeat(64),
      sessionHash: 'c'.repeat(64),
      expiresAt: new Date(Date.now() + 200),
    };
    await asOwner(async () => {
      await journal.reserve(reservation);
      await journal.armDispatch(reservation, grant);
      const db = mongoose.connection.db;
      if (!db) throw new Error('Test database is unavailable');
      const collection = db.collection('private_email_draft_journal');
      const update = collection.updateOne.bind(collection);
      const delay = jest.spyOn(collection, 'updateOne').mockImplementation(async (...args) => {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return update(...args);
      });
      const useCollection = jest.spyOn(db, 'collection').mockReturnValue(collection);
      try {
        await expect(journal.consumeDispatch(reservation, grant)).resolves.toBe(false);
      } finally {
        useCollection.mockRestore();
        delay.mockRestore();
      }
    });
  });

  it('refuses to reuse or mutate a legacy record', async () => {
    await asOwner(async () => {
      const db = mongoose.connection.db;
      if (!db) throw new Error('Test database is unavailable');
      await db.command({
        insert: 'private_email_draft_journal',
        documents: [
          {
            ...reservation,
            _id: JSON.stringify([
              reservation.tenantId,
              reservation.mailboxId,
              reservation.operationId,
            ]),
            state: 'pending',
          },
        ],
      });
      await expect(journal.reserve({ ...reservation, attemptId: 'other' })).resolves.toEqual({
        status: 'conflict',
      });
      await expect(journal.complete(reservation, receipt)).rejects.toThrow(
        'EMAIL_DRAFT_JOURNAL_CONFLICT',
      );
      await expect(journal.releaseBeforeDispatch(reservation)).rejects.toThrow(
        'EMAIL_DRAFT_JOURNAL_CONFLICT',
      );
    });
  });
});
