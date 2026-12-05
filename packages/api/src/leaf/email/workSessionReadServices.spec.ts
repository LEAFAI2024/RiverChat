import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createPrivateEmailReadEvidence, tenantStorage } from '@librechat/data-schemas';
import type { PrivateEmailAssistantPort } from './assistantTools';
import { createPrivateEmailWorkSessionReadServices } from './workSessionReadServices';
import { privateEmailCapabilityModule } from './workSessionModule';

it('persists a structured native search result and requires current mailbox authority on readback', async () => {
  const mongo = await MongoMemoryServer.create();
  const connection = await mongoose.createConnection(mongo.getUri()).asPromise();
  try {
    const scope = {
      tenantId: 'tenant',
      userId: 'user',
      conversationId: 'conversation',
      runId: 'run',
      nativeDataScope: { kind: 'absent' as const },
    };
    const actor = { ...scope, sessionId: 'a'.repeat(64), projectId: null, surface: 'ai' as const };
    const events: string[] = [];
    const message = {
      uid: '1',
      subject: 'test',
      from: '',
      to: '',
      cc: '',
      date: '',
      size: 0,
      flags: [],
    };
    const authorizeRead = jest.fn(async () => undefined);
    const read = jest.fn<
      ReturnType<PrivateEmailAssistantPort['read']>,
      Parameters<PrivateEmailAssistantPort['read']>
    >(async (_actor, _mailbox, input) => {
      events.push('native');
      return {
        ok: true as const,
        source: {
          classification: 'private_personal' as const,
          tenantId: scope.tenantId,
          ownerUserId: scope.userId,
          mailboxId: 'mailbox',
          mailboxRevision: 1,
        },
        value:
          input.operation === 'read_many'
            ? {
                messages: [
                  {
                    message,
                    body: '',
                    bodyTruncated: false,
                    bodyUnavailable: false,
                    attachments: [],
                    attachmentsTruncated: false,
                  },
                ],
                uidValidity: '42',
              }
            : { messages: [message], uidValidity: '42', nextCursor: null, truncated: false },
      };
    });
    const resolveMailboxRevision = jest.fn(async (): Promise<number | null> => 1);
    const services = createPrivateEmailWorkSessionReadServices({
      scope,
      projectId: null,
      port: {
        authorizeRead,
        canUseContext: async () => true,
        protectConversation: async () => true,
        resolveContext: async () => ({ actor, mailboxId: 'mailbox' }),
        resolveMailboxRevision,
        read,
        maxResponseBytes: 4096,
      },
      createEvidence: (authorize) => createPrivateEmailReadEvidence(connection, authorize),
    });
    await tenantStorage.run(scope, async () => {
      const execution = {
        scope,
        workId: 'work',
        operationId: 'operation',
        attemptId: 'attempt',
        toolCallId: 'call',
        argumentsDigest: 'b'.repeat(64),
        input: { folder: 'INBOX', query: 'example' },
        beforeDispatch: async () => {
          events.push('fence');
        },
      };
      const [searchDescriptor, readDescriptor] = privateEmailCapabilityModule.operations;
      const enrollment = {
        scope,
        agentIds: ['agent'],
        descriptors: [
          { descriptor: searchDescriptor.descriptor, registrationVersion: 1 },
          { descriptor: { ...readDescriptor.descriptor, revision: '3' }, registrationVersion: 1 },
        ],
      };
      await expect(services.emailReadAclAuthority.resolve(enrollment)).resolves.toMatchObject({
        ok: true,
      });
      await expect(
        services.emailReadAclAuthority.resolve({
          ...enrollment,
          scope: { ...scope, userId: 'other' },
        }),
      ).resolves.toMatchObject({ ok: false });
      authorizeRead.mockRejectedValueOnce(new Error('EMAIL_ACCESS_DENIED'));
      await expect(services.emailReadAclAuthority.resolve(enrollment)).resolves.toMatchObject({
        ok: false,
      });
      expect(read).not.toHaveBeenCalled();
      const deniedDispatch = jest.fn(async () => {
        throw new Error('CAPABILITY_DISPATCH_DENIED');
      });
      await expect(
        services.search.execute({ ...execution, beforeDispatch: deniedDispatch }),
      ).rejects.toThrow('CAPABILITY_DISPATCH_DENIED');
      expect(deniedDispatch).toHaveBeenCalledTimes(1);
      expect(read).not.toHaveBeenCalled();
      const result = await services.search.execute(execution);
      expect(events).toEqual(['fence', 'native']);
      const raw = await services.evidence.recordRawCompletion(
        result.binding,
        result.outcomeEvidenceRef,
      );
      expect(raw).toMatch(/^private-email-read-raw:v1:/);
      expect(raw).not.toBe(result.outcomeEvidenceRef);
      const proof = {
        scope: {
          ...scope,
          work: { reference: { sourceRef: 'email', referenceId: 'work' }, revision: '1' },
        },
        operation: {
          operationId: execution.operationId,
          stepReferenceId: 'step',
          descriptor: searchDescriptor.descriptor,
          nativeRetry: { kind: 'unsupported' as const },
        },
        attempt: {
          requestId: 'request',
          runId: scope.runId,
          registrationVersion: 1,
          dispatched: true,
          rawCompletion: { state: 'pending' as const },
          operationId: execution.operationId,
          attemptId: execution.attemptId,
          toolCallId: execution.toolCallId,
          argumentsDigest: execution.argumentsDigest,
        },
        authorityRef: 'authority',
        evidenceRef: result.outcomeEvidenceRef,
      };
      await expect(services.evidenceAuthority.resolveOutcome(proof)).resolves.toMatchObject({
        ok: true,
        value: { disposition: { status: 'succeeded', effect: 'none' } },
      });
      await expect(
        services.evidenceAuthority.resolveOutcome({
          ...proof,
          attempt: { ...proof.attempt, argumentsDigest: 'c'.repeat(64) },
        }),
      ).resolves.toMatchObject({ ok: false });
      await expect(services.evidenceAuthority.resolveRawCompletion(proof)).resolves.toMatchObject({
        ok: false,
      });
      await expect(
        services.evidenceAuthority.resolveRawCompletion({ ...proof, evidenceRef: raw! }),
      ).resolves.toMatchObject({ ok: true });
      const searchEvidence = await services.evidence.readOutcome(
        result.binding,
        result.outcomeEvidenceRef,
      );
      expect(searchEvidence).toEqual({
        folder: 'INBOX',
        uidValidity: '42',
        uids: ['1'],
        responseSha256: result.value.source.responseSha256,
      });
      if (!searchEvidence) throw new Error('Missing search evidence');
      const readExecution = {
        ...execution,
        operationId: 'batch-op',
        attemptId: 'batch-attempt',
        toolCallId: 'batch-call',
        input: {
          folder: searchEvidence.folder,
          uids: searchEvidence.uids,
          uidValidity: searchEvidence.uidValidity,
        },
      };
      authorizeRead.mockRejectedValueOnce(new Error('EMAIL_ACCESS_DENIED'));
      await expect(services.read.execute(readExecution)).rejects.toThrow('EMAIL_ACCESS_DENIED');
      expect(read).toHaveBeenCalledTimes(1);
      const batch = await services.read.execute(readExecution);
      expect(events).toEqual(['fence', 'native', 'fence', 'native']);
      expect(read).toHaveBeenLastCalledWith(actor, 'mailbox', {
        ...readExecution.input,
        operation: 'read_many',
      });
      await expect(
        services.evidence.readOutcome(batch.binding, batch.outcomeEvidenceRef),
      ).resolves.toEqual({
        ...searchEvidence,
        responseSha256: createHash('sha256').update(JSON.stringify(batch.value.data)).digest('hex'),
      });
      const tampered = structuredClone(batch.value.data);
      Object.assign(tampered, { uidValidity: '43' });
      const readback = await services.evidence.readOutcome(batch.binding, batch.outcomeEvidenceRef);
      expect(readback?.responseSha256).not.toBe(
        createHash('sha256').update(JSON.stringify(tampered)).digest('hex'),
      );
      authorizeRead.mockRejectedValueOnce(new Error('EMAIL_ACCESS_DENIED'));
      await expect(
        services.evidence.readOutcome(batch.binding, batch.outcomeEvidenceRef),
      ).rejects.toThrow('EMAIL_ACCESS_DENIED');
      resolveMailboxRevision.mockResolvedValue(2);
      await expect(
        services.evidence.resolveRawCompletion(result.binding, raw!),
      ).resolves.toBeNull();
      await expect(
        services.read.execute({ ...execution, input: { folder: 'INBOX', uid: '1' } }),
      ).rejects.toThrow('EMAIL_READ_EVIDENCE_INPUT_INVALID');
      resolveMailboxRevision.mockResolvedValue(1);
      const { evidenceRef: _evidenceRef, ...dispatch } = proof;
      const preDispatch = { ...dispatch, attempt: { ...dispatch.attempt, dispatched: false } };
      authorizeRead.mockClear();
      const grants = await Promise.all([
        services.executionAuthority.authorizeDispatch(preDispatch),
        services.executionAuthority.authorizeDispatch(preDispatch),
      ]);
      expect(grants[0]).toMatchObject({
        ok: true,
        value: {
          scope: proof.scope,
          operation: proof.operation,
          attemptId: proof.attempt.attemptId,
          argumentsDigest: proof.attempt.argumentsDigest,
          authorityRef: proof.authorityRef,
          authorizationRef: expect.stringMatching(/^private-email-dispatch:v1:/),
        },
      });
      expect(grants[1]).toMatchObject({ ok: false });
      expect(authorizeRead).toHaveBeenCalledTimes(1);
      if (!grants[0].ok) throw new Error('Missing authorization receipt');
      await expect(
        services.executionAuthority.authorizeDispatch({
          ...preDispatch,
          attempt: {
            ...preDispatch.attempt,
            attemptId: 'reuse',
            dispatchAuthorizationRef: grants[0].value.authorizationRef,
          },
        }),
      ).resolves.toMatchObject({ ok: false });
      await expect(
        services.executionAuthority.authorizeDispatch({
          ...preDispatch,
          scope: { ...preDispatch.scope, userId: 'other' },
        }),
      ).resolves.toMatchObject({ ok: false });
      const revoked = { ...preDispatch, attempt: { ...preDispatch.attempt, attemptId: 'revoked' } };
      await expect(
        services.search.execute({
          ...execution,
          attemptId: 'revoked',
          beforeDispatch: async () => {
            authorizeRead.mockRejectedValueOnce(new Error('EMAIL_ACCESS_DENIED'));
            const decision = await services.executionAuthority.authorizeDispatch(revoked);
            if (decision.ok) throw new Error('Unexpected authorization');
            throw new Error(decision.error.code);
          },
        }),
      ).rejects.toThrow('CAPABILITY_DISPATCH_DENIED');
      expect(read).toHaveBeenCalledTimes(2);
    });
  } finally {
    await connection.close();
    await mongo.stop();
  }
});
