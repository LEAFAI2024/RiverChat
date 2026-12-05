import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import { createPrivateEmailSendJournal, logger, tenantStorage } from '@librechat/data-schemas';
import type { ActionPolicy } from 'librechat-data-provider';
import type { PrivateEmailCrsInvocationContext } from './sendRisk';
import {
  createPrivateDraftGenerationVerifier,
  snapshotPrivateDraftInvocation,
} from './draftInvocation';
import { createPrivateEmailSendService as createPrivateEmailSendServiceImpl } from './sendService';
import { createPrivateEmailWorkSessionSendEvidenceAuthority } from './workSessionSendEvidence';
import { InMemoryEventTransport } from '../../stream/implementations/InMemoryEventTransport';
import { createPrivateEmailWorkSessionSendService } from './workSessionSendService';
import { InMemoryJobStore } from '../../stream/implementations/InMemoryJobStore';
import { digestActionApprovalArguments } from '../../actionGovernance/approval';
import { PrivateEmailSendInstructionInvalidError } from './sendPreflightError';
import { GenerationJobManagerClass } from '../../stream/GenerationJobManager';
import { privateEmailCapabilityModule } from './workSessionModule';
import { createPrivateEmailSendAuthority } from './sendAuthority';
import { createPrivateEmailSendIntentVault } from './sendIntent';
import { createPrivateEmailCrsAssessor } from './sendCrs';
import { buildPrivateEmailSendMime } from './sendMime';

const owner = { tenantId: 'tenant', userId: 'user' };
const session = 'a'.repeat(64);
const operation = {
  toolCall: { id: 'call-1' },
  configurable: { [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['response-1', 123]) },
};
const sendInstruction = (instructionMessageId: string, directUserAuthorization = false) => ({
  instructionMessageId,
  assistantMessageId: 'response-1',
  runEpoch: 123,
  nativeTenantId: null,
  directUserAuthorization,
});
const generation = {
  operationKey: Buffer.alloc(32, 9),
  verifyGeneration: async () => true,
  resolveUserInstruction: async () => sendInstruction('user-instruction-1'),
};
const content = {
  ...owner,
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  envelopeFrom: 'owner@example.test',
  envelopeRecipients: ['customer@example.test'],
  action: 'send',
  from: 'owner@example.test',
  to: ['customer@example.test'],
  cc: [],
  bcc: [],
  subject: 'Quotation',
  text: 'Synthetic quotation',
  attachments: [],
};
const scorePolicyDigest = (policy: ActionPolicy) =>
  digestActionApprovalArguments({
    scopeType: policy.scopeType,
    scopeId: policy.scopeId,
    humanReviewThreshold: policy.humanReviewThreshold,
    financialWeight: policy.financialWeight,
    factorWeights: policy.factorWeights,
    amountPoints: policy.amountPoints,
  });

const createPrivateEmailSendService = (
  dependencies: Parameters<typeof createPrivateEmailSendServiceImpl>[0],
) => {
  const resolveAssessment =
    dependencies.resolveAssessment ??
    (async ({ content: sendContent, invocation, assess, signal }) => {
      const snapshot = snapshotPrivateDraftInvocation(invocation);
      if (!snapshot) throw new Error('EMAIL_SEND_EXECUTION_CONTEXT_INVALID');
      let coordinates: unknown;
      try {
        coordinates = JSON.parse(snapshot.configurable[TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]);
      } catch {
        throw new Error('EMAIL_SEND_EXECUTION_CONTEXT_INVALID');
      }
      if (
        !Array.isArray(coordinates) ||
        coordinates.length !== 2 ||
        typeof coordinates[0] !== 'string' ||
        coordinates[0].length === 0 ||
        !Number.isSafeInteger(coordinates[1]) ||
        coordinates[1] <= 0
      )
        throw new Error('EMAIL_SEND_EXECUTION_CONTEXT_INVALID');
      const context: PrivateEmailCrsInvocationContext = {
        moduleCode: 'email',
        actionCode: 'crs_assess',
        capabilityId: 'rc.email.message.send',
        userId: sendContent.userId,
        tenantId: sendContent.tenantId,
        assistantMessageId: coordinates[0],
        runEpoch: coordinates[1],
        toolCallId: snapshot.toolCall.id,
      };
      return assess(context, signal);
    });
  return createPrivateEmailSendServiceImpl({ ...dependencies, resolveAssessment });
};

