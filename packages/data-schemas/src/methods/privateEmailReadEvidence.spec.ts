import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { PrivateEmailReadEvidenceBinding } from './privateEmailReadEvidence';
import { createPrivateEmailReadEvidence } from './privateEmailReadEvidence';
import { tenantStorage } from '~/config/tenantContext';

const binding = {
  tenantId: 'tenant',
  userId: 'user',
  runId: 'run',
  conversationId: 'chat',
  nativeDataScope: { kind: 'absent' as const },
  sessionId: 'a'.repeat(64),
  projectId: 'project',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  workId: 'work',
  operationId: 'operation',
  attemptId: 'attempt',
  toolCallId: 'call',
  argumentsDigest: 'b'.repeat(64),
  operation: 'search' as const,
};
const page = { folder: 'INBOX', uidValidity: '12', uids: [], responseSha256: 'd'.repeat(64) };
const owner = <T>(fn: () => Promise<T>) => tenantStorage.run(binding, fn);

describe('private Email read evidence', () => {
  let mongo: MongoMemoryServer;
  const authorizeRead = jest.fn<Promise<boolean>, [Readonly<PrivateEmailReadEvidenceBinding>]>();
  let store: ReturnType<typeof createPrivateEmailReadEvidence>;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    store = createPrivateEmailReadEvidence(mongoose.connection, authorizeRead);
  });

  beforeEach(async () => {
    authorizeRead.mockReset().mockResolvedValue(true);
    await mongoose.connection.db!.collection('private_email_read_evidence').deleteMany({});
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  it('records an empty page and makes concurrent equivalent writes idempotent', async () => {
    await owner(async () => {
      const refs = await Promise.all([
        store.recordOutcome(binding, page),
        store.recordOutcome(binding, page),
      ]);
      expect(refs[0]).toMatch(/^private-email-read:v1:/);
      expect(refs[1]).toBe(refs[0]);
      await expect(store.readOutcome(binding, refs[0]!)).resolves.toEqual(page);
      await expect(
        store.recordOutcome(binding, { ...page, responseSha256: 'e'.repeat(64) }),
      ).rejects.toThrow('EMAIL_READ_EVIDENCE_CONFLICT');
      await expect(
        store.recordOutcome(binding, { ...page, responseSha256: 'tampered' }),
      ).rejects.toThrow('EMAIL_READ_EVIDENCE_OUTCOME_INVALID');
      await expect(store.recordOutcome(binding, { ...page, uids: ['1'] })).rejects.toThrow(
        'EMAIL_READ_EVIDENCE_CONFLICT',
      );
    });
  });

  it('rejects mismatched bindings and revocation after the database read', async () => {
    await owner(async () => {
      const ref = (await store.recordOutcome(binding, { ...page, uids: ['1', '2'] }))!;
      for (const changed of [
        { tenantId: 'other' },
        { sessionId: 'c'.repeat(64) },
        { mailboxRevision: 2 },
        { toolCallId: 'other' },
        { argumentsDigest: 'c'.repeat(64) },
        { projectId: null },
      ]) {
        await expect(store.readOutcome({ ...binding, ...changed }, ref)).resolves.toBeNull();
      }
      authorizeRead.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await expect(store.readOutcome(binding, ref)).resolves.toBeNull();
      authorizeRead.mockResolvedValue(false);
      await expect(store.readOutcome(binding, ref)).resolves.toBeNull();
    });
  });

  it('rejects an empty read result and response payload fields', async () => {
    await owner(async () => {
      await expect(store.recordOutcome({ ...binding, operation: 'read' }, page)).rejects.toThrow(
        'EMAIL_READ_EVIDENCE_OUTCOME_INVALID',
      );
      const payload = { ...page, body: 'not evidence' };
      await expect(store.recordOutcome(binding, payload)).rejects.toThrow(
        'EMAIL_READ_EVIDENCE_OUTCOME_INVALID',
      );
    });
  });
  it('only resolves separate completion refs for the same persisted outcome and authorized attempt', async () => {
    await owner(async () => {
      const outcomeRef = (await store.recordOutcome(binding, page))!;
      await expect(store.resolveRawCompletion(binding, outcomeRef)).resolves.toBeNull();
      await expect(
        store.recordRawCompletion({ ...binding, attemptId: 'other' }, outcomeRef),
      ).resolves.toBeNull();
      const refs = await Promise.all([
        store.recordRawCompletion(binding, outcomeRef),
        store.recordRawCompletion(binding, outcomeRef),
      ]);
      expect(refs[0]).toMatch(/^private-email-read-raw:v1:/);
      expect(refs[1]).toBe(refs[0]);
      await expect(store.resolveRawCompletion(binding, refs[0]!)).resolves.toEqual({
        outcomeEvidenceRef: outcomeRef,
      });
      await expect(
        store.resolveRawCompletion({ ...binding, toolCallId: 'other' }, refs[0]!),
      ).resolves.toBeNull();
      authorizeRead.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await expect(store.resolveRawCompletion(binding, refs[0]!)).resolves.toBeNull();
    });
  });
});
