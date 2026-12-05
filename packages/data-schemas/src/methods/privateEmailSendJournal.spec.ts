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
      expect([...result].sort()).toEqual(['acquired', 'pending']);
      const winner = attempts[result.indexOf('acquired')];
      const dispatches = await Promise.allSettled([
        journal.markDispatch(winner),
        journal.markDispatch(winner),
      ]);
      expect(dispatches.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      expect(dispatches.filter((result) => result.status === 'rejected')).toHaveLength(1);
      const sentCopy = { folder: 'Sent', uid: '42', uidValidity: '12' };
      await journal.complete(winner, sentCopy);
      const retry = { ...scope, attemptId: 'retry' };
      await expect(journal.reserve(retry)).resolves.toBe('sent');
      await expect(journal.readSentEvidence(retry)).resolves.toEqual({
        attemptId: winner.attemptId,
        sentCopy,
      });
      for (const changes of [
        { projectId: 'another-project' },
        { sessionId: 'c'.repeat(64) },
        { mailboxRevision: 2 },
        { digest: 'd'.repeat(64) },
      ]) {
        await expect(journal.readSentEvidence({ ...retry, ...changes })).resolves.toBeNull();
      }
      const db = mongoose.connection.db;
      if (!db) throw new Error('Test database unavailable');
      const stored = await db.collection('private_email_send_journal').findOne({});
      expect(JSON.stringify(stored)).not.toContain(scope.sessionId);
    });
  });

  it('binds a confirmed absent chat folder distinctly from a named folder', async () => {
    await owner(async () => {
      const reservation = { ...scope, projectId: null };
      await expect(journal.reserve(reservation)).resolves.toBe('acquired');
      await expect(journal.lookup(scope)).resolves.toBe('conflict');
      await journal.markDispatch(reservation);
      await journal.complete(reservation);
      await expect(journal.reserve({ ...reservation, attemptId: 'retry' })).resolves.toBe('sent');
    });
  });

  it('persists only completed draft references for the owner and exact chat', async () => {
    const key = 'c'.repeat(64);
    const sent = { folder: 'Sent', uid: '7', uidValidity: '8' };
    const receiptScope = {
      tenantId: scope.tenantId,
      userId: scope.userId,
      projectId: scope.projectId,
      conversationId: scope.conversationId,
      mailboxId: scope.mailboxId,
      mailboxRevision: scope.mailboxRevision,
    };
    await owner(async () => {
      expect(journal.listDraftSent).toBeDefined();
      if (!journal.listDraftSent) throw new Error('Receipt lookup unavailable');
      await journal.reserve(scope);
      await journal.markDispatch(scope, 'sealed', key);
      expect(await journal.listDraftSent(receiptScope, key)).toEqual([]);
      await journal.complete(scope, sent);
      expect(await journal.listDraftSent(receiptScope, key)).toEqual([sent]);
      expect(
        await journal.listDraftSent({ ...receiptScope, conversationId: 'other' }, key),
      ).toEqual([]);
      expect(await journal.listDraftSent(receiptScope, 'd'.repeat(64))).toEqual([]);
      await expect(
        journal.listDraftSent({ ...receiptScope, userId: 'other' }, key),
      ).rejects.toThrow('EMAIL_SEND_JOURNAL_SCOPE_MISMATCH');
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
      await expect(journal.lookup(scope)).resolves.toBe('pending');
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
      expect(await journal.reserve(scope)).toBe('acquired');
      await journal.markDispatch(scope);
      await expect(journal.reserve({ ...scope, attemptId: 'retry' })).resolves.toBe('pending');
      await expect(journal.releaseBeforeDispatch(scope)).rejects.toThrow(
        'EMAIL_SEND_JOURNAL_CONFLICT',
      );
      await expect(journal.reserve({ ...scope, digest: 'c'.repeat(64) })).resolves.toBe('conflict');
    });
    await tenantStorage.run({ tenantId: scope.tenantId, userId: 'other' }, async () => {
      await expect(journal.reserve(scope)).rejects.toThrow('EMAIL_SEND_JOURNAL_SCOPE_MISMATCH');
      await expect(journal.reserve({ ...scope, userId: 'other' })).resolves.toBe('conflict');
    });
  });

  it('retains the content binding after a pre-dispatch release', async () => {
    await owner(async () => {
      expect(await journal.reserve(scope)).toBe('acquired');
      await journal.releaseBeforeDispatch(scope);
      expect(await journal.lookup({ ...scope, digest: 'c'.repeat(64) })).toBe('conflict');
      expect(await journal.reserve({ ...scope, digest: 'c'.repeat(64) })).toBe('conflict');
      const attempts = [
        { ...scope, attemptId: 'retry-a' },
        { ...scope, attemptId: 'retry-b' },
      ];
      const results = await Promise.all(attempts.map((attempt) => journal.reserve(attempt)));
      expect([...results].sort()).toEqual(['acquired', 'pending']);
    });
  });

  it('keeps released attempt evidence immutable across retries and scopes its readback', async () => {
    await owner(async () => {
      const first = { ...scope, attemptId: 'attempt-first' };
      const second = { ...scope, attemptId: 'attempt-second' };
      const third = { ...scope, attemptId: 'attempt-third' };

      await expect(journal.reserve(first)).resolves.toBe('acquired');
      await journal.releaseBeforeDispatch(first);
      await expect(journal.readAttemptEvidence(first)).resolves.toEqual({
        operationId: scope.operationId,
        attemptId: first.attemptId,
        state: 'released',
      });

      await expect(journal.reserve(second)).resolves.toBe('acquired');
      await expect(journal.readAttemptEvidence(first)).resolves.toEqual({
        operationId: scope.operationId,
        attemptId: first.attemptId,
        state: 'released',
      });
      await journal.releaseBeforeDispatch(second);
      await expect(journal.reserve(third)).resolves.toBe('acquired');
      await expect(journal.readAttemptEvidence(second)).resolves.toEqual({
        operationId: scope.operationId,
        attemptId: second.attemptId,
        state: 'released',
      });

      // A persisted attempt identity is never admitted again, even after a later release.
      await journal.releaseBeforeDispatch(third);
      await expect(journal.reserve(first)).resolves.toBe('conflict');
      await tenantStorage.run({ tenantId: scope.tenantId, userId: 'other' }, async () => {
        await expect(
          journal.readAttemptEvidence({ ...first, userId: 'other' }),
        ).resolves.toBeNull();
      });
    });
  });

  it('binds distinct Hub IDs to the native send journal and resolves minimal scoped evidence', async () => {
    const hubBinding = {
      operationId: 'hub-operation-1',
      attemptId: 'hub-attempt-1',
      toolCallId: 'sdk-call-1',
    };
    const reservation = { ...scope, workSessionBinding: hubBinding };
    await owner(async () => {
      await expect(journal.reserve(reservation)).resolves.toBe('acquired');
      const evidenceRef = await journal.bindWorkSessionAttempt(reservation, scope.attemptId);
      expect(evidenceRef).toMatch(/^private-email-send:v1:[0-9a-f-]{36}$/);
      await expect(journal.bindWorkSessionAttempt(reservation, scope.attemptId)).resolves.toBe(
        evidenceRef,
      );
      await expect(
        journal.resolveWorkSessionEvidence({
          tenantId: scope.tenantId,
          userId: scope.userId,
          sessionId: scope.sessionId,
          projectId: scope.projectId,
          conversationId: scope.conversationId,
          mailboxId: scope.mailboxId,
          mailboxRevision: scope.mailboxRevision,
          ...hubBinding,
        }),
      ).resolves.toMatchObject({
        ...hubBinding,
        nativeOperationId: scope.operationId,
        nativeAttemptId: scope.attemptId,
        evidenceRef,
        state: 'reserved',
      });
      const evidenceScope = {
        tenantId: scope.tenantId,
        userId: scope.userId,
        sessionId: scope.sessionId,
        projectId: scope.projectId,
        conversationId: scope.conversationId,
        mailboxId: scope.mailboxId,
        mailboxRevision: scope.mailboxRevision,
        ...hubBinding,
        nativeAttemptId: scope.attemptId,
        evidenceRef: evidenceRef!,
      };
      await expect(journal.readWorkSessionEvidence(evidenceScope)).resolves.toEqual({
        ...hubBinding,
        nativeOperationId: scope.operationId,
        nativeAttemptId: scope.attemptId,
        state: 'reserved',
      });
      await journal.markDispatch(reservation);
      await journal.complete(reservation);
      await expect(journal.readWorkSessionEvidence(evidenceScope)).resolves.toMatchObject({
        operationId: hubBinding.operationId,
        attemptId: hubBinding.attemptId,
        nativeOperationId: scope.operationId,
        state: 'sent',
      });
      const db = mongoose.connection.db;
      if (!db) throw new Error('Test database unavailable');
      const stored = await db.collection('private_email_send_journal').findOne({});
      expect(JSON.stringify(stored)).not.toContain(scope.sessionId);
      expect(stored?.workSessionBindings).toEqual([
        { ...hubBinding, nativeAttemptId: scope.attemptId, evidenceRef },
      ]);
    });
  });

  it('keeps a released Hub attempt resolvable after the native HMAC operation advances', async () => {
    const firstBinding = {
      operationId: 'hub-operation-1',
      attemptId: 'hub-attempt-first',
      toolCallId: 'sdk-call-1',
    };
    const first = {
      ...scope,
      attemptId: firstBinding.attemptId,
      workSessionBinding: firstBinding,
    };
    await owner(async () => {
      await expect(journal.reserve(first)).resolves.toBe('acquired');
      const evidenceRef = await journal.bindWorkSessionAttempt(first, first.attemptId);
      await journal.releaseBeforeDispatch(first);
      const secondBinding = {
        operationId: 'hub-operation-2',
        attemptId: 'hub-attempt-second',
        toolCallId: 'sdk-call-2',
      };
      const second = {
        ...scope,
        attemptId: secondBinding.attemptId,
        workSessionBinding: secondBinding,
      };
      await expect(journal.reserve(second)).resolves.toBe('acquired');
      await expect(journal.bindWorkSessionAttempt(second, second.attemptId)).resolves.toMatch(
        /^private-email-send:v1:[0-9a-f-]{36}$/,
      );
      await expect(
        journal.readWorkSessionEvidence({
          tenantId: scope.tenantId,
          userId: scope.userId,
          sessionId: scope.sessionId,
          projectId: scope.projectId,
          conversationId: scope.conversationId,
          mailboxId: scope.mailboxId,
          mailboxRevision: scope.mailboxRevision,
          ...firstBinding,
          nativeAttemptId: first.attemptId,
          evidenceRef: evidenceRef!,
        }),
      ).resolves.toMatchObject({
        operationId: firstBinding.operationId,
        attemptId: firstBinding.attemptId,
        state: 'released',
      });
    });
  });

  it('rejects Hub attempt remapping and hides source evidence across tenant or session scope', async () => {
    const binding = {
      operationId: 'hub-operation-1',
      attemptId: 'hub-attempt-1',
      toolCallId: 'sdk-call-1',
    };
    const reservation = { ...scope, workSessionBinding: binding };
    await owner(async () => {
      await expect(journal.reserve(reservation)).resolves.toBe('acquired');
      const evidenceRef = await journal.bindWorkSessionAttempt(reservation, scope.attemptId);
      await expect(
        journal.bindWorkSessionAttempt(
          {
            ...reservation,
            workSessionBinding: { ...binding, toolCallId: 'sdk-call-other' },
          },
          scope.attemptId,
        ),
      ).resolves.toBeNull();
      const otherNativeReservation = {
        ...scope,
        operationId: 'native-operation-other',
        attemptId: 'native-attempt-other',
        digest: 'd'.repeat(64),
        workSessionBinding: binding,
      };
      await expect(journal.reserve(otherNativeReservation)).resolves.toBe('acquired');
      await expect(
        journal.bindWorkSessionAttempt(otherNativeReservation, otherNativeReservation.attemptId),
      ).resolves.toBeNull();
      const evidenceScope = {
        tenantId: scope.tenantId,
        userId: scope.userId,
        sessionId: scope.sessionId,
        projectId: scope.projectId,
        conversationId: scope.conversationId,
        mailboxId: scope.mailboxId,
        mailboxRevision: scope.mailboxRevision,
        ...binding,
        nativeAttemptId: scope.attemptId,
        evidenceRef: evidenceRef!,
      };
      await expect(
        journal.readWorkSessionEvidence({ ...evidenceScope, sessionId: 'c'.repeat(64) }),
      ).resolves.toBeNull();
    });
    await tenantStorage.run({ tenantId: 'other-tenant', userId: 'other-user' }, async () => {
      await expect(
        journal.readWorkSessionEvidence({
          tenantId: 'other-tenant',
          userId: 'other-user',
          sessionId: 'c'.repeat(64),
          projectId: scope.projectId,
          conversationId: scope.conversationId,
          mailboxId: scope.mailboxId,
          mailboxRevision: scope.mailboxRevision,
          ...binding,
          nativeAttemptId: scope.attemptId,
          evidenceRef: 'private-email-send:v1:00000000-0000-4000-8000-000000000000',
        }),
      ).resolves.toBeNull();
    });
  });

  it('persists a distinct raw receipt only for the exact accepted Hub attempt', async () => {
    await owner(async () => {
      const binding = { operationId: 'hub-op', attemptId: 'hub-attempt', toolCallId: 'sdk-call' };
      const workScope = { workId: 'work', argumentsDigest: 'd'.repeat(64) };
      const reservation = { ...scope, workSessionBinding: { ...binding, workScope } };
      await journal.reserve(reservation);
      const evidenceRef = await journal.bindWorkSessionAttempt(reservation, scope.attemptId);
      if (!evidenceRef) throw new Error('Expected the persisted outcome reference');
      const rawScope = {
        ...scope,
        ...binding,
        nativeAttemptId: scope.attemptId,
        evidenceRef,
        ...workScope,
      };
      await journal.markDispatch(reservation);
      await expect(journal.recordWorkSessionRawCompletion(rawScope)).resolves.toBeNull();
      await journal.complete(reservation);
      await expect(
        journal.recordWorkSessionRawCompletion({ ...rawScope, workId: 'wrong-work' }),
      ).resolves.toBeNull();
      const rawRef = await journal.recordWorkSessionRawCompletion(rawScope);
      if (!rawRef) throw new Error('Expected the persisted raw reference');
      expect(rawRef).not.toBe(evidenceRef);
      await expect(journal.recordWorkSessionRawCompletion(rawScope)).resolves.toBe(rawRef);
      await expect(journal.readWorkSessionRawCompletion(rawScope, rawRef)).resolves.toBe(true);
      await expect(journal.readWorkSessionRawCompletion(rawScope, evidenceRef)).resolves.toBe(
        false,
      );
      for (const mismatch of [
        { attemptId: 'other-attempt' },
        { toolCallId: 'other-call' },
        { mailboxRevision: scope.mailboxRevision + 1 },
        { sessionId: 'e'.repeat(64) },
        { workId: 'other-work' },
        { argumentsDigest: 'f'.repeat(64) },
      ]) {
        await expect(
          journal.readWorkSessionRawCompletion({ ...rawScope, ...mismatch }, rawRef),
        ).resolves.toBe(false);
        await expect(
          journal.recordWorkSessionRawCompletion({ ...rawScope, ...mismatch }),
        ).resolves.toBeNull();
      }
    });
  });

  it('records pre-provider cancellation as a released attempt without consuming the grant', async () => {
    await owner(async () => {
      await expect(journal.reserve(scope)).resolves.toBe('acquired');
      await journal.markDispatch(scope);
      await journal.cancelBeforeProviderCall(scope);
      await expect(journal.readAttemptEvidence(scope)).resolves.toEqual({
        operationId: scope.operationId,
        attemptId: scope.attemptId,
        state: 'released',
      });
      await expect(journal.reserve({ ...scope, attemptId: 'retry-after-cancel' })).resolves.toBe(
        'acquired',
      );
    });
  });

  it('fails closed when an operation reaches the released-attempt history limit', async () => {
    await owner(async () => {
      await expect(journal.reserve(scope)).resolves.toBe('acquired');
      await journal.releaseBeforeDispatch(scope);
      const db = mongoose.connection.db;
      if (!db) throw new Error('Test database unavailable');
      await db
        .collection<{
          _id: string;
          attemptHistory?: Array<{ attemptId: string; state: 'released' }>;
        }>('private_email_send_journal')
        .updateOne(
          { _id: JSON.stringify([scope.tenantId, scope.mailboxId, scope.operationId]) },
          {
            $set: {
              attemptHistory: Array.from({ length: 256 }, (_, index) => ({
                attemptId: `previous-${index}`,
                state: 'released',
              })),
            },
          },
        );
      await expect(journal.reserve({ ...scope, attemptId: 'next-attempt' })).rejects.toThrow(
        'EMAIL_SEND_ATTEMPT_HISTORY_LIMIT',
      );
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