describe('private email send service candidate', () => {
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

  function retryService(
    send: Parameters<typeof createPrivateEmailSendService>[0]['send'],
    overrides: Partial<Parameters<typeof createPrivateEmailSendService>[0]> = {},
  ) {
    return createPrivateEmailSendService({
      ...generation,
      journal,
      send,
      authorize: async () => true,
      prepareMime: async (item, operationId) =>
        buildPrivateEmailSendMime(item, { operationId, files: [], maxBytes: 100_000 }),
      assess: async () => ({
        decision: 'auto_execute',
        policyVersion: 1,
        policyGroupId: '764',
        policyDigest: 'a'.repeat(64),
      }),
      hasApproval: async () => false,
      authorizeAndBegin: async (reservation) => {
        await journal.markDispatch(reservation);
        return true;
      },
      ...overrides,
    });
  }

  it('logs only the fixed rejection reason and stops before CRS or provider dispatch', async () => {
    const warning = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const provider = jest.fn();
    const service = retryService(provider, {
      resolveUserInstruction: async () => {
        throw new PrivateEmailSendInstructionInvalidError('action_turn_missing');
      },
    });

    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_INSTRUCTION_INVALID',
      });
    });

    expect(warning).toHaveBeenCalledWith(
      '[PrivateEmailSend] EMAIL_SEND_INSTRUCTION_INVALID reason=action_turn_missing',
    );
    expect(provider).not.toHaveBeenCalled();
    warning.mockRestore();
  });

  it('reports a missing trusted execution scope before scoring or dispatch', async () => {
    const send = jest.fn();
    const service = retryService(send);

    await tenantStorage.run(owner, async () => {
      await expect(
        service(content, session, { toolCall: { id: 'call-without-scope' } }),
      ).resolves.toEqual({ ok: false, code: 'EMAIL_SEND_EXECUTION_CONTEXT_INVALID' });
    });
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['accepted', 'denied', 'unknown'])(
    'binds the admitted attempt for %s',
    async (outcome) => {
      const provider = jest.fn();
      const binding = {
        operationId: 'hub-operation',
        attemptId: 'hub-attempt',
        toolCallId: operation.toolCall.id,
        workId: 'work',
        argumentsDigest: 'e'.repeat(64),
      };
      const coordinates = {
        ...owner,
        sessionId: session,
        projectId: content.projectId,
        conversationId: content.conversationId,
        mailboxId: content.mailboxId,
        mailboxRevision: content.mailboxRevision,
        ...binding,
      };
      const descriptor = privateEmailCapabilityModule.operations.find(
        (item) => item.descriptor.capabilityId === 'rc.email.message.send',
      )?.descriptor;
      if (!descriptor) throw new Error('Expected the send descriptor');
      const scope = {
        ...owner,
        conversationId: content.conversationId,
        runId: 'run',
        nativeDataScope: { kind: 'absent' as const },
      };
      const admission = {
        scope: {
          ...scope,
          work: { reference: { sourceRef: 'email', referenceId: binding.workId }, revision: '1' },
        },
        operation: {
          operationId: binding.operationId,
          stepReferenceId: 'step',
          descriptor,
          nativeRetry: { kind: 'unsupported' as const },
        },
        attempt: {
          ...binding,
          registrationVersion: 1,
          requestId: 'request',
          runId: scope.runId,
          dispatched: false,
          rawCompletion: { state: 'pending' as const },
        },
        authorityRef: 'authority',
      };
      let authorized = outcome !== 'denied';
      const verifier = createPrivateEmailWorkSessionSendEvidenceAuthority({
        scope,
        projectId: content.projectId,
        journal,
        resolveAuthorizedMailbox: async () => (authorized ? coordinates : null),
      });
      const beforeDispatch = jest.fn(async () => {
        expect(await journal.resolveWorkSessionEvidence(coordinates)).toMatchObject({
          state: 'dispatching',
          nativeAttemptId: binding.attemptId,
        });
        const permit = await verifier.authorizeDispatch(admission);
        expect(permit.ok).toBe(outcome !== 'denied');
        await expect(verifier.authorizeDispatch(admission)).resolves.toMatchObject({ ok: false });
        if (!permit.ok) throw new Error('CAPABILITY_DISPATCH_DENIED');
      });
      const service = retryService(async (_envelope, _mime, dispatch) => {
        await dispatch.beforeDispatch();
        provider();
        if (outcome === 'unknown') throw new Error('SMTP acknowledgement unavailable');
        return 'accepted';
      });

      await tenantStorage.run(owner, async () => {
        const result = await service(content, session, operation, undefined, false, undefined, {
          ...binding,
          beforeDispatch,
        });
        expect(result.ok).toBe(outcome === 'accepted');
        expect(beforeDispatch).toHaveBeenCalledTimes(1);
        expect(provider).toHaveBeenCalledTimes(outcome === 'denied' ? 0 : 1);
        expect(await journal.resolveWorkSessionEvidence(coordinates)).toMatchObject({
          state: { accepted: 'sent', denied: 'released', unknown: 'dispatching' }[outcome],
        });
        const nativeEvidence = await journal.resolveWorkSessionEvidence(coordinates);
        if (!nativeEvidence) throw new Error('Expected bound send evidence');
        const proof = {
          ...admission,
          attempt: { ...admission.attempt, dispatched: outcome !== 'denied' },
          evidenceRef: nativeEvidence.evidenceRef,
        };
        const verified = await verifier.resolveOutcome(proof);
        if (outcome === 'accepted') {
          expect(verified).toMatchObject({
            ok: true,
            value: { disposition: { status: 'succeeded', effect: 'accepted' } },
          });
          const rawRef = await journal.recordWorkSessionRawCompletion({
            ...coordinates,
            nativeAttemptId: nativeEvidence.nativeAttemptId,
            evidenceRef: nativeEvidence.evidenceRef,
          });
          if (!rawRef) throw new Error('Expected distinct raw evidence');
          await expect(
            verifier.resolveRawCompletion({ ...proof, evidenceRef: rawRef }),
          ).resolves.toMatchObject({ ok: true });
          await expect(verifier.resolveRawCompletion(proof)).resolves.toMatchObject({ ok: false });
        } else if (outcome === 'unknown') {
          expect(verified).toMatchObject({
            ok: true,
            value: { disposition: { status: 'uncertain', retry: 'reconcile_only' } },
          });
        } else {
          expect(verified).toMatchObject({ ok: false });
        }
        await expect(
          verifier.resolveOutcome({
            ...proof,
            attempt: { ...proof.attempt, argumentsDigest: 'f'.repeat(64) },
          }),
        ).resolves.toMatchObject({ ok: false });
        authorized = false;
        await expect(verifier.resolveOutcome(proof)).resolves.toMatchObject({ ok: false });
        if (outcome === 'unknown') {
          await expect(
            service(content, session, operation, undefined, false, undefined, {
              ...binding,
              beforeDispatch,
            }),
          ).resolves.toEqual({ ok: false, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' });
          expect(provider).toHaveBeenCalledTimes(1);
        }
      });
    },
  );

  it('seals an accepted native send and verifies the distinct receipt through the send adapter', async () => {
    const provider = jest.fn();
    const send = retryService(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      provider();
      return 'accepted';
    });
    const adapter = createPrivateEmailWorkSessionSendService({
      authorize: async () => undefined,
      canUseContext: async () => true,
      bindCapabilityAuthorization: () => undefined,
      send: (_input, invocation, signal, workSession) =>
        send(content, session, invocation, signal, false, undefined, workSession),
      workSession: {
        journal,
        resolveAuthorizedMailbox: async () => ({
          ...owner,
          sessionId: session,
          projectId: content.projectId,
          conversationId: content.conversationId,
          mailboxId: content.mailboxId,
          mailboxRevision: content.mailboxRevision,
        }),
      },
    });
    const execution = {
      scope: {
        ...owner,
        runId: 'run',
        conversationId: content.conversationId,
        nativeDataScope: { kind: 'absent' as const },
      },
      operationId: 'hub-operation',
      attemptId: 'hub-attempt',
      toolCallId: operation.toolCall.id,
      workId: 'work',
      argumentsDigest: 'd'.repeat(64),
      nativeInvocation: { sdkConfig: operation },
      input: { action: 'send', to: content.to, subject: content.subject, text: content.text },
      beforeDispatch: jest.fn(async () => undefined),
    };
    await tenantStorage.run(owner, async () => {
      const result = await adapter.execute(execution);
      expect(result).toMatchObject({ dispatchStarted: true, value: 'EMAIL_SEND_ACCEPTED' });
      if (!('rawEvidenceRef' in result)) throw new Error('Expected send raw completion');
      expect(result.rawEvidenceRef).not.toBe(result.outcomeEvidenceRef);
      await expect(adapter.verifyOutcomeEvidence?.({ ...execution, ...result })).resolves.toBe(
        true,
      );
      await expect(
        adapter.verifyOutcomeEvidence?.({
          ...execution,
          ...result,
          argumentsDigest: 'f'.repeat(64),
        }),
      ).resolves.toBe(false);
      expect(execution.beforeDispatch).toHaveBeenCalledTimes(1);
      expect(provider).toHaveBeenCalledTimes(1);
    });
  });

  it('does not score or dispatch when the trusted CRS assessment resolver is absent', async () => {
    const assess = jest.fn().mockResolvedValue({
      decision: 'auto_execute',
      policyVersion: 1,
      policyGroupId: '764',
      policyDigest: 'a'.repeat(64),
    });
    const send = jest.fn();
    const service = createPrivateEmailSendServiceImpl({
      ...generation,
      journal,
      send,
      authorize: async () => true,
      prepareMime: async (item, operationId) =>
        buildPrivateEmailSendMime(item, { operationId, files: [], maxBytes: 100_000 }),
      assess,
      hasApproval: async () => false,
      authorizeAndBegin: async (reservation) => {
        await journal.markDispatch(reservation);
        return true;
      },
    });

    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_POLICY_DENIED',
      });
    });
    expect(assess).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('reports an invalid session before scoring or dispatch', async () => {
    const send = jest.fn();
    const service = retryService(send);

    await tenantStorage.run(owner, async () => {
      await expect(service(content, 'invalid-session', operation)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_SESSION_INVALID',
      });
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('releases a definite pre-dispatch failure so the same instruction can retry without duplicate delivery', async () => {
    let failPreflight = true;
    let delivered = 0;
    const service = retryService(async (_envelope, _mime, dispatch) => {
      if (failPreflight) {
        failPreflight = false;
        throw new Error('Synthetic token endpoint unavailable');
      }
      await dispatch.beforeDispatch();
      delivered += 1;
      return 'accepted';
    });
    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_RETRYABLE',
      });
      const stored = await mongoose.connection.db
        ?.collection('private_email_send_journal')
        .findOne({});
      expect(stored?.state).toBe('released');
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
      });
      await expect(
        service(content, session, { ...operation, toolCall: { id: 'retry-call' } }),
      ).resolves.toEqual({ ok: true, status: 'sent' });
      expect(delivered).toBe(1);
    });
  });

  it('does not resend after SMTP accepts but the database disconnects before completion is recorded', async () => {
    let delivered = 0;
    const service = retryService(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      delivered += 1;
      await mongoose.disconnect();
      return 'accepted';
    });
    try {
      await tenantStorage.run(owner, async () => {
        await expect(service(content, session, operation)).resolves.toEqual({
          ok: false,
          code: 'EMAIL_SEND_OUTCOME_UNCERTAIN',
        });
      });
    } finally {
      await mongoose.connect(mongo.getUri());
    }
    await tenantStorage.run(owner, async () => {
      await expect(
        service(content, session, { ...operation, toolCall: { id: 'retry-after-disconnect' } }),
      ).resolves.toEqual({ ok: false, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' });
      expect(delivered).toBe(1);
    });
  });

  it.each(['missing', 'repeated'] as const)(
    'retains uncertainty for a %s dispatch fence',
    async (mode) => {
      const delivered = jest.fn();
      const service = createPrivateEmailSendService({
        ...generation,
        journal,
        authorize: async () => true,
        prepareMime: async () => Buffer.from('synthetic MIME'),
        assess: async () => ({
          decision: 'auto_execute',
          policyVersion: 1,
          policyGroupId: '764',
          policyDigest: 'a'.repeat(64),
        }),
        hasApproval: async () => false,
        authorizeAndBegin: async (reservation) => {
          await journal.markDispatch(reservation);
          return true;
        },
        send: async (_envelope, _mime, dispatch) => {
          if (mode === 'repeated') {
            await dispatch.beforeDispatch();
            await dispatch.beforeDispatch();
            delivered();
          }
          return 'accepted';
        },
      });
      await tenantStorage.run(owner, async () => {
        await expect(service(content, session, operation)).resolves.toEqual({
          ok: false,
          code: 'EMAIL_SEND_OUTCOME_UNCERTAIN',
        });
        await expect(service(content, session, operation)).resolves.toEqual({
          ok: false,
          code: 'EMAIL_SEND_OUTCOME_UNCERTAIN',
        });
        expect(delivered).not.toHaveBeenCalled();
      });
    },
  );

  it('uses the Project CRS threshold to auto-send a low-risk quotation once', async () => {
    const policy: ActionPolicy = {
      scopeType: 'project',
      scopeId: '764',
      humanReviewThreshold: 16,
      financialWeight: 3,
      factorWeights: {
        risk: 1,
        urgency: 1,
        importance: 1,
        sensitivity: 1,
        exposure: 1,
        contact: 1,
        delayImpact: 1,
        legalReputation: 1,
      },
      amountPoints: { A0: 0, A1: 2, A2: 4 },
      mandatoryReporting: true,
      version: 3,
      updatedBy: 'admin',
      updatedAt: '2026-11-08T00:00:00.000Z',
    };
    const assess = createPrivateEmailCrsAssessor({
      resolveProjectGroup: async () => '764',
      readPolicies: async () => [policy],
      assessContent: async () => ({
        factors: {
          risk: 0,
          urgency: 0,
          importance: 0,
          sensitivity: 0,
          financialLevel: 0,
          exposure: 0,
          contact: 0,
          amount: 'A0',
          delayImpact: 0,
          legalReputation: 0,
        },
      }),
    });
    let approvedDigest = '';
    const delivered = jest.fn();
    const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      delivered();
      return 'accepted';
    });
    const hasApproval = jest.fn(async (_item, digest) => approvedDigest === digest);
    const service = createPrivateEmailSendService({
      ...generation,
      journal,
      send,
      assess,
      hasApproval,
      authorize: async () => true,
      prepareMime: async (item, operationId) =>
        buildPrivateEmailSendMime(item, { operationId, files: [], maxBytes: 100_000 }),
      authorizeAndBegin: createPrivateEmailSendAuthority({
        authorizeCapability: async () => undefined,
        authorizeWrite: async () => true,
        verifyInvocation: async () => true,
        verifyDirectInstruction: async () => true,
        resolveProjectGroup: async () => '764',
        readPolicies: async () => [policy],
        consumeApproval: async (_item, digest) => {
          if (approvedDigest !== digest) return false;
          approvedDigest = '';
          return true;
        },
        intentVault: createPrivateEmailSendIntentVault(Buffer.alloc(32, 4)),
        markDispatch: journal.markDispatch,
        cancelBeforeProviderCall: journal.cancelBeforeProviderCall,
      }),
    });
    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
        report: { reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED', score: 0, threshold: 16 },
      });
      expect(delivered).toHaveBeenCalledTimes(1);
      expect(hasApproval).not.toHaveBeenCalled();
      await expect(
        service(content, session, { ...operation, toolCall: { id: 'retry' } }),
      ).resolves.toEqual({ ok: true, status: 'sent' });
      expect(delivered).toHaveBeenCalledTimes(1);
      const stored = await mongoose.connection.db
        ?.collection('private_email_send_journal')
        .findOne({});
      expect(stored?.sealedIntent).toEqual(expect.any(String));
      expect(stored?.sealedIntent).not.toContain(content.text);
    });
  });

  it('holds a CRS-blocked email until the user approves the exact send', async () => {
    const policy: ActionPolicy = {
      scopeType: 'project',
      scopeId: '764',
      humanReviewThreshold: 16,
      financialWeight: 3,
      factorWeights: {
        risk: 1,
        urgency: 1,
        importance: 1,
        sensitivity: 1,
        exposure: 1,
        contact: 1,
        delayImpact: 1,
        legalReputation: 1,
      },
      amountPoints: { A0: 0, A1: 2, A2: 4 },
      mandatoryReporting: true,
      version: 3,
      updatedBy: 'admin',
      updatedAt: '2026-11-08T00:00:00.000Z',
    };
    const policyDigest = scorePolicyDigest(policy);
    let approvedDigest = '';
    const hasApproval = jest.fn(async (_item, digest) => approvedDigest === digest);
    const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      return 'accepted';
    });
    const service = createPrivateEmailSendService({
      ...generation,
      journal,
      send,
      assess: async () => ({
        decision: 'blocked',
        policyVersion: policy.version,
        policyGroupId: policy.scopeId,
        policyDigest,
      }),
      hasApproval,
      authorize: async () => true,
      prepareMime: async (item, operationId) =>
        buildPrivateEmailSendMime(item, { operationId, files: [], maxBytes: 100_000 }),
      authorizeAndBegin: createPrivateEmailSendAuthority({
        authorizeCapability: async () => undefined,
        authorizeWrite: async () => true,
        verifyInvocation: async () => true,
        verifyDirectInstruction: async () => true,
        resolveProjectGroup: async () => policy.scopeId,
        readPolicies: async () => [policy],
        consumeApproval: async (_item, digest) => {
          if (approvedDigest !== digest) return false;
          approvedDigest = '';
          return true;
        },
        intentVault: createPrivateEmailSendIntentVault(Buffer.alloc(32, 6)),
        markDispatch: journal.markDispatch,
        cancelBeforeProviderCall: journal.cancelBeforeProviderCall,
      }),
    });
    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_APPROVAL_REQUIRED',
      });
      expect(send).not.toHaveBeenCalled();
      approvedDigest = hasApproval.mock.calls[0][1];
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
      });
      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  it('does not dispatch when CRS scoring inputs change after assessment', async () => {
    let currentPolicyDigest = 'a'.repeat(64);
    const delivered = jest.fn();
    const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      delivered();
      return 'accepted';
    });
    const service = createPrivateEmailSendService({
      ...generation,
      journal,
      send,
      authorize: async () => true,
      prepareMime: async (item, operationId) =>
        buildPrivateEmailSendMime(item, { operationId, files: [], maxBytes: 100_000 }),
      assess: async () => {
        currentPolicyDigest = 'b'.repeat(64);
        return {
          decision: 'auto_execute',
          policyVersion: 3,
          policyGroupId: '764',
          policyDigest: 'a'.repeat(64),
        };
      },
      hasApproval: async () => false,
      // Synthetic host: the real consumer must independently re-read the current policy.
      authorizeAndBegin: async (reservation, _item, _required, assessed) => {
        if (assessed.kind !== 'crs' || assessed.assessment.policyDigest !== currentPolicyDigest)
          return false;
        await journal.markDispatch(reservation);
        return true;
      },
    });
    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_ACCESS_DENIED',
      });
      expect(delivered).not.toHaveBeenCalled();
    });
  });

  it('rechecks Hub authorization after policy loading and before acquiring the dispatch fence', async () => {
    const policy: ActionPolicy = {
      scopeType: 'project',
      scopeId: '764',
      humanReviewThreshold: 16,
      financialWeight: 3,
      factorWeights: {
        risk: 1,
        urgency: 1,
        importance: 1,
        sensitivity: 1,
        exposure: 1,
        contact: 1,
        delayImpact: 1,
        legalReputation: 1,
      },
      amountPoints: { A0: 0, A1: 2, A2: 4 },
      mandatoryReporting: true,
      version: 3,
      updatedBy: 'admin',
      updatedAt: '2026-11-08T00:00:00.000Z',
    };
    let finishPolicyRead!: () => void;
    let signalPolicyReadStarted!: () => void;
    const policyReadStarted = new Promise<void>((resolve) => {
      signalPolicyReadStarted = resolve;
    });
    const policyRead = new Promise<void>((resolve) => {
      finishPolicyRead = resolve;
    });
    let capabilityAllowed = true;
    const authorizeCapability = jest.fn(async () => {
      if (!capabilityAllowed) throw new Error('CAPABILITY_HUB_NOT_AVAILABLE');
    });
    const delivered = jest.fn();
    const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      delivered();
      return 'accepted';
    });
    const service = createPrivateEmailSendService({
      ...generation,
      journal,
      send,
      authorize: async () => true,
      prepareMime: async (item, operationId) =>
        buildPrivateEmailSendMime(item, { operationId, files: [], maxBytes: 100_000 }),
      assess: async () => ({
        decision: 'auto_execute',
        policyVersion: 3,
        policyGroupId: '764',
        policyDigest: scorePolicyDigest(policy),
      }),
      hasApproval: async () => false,
      authorizeAndBegin: createPrivateEmailSendAuthority({
        authorizeCapability,
        authorizeWrite: async () => true,
        verifyInvocation: async () => true,
        verifyDirectInstruction: async () => true,
        resolveProjectGroup: async () => '764',
        readPolicies: async () => {
          signalPolicyReadStarted();
          await policyRead;
          return [policy];
        },
        consumeApproval: async () => false,
        intentVault: createPrivateEmailSendIntentVault(Buffer.alloc(32, 5)),
        markDispatch: journal.markDispatch,
        cancelBeforeProviderCall: journal.cancelBeforeProviderCall,
      }),
    });

    const resultPromise = tenantStorage.run(owner, () => service(content, session, operation));
    await policyReadStarted;
    capabilityAllowed = false;
    finishPolicyRead();

    await expect(resultPromise).resolves.toEqual({
      ok: false,
      code: 'EMAIL_SEND_ACCESS_DENIED',
    });
    expect(authorizeCapability).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    expect(delivered).not.toHaveBeenCalled();
    const stored = await mongoose.connection.db
      ?.collection('private_email_send_journal')
      .findOne({});
    expect(stored?.state).toBe('released');
  });

  it('rechecks the Hub after dispatch reservation and cancels before SMTP when access is revoked', async () => {
    const policy: ActionPolicy = {
      scopeType: 'project',
      scopeId: '764',
      humanReviewThreshold: 16,
      financialWeight: 3,
      factorWeights: {
        risk: 1,
        urgency: 1,
        importance: 1,
        sensitivity: 1,
        exposure: 1,
        contact: 1,
        delayImpact: 1,
        legalReputation: 1,
      },
      amountPoints: { A0: 0, A1: 2, A2: 4 },
      mandatoryReporting: true,
      version: 3,
      updatedBy: 'admin',
      updatedAt: '2026-11-08T00:00:00.000Z',
    };
    let finishDispatch!: () => void;
    let signalDispatchStarted!: () => void;
    const dispatchStarted = new Promise<void>((resolve) => {
      signalDispatchStarted = resolve;
    });
    const dispatchGate = new Promise<void>((resolve) => {
      finishDispatch = resolve;
    });
    let capabilityAllowed = true;
    const authorizeCapability = jest.fn(async () => {
      if (!capabilityAllowed) throw new Error('CAPABILITY_HUB_NOT_AVAILABLE');
    });
    const delivered = jest.fn();
    const providerEntered = jest.fn();
    const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
      providerEntered();
      await dispatch.beforeDispatch();
      delivered();
      return 'accepted';
    });
    const markDispatch = jest.fn(async (reservation, sealed) => {
      signalDispatchStarted();
      await dispatchGate;
      await journal.markDispatch(reservation, sealed);
    });
    const service = createPrivateEmailSendService({
      ...generation,
      journal,
      send,
      authorize: async () => true,
      prepareMime: async (item, operationId) =>
        buildPrivateEmailSendMime(item, { operationId, files: [], maxBytes: 100_000 }),
      assess: async () => ({
        decision: 'auto_execute',
        policyVersion: 3,
        policyGroupId: '764',
        policyDigest: scorePolicyDigest(policy),
      }),
      hasApproval: async () => false,
      authorizeAndBegin: createPrivateEmailSendAuthority({
        authorizeCapability,
        authorizeWrite: async () => true,
        verifyInvocation: async () => true,
        verifyDirectInstruction: async () => true,
        resolveProjectGroup: async () => '764',
        readPolicies: async () => [policy],
        consumeApproval: async () => false,
        intentVault: createPrivateEmailSendIntentVault(Buffer.alloc(32, 6)),
        markDispatch,
        cancelBeforeProviderCall: journal.cancelBeforeProviderCall,
      }),
    });

    const resultPromise = tenantStorage.run(owner, () => service(content, session, operation));
    await dispatchStarted;
    capabilityAllowed = false;
    finishDispatch();

    await expect(resultPromise).resolves.toEqual({
      ok: false,
      code: 'EMAIL_SEND_ACCESS_DENIED',
    });
    expect(authorizeCapability).toHaveBeenCalledTimes(2);
    expect(providerEntered).toHaveBeenCalledTimes(1);
    expect(delivered).not.toHaveBeenCalled();
    const stored = await mongoose.connection.db
      ?.collection('private_email_send_journal')
      .findOne({});
    expect(stored?.state).toBe('released');
  });

  it('treats distinct persisted user instructions as separate sends even for identical content', async () => {
    let instructionId = 'message-1';
    const delivered = jest.fn();
    const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      delivered();
      return 'accepted';
    });
    const service = createPrivateEmailSendService({
      ...generation,
      resolveUserInstruction: async () => sendInstruction(instructionId),
      journal,
      send,
      authorize: async () => true,
      prepareMime: async (item, operationId) =>
        buildPrivateEmailSendMime(item, { operationId, files: [], maxBytes: 100_000 }),
      assess: async () => ({
        decision: 'auto_execute',
        policyVersion: 1,
        policyGroupId: '764',
        policyDigest: 'a'.repeat(64),
      }),
      hasApproval: async () => false,
      authorizeAndBegin: async (reservation) => {
        await journal.markDispatch(reservation);
        return true;
      },
    });
    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
      });
      instructionId = 'message-2';
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
      });
      expect(delivered).toHaveBeenCalledTimes(2);
    });
  });

  it('rebuilds identical approved MIME with the server operation id on retry', async () => {
    const delivered = jest.fn();
    const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      delivered();
      return 'accepted';
    });
    const prepareMime = jest.fn(async (item, operationId) =>
      buildPrivateEmailSendMime(item, { operationId, files: [], maxBytes: 100_000 }),
    );
    const service = createPrivateEmailSendService({
      ...generation,
      journal,
      send,
      prepareMime,
      authorize: async () => true,
      hasApproval: async () => true,
      assess: async () => ({
        decision: 'auto_execute',
        policyVersion: 1,
        policyGroupId: '764',
        policyDigest: 'a'.repeat(64),
      }),
      authorizeAndBegin: async (reservation) => {
        await journal.markDispatch(reservation);
        return true;
      },
    });
    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
      });
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
      });
      expect(delivered).toHaveBeenCalledTimes(1);
      expect(prepareMime.mock.calls[0][1]).toBe(prepareMime.mock.calls[1][1]);
    });
  });

  it('permits a new independently persisted instruction with identical text', async () => {
    let instructionId = 'human-1';
    const delivered = jest.fn();
    const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      delivered();
      return 'accepted';
    });
    const service = createPrivateEmailSendService({
      ...generation,
      resolveUserInstruction: async () => sendInstruction(instructionId),
      journal,
      send,
      authorize: async () => true,
      hasApproval: async () => false,
      prepareMime: async (item, operationId) =>
        buildPrivateEmailSendMime(item, { operationId, files: [], maxBytes: 100_000 }),
      assess: async () => ({
        decision: 'auto_execute',
        policyVersion: 1,
        policyGroupId: '764',
        policyDigest: 'a'.repeat(64),
      }),
      authorizeAndBegin: async (reservation) => {
        await journal.markDispatch(reservation);
        return true;
      },
    });
    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
      });
      instructionId = 'human-2';
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
      });
      expect(delivered).toHaveBeenCalledTimes(2);
    });
  });

  it('requires approval for a CRS-held quotation and never dispatches the same invocation twice', async () => {
    let approvedDigest = '';
    const authorize = jest.fn(
      async (item) => item.tenantId === owner.tenantId && item.userId === owner.userId,
    );
    const delivered = jest.fn();
    const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      delivered();
      return 'accepted';
    });
    const hasApproval = jest.fn(async (_item, digest) => approvedDigest === digest);
    const service = createPrivateEmailSendService({
      ...generation,
      journal,
      authorize,
      hasApproval,
      send,
      prepareMime: async (item) => Buffer.from(JSON.stringify(item)),
      assess: async () => ({
        decision: 'requires_approval',
        policyVersion: 1,
        policyGroupId: '764',
        policyDigest: 'a'.repeat(64),
      }),
      // Synthetic only: production must atomically revalidate authority and consume approval.
      authorizeAndBegin: async (reservation, _content, required) => {
        if (!required || approvedDigest !== reservation.digest) return false;
        await journal.markDispatch(reservation);
        approvedDigest = '';
        return true;
      },
    });
    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_APPROVAL_REQUIRED',
      });
      expect(delivered).not.toHaveBeenCalled();
      approvedDigest = hasApproval.mock.calls[0][1];
      await expect(service({ ...content, text: 'Changed' }, session, operation)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_APPROVAL_REQUIRED',
      });
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
      });
      await expect(
        service({ ...content, text: 'Changed after sending' }, session, operation),
      ).resolves.toEqual({ ok: false, code: 'EMAIL_SEND_CONFLICT' });
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
      });
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
      });
      expect(delivered).toHaveBeenCalledTimes(1);
      await expect(service({ ...content, userId: 'other' }, session, operation)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_ACCESS_DENIED',
      });
      await expect(service({ ...content, tenantId: 'other' }, session, operation)).resolves.toEqual(
        { ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' },
      );
    });
  });

  it('retains an unknown provider outcome so retry cannot resend', async () => {
    const delivered = jest.fn();
    const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      delivered();
      throw new Error('synthetic provider lost response');
    });
    const service = createPrivateEmailSendService({
      ...generation,
      journal,
      send,
      authorize: async () => true,
      hasApproval: async () => true,
      prepareMime: async (item) => Buffer.from(JSON.stringify(item)),
      assess: async () => ({
        decision: 'requires_approval',
        policyVersion: 1,
        policyGroupId: '764',
        policyDigest: 'a'.repeat(64),
      }),
      authorizeAndBegin: async (reservation) => {
        await journal.markDispatch(reservation);
        return true;
      },
    });
    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_OUTCOME_UNCERTAIN',
      });
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_OUTCOME_UNCERTAIN',
      });
      await expect(
        service(content, session, {
          ...operation,
          toolCall: { id: 'new-call' },
          configurable: {
            [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['new-response', 456]),
          },
        }),
      ).resolves.toEqual({ ok: false, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' });
      expect(delivered).toHaveBeenCalledTimes(1);
    });
  });

  it('allows a verified low-risk greeting and rejects access revoked before dispatch', async () => {
    let revoked = false;
    let revokedOnce = false;
    const delivered = jest.fn();
    const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      delivered();
      return 'accepted';
    });
    const hasApproval = jest.fn().mockResolvedValue(false);
    const service = createPrivateEmailSendService({
      ...generation,
      resolveUserInstruction: async (_invocation, item) => sendInstruction(item.subject),
      journal,
      send,
      hasApproval,
      authorize: async () => !revoked,
      prepareMime: async (item) => Buffer.from(JSON.stringify(item)),
      assess: async (item) => {
        if (item.subject === 'Revoke access' && !revokedOnce) {
          revoked = true;
          revokedOnce = true;
        }
        return {
          decision: 'auto_execute',
          policyVersion: 1,
          policyGroupId: '764',
          policyDigest: 'a'.repeat(64),
        };
      },
      authorizeAndBegin: async (reservation) => {
        if (revoked) return false;
        await journal.markDispatch(reservation);
        return true;
      },
    });
    await tenantStorage.run(owner, async () => {
      await expect(
        service({ ...content, subject: 'Season greetings' }, session, operation),
      ).resolves.toEqual({ ok: true, status: 'sent' });
      expect(hasApproval).not.toHaveBeenCalled();
      await expect(
        service({ ...content, subject: 'Revoke access' }, session, {
          ...operation,
          toolCall: { id: 'call-2' },
        }),
      ).resolves.toEqual({ ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' });
      expect(delivered).toHaveBeenCalledTimes(1);
      revoked = false;
      await expect(
        service({ ...content, subject: 'Revoke access' }, session, {
          ...operation,
          toolCall: { id: 'call-2' },
        }),
      ).resolves.toEqual({ ok: true, status: 'sent' });
      expect(delivered).toHaveBeenCalledTimes(2);
    });
  });

  it.each([
    {
      name: 'low-risk',
      assessment: {
        decision: 'auto_execute' as const,
        report: { reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED', score: 2, threshold: 16 },
      },
      expected: {
        ok: true,
        status: 'sent',
        report: { reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED', score: 2, threshold: 16 },
      },
      approvalRequired: false,
    },
    {
      name: 'high-risk',
      assessment: {
        decision: 'requires_approval' as const,
        report: { reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD', score: 20, threshold: 16 },
      },
      expected: {
        ok: false,
        code: 'EMAIL_SEND_APPROVAL_REQUIRED',
        report: { reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD', score: 20, threshold: 16 },
      },
      approvalRequired: true,
    },
  ])(
    'applies CRS to an explicitly user-directed $name email',
    async ({ assessment, expected, approvalRequired }) => {
      const assess = jest.fn(async () => ({
        ...assessment,
        policyVersion: 1,
        policyGroupId: '764',
        policyDigest: 'a'.repeat(64),
      }));
      const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
        await dispatch.beforeDispatch();
        return 'accepted';
      });
      const authorizeAndBegin: Parameters<
        typeof createPrivateEmailSendService
      >[0]['authorizeAndBegin'] = async (reservation) => {
        await journal.markDispatch(reservation);
        return true;
      };
      const authorizeAndBeginSpy = jest.fn(authorizeAndBegin);
      const service = createPrivateEmailSendService({
        ...generation,
        resolveUserInstruction: async () => sendInstruction('explicit-send', true),
        journal,
        send,
        authorize: async () => true,
        prepareMime: async (item, operationId) =>
          buildPrivateEmailSendMime(item, { operationId, files: [], maxBytes: 100_000 }),
        assess,
        hasApproval: async () => false,
        authorizeAndBegin: authorizeAndBeginSpy,
      });

      await tenantStorage.run(owner, async () => {
        const review = await service.prepareReviewPlan(content, session, operation);
        expect(review.approvalRequired).toBe(approvalRequired);
        expect(review.assessment?.report).toEqual(assessment.report);
        expect(assess).toHaveBeenCalledTimes(1);
        await expect(service(content, session, operation)).resolves.toEqual(expected);
        expect(assess).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledTimes(approvalRequired ? 0 : 1);
        if (approvalRequired) expect(authorizeAndBeginSpy).not.toHaveBeenCalled();
        else {
          expect(authorizeAndBeginSpy).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            false,
            expect.objectContaining({
              kind: 'crs',
              instruction: sendInstruction('explicit-send', true),
              assessment: expect.objectContaining({ report: assessment.report }),
            }),
            expect.anything(),
          );
        }
      });
    },
  );

  it('rejects a real generation cancelled before dispatch', async () => {
    const manager = new GenerationJobManagerClass();
    manager.configure({
      jobStore: new InMemoryJobStore(),
      eventTransport: new InMemoryEventTransport(),
      isRedis: false,
    });
    manager.initialize();
    try {
      await tenantStorage.run(owner, async () => {
        const job = await manager.createJob(
          content.conversationId,
          owner.userId,
          content.conversationId,
          { initialMetadata: { responseMessageId: 'response-1' } },
        );
        const invocation = {
          ...operation,
          configurable: {
            [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify([
              'response-1',
              job.createdAt,
            ]),
          },
        };
        const delivered = jest.fn();
        const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
          await dispatch.beforeDispatch();
          delivered();
          return 'accepted';
        });
        const service = createPrivateEmailSendService({
          journal,
          send,
          operationKey: generation.operationKey,
          verifyGeneration: createPrivateDraftGenerationVerifier(manager),
          resolveUserInstruction: generation.resolveUserInstruction,
          authorize: async () => true,
          hasApproval: async () => true,
          prepareMime: async (item) => Buffer.from(JSON.stringify(item)),
          assess: async () => {
            job.abortController.abort();
            return {
              decision: 'requires_approval',
              policyVersion: 1,
              policyGroupId: '764',
              policyDigest: 'a'.repeat(64),
            };
          },
          authorizeAndBegin: async (reservation) => {
            await journal.markDispatch(reservation);
            return true;
          },
        });
        await expect(service(content, session, invocation)).resolves.toEqual({
          ok: false,
          code: 'EMAIL_SEND_ACCESS_DENIED',
        });
        expect(delivered).not.toHaveBeenCalled();
      });
    } finally {
      await manager.destroy();
    }
  });

  it('reports accepted delivery even if access is revoked during provider dispatch', async () => {
    let access = true;
    const delivered = jest.fn();
    const send = jest.fn(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      delivered();
      access = false;
      return {
        status: 'accepted' as const,
        sent: { folder: 'Sent', uid: '42', uidValidity: '12' },
      };
    });
    const service = createPrivateEmailSendService({
      ...generation,
      journal,
      send,
      authorize: async () => access,
      hasApproval: async () => true,
      prepareMime: async (item) => Buffer.from(JSON.stringify(item)),
      assess: async () => ({
        decision: 'requires_approval',
        policyVersion: 1,
        policyGroupId: '764',
        policyDigest: 'a'.repeat(64),
      }),
      authorizeAndBegin: async (reservation) => {
        await journal.markDispatch(reservation);
        return true;
      },
    });
    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: true,
        status: 'sent',
      });
      await expect(service(content, session, operation)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_ACCESS_DENIED',
      });
      expect(delivered).toHaveBeenCalledTimes(1);
    });
  });

  it('cancels safely after begin but before the provider is called', async () => {
    const controller = new AbortController();
    const delivered = jest.fn();
    const send = jest.fn().mockImplementation(async (_envelope, _mime, dispatch) => {
      await dispatch.beforeDispatch();
      delivered();
      return 'accepted';
    });
    const service = createPrivateEmailSendService({
      ...generation,
      journal,
      send,
      authorize: async () => true,
      hasApproval: async () => true,
      prepareMime: async (item) => Buffer.from(JSON.stringify(item)),
      assess: async () => ({
        decision: 'requires_approval',
        policyVersion: 1,
        policyGroupId: '764',
        policyDigest: 'a'.repeat(64),
      }),
      authorizeAndBegin: async (reservation) => {
        await journal.markDispatch(reservation);
        controller.abort();
        return true;
      },
    });
    await tenantStorage.run(owner, async () => {
      await expect(service(content, session, operation, controller.signal)).resolves.toEqual({
        ok: false,
        code: 'EMAIL_SEND_CANCELLED',
      });
      expect(delivered).not.toHaveBeenCalled();
    });
  });
});
