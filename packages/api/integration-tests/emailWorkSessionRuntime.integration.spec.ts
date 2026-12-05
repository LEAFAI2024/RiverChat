import { z } from 'zod';
import mongoose from 'mongoose';
import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import { tool } from '@librechat/agents/langchain/tools';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type { CapabilityExecutionWorkScope } from 'librechat-data-provider';
import {
  createCapabilityWorkSessionRuntime,
  createPrivateEmailReadEvidence,
  createPrivateEmailSendJournal,
  tenantStorage,
} from '@librechat/data-schemas';
import type { PrivateEmailAssistantPort } from '../src/leaf/email/assistantTools';
import { createPrivateEmailWorkSessionReadServices } from '../src/leaf/email/workSessionReadServices';
import type { PrivateEmailSendAssistantPort } from '../src/leaf/email/sendMcp';

import { createAgentChatCapabilityExecution } from '../src/agents/chatCapabilityExecution';
import {
  privateEmailReadCapabilityModule,
  privateEmailSendCapabilityModule,
} from '../src/leaf/email/workSessionModule';
import { bindNativeDataScope } from '../src/middleware/tenant';

const tenantId = 'email-work-session-tenant';
const userId = 'email-work-session-user';
const nativeDataScope = { kind: 'absent' as const };
const conversationId = 'email-work-session-conversation';
const agentId = 'email-work-session-agent';
const sessionId = 'a'.repeat(64);
const mailboxId = 'email-work-session-mailbox';
const mailboxRevision = 3;
const argumentsDigest = 'b'.repeat(64);
const readArgumentsDigest = 'c'.repeat(64);
const descriptors = privateEmailReadCapabilityModule.operations.map(({ descriptor }) => descriptor);
const searchDescriptor = descriptors.find(({ operation }) => operation === 'search')!;
const readDescriptor = descriptors.find(({ operation }) => operation === 'read')!;
const limits = {
  maxRuns: 10,
  maxOperations: 10,
  maxAttempts: 10,
  cleanupReserve: 2,
};

function assertOk<T>(
  result: { ok: true; value: T } | { ok: false; error: { code: string } },
): asserts result is {
  ok: true;
  value: T;
} {
  if (!result.ok) throw new Error(result.error.code);
  expect(result.ok).toBe(true);
}

function makePort(
  scope: Omit<CapabilityExecutionWorkScope, 'work'>,
  readGate: {
    allowed: boolean;
    dispatchAllowed?: boolean;
    nativeReads?: { count: number };
  },
) {
  const actor = {
    tenantId: scope.tenantId,
    userId: scope.userId,
    sessionId,
    surface: 'ai' as const,
    projectId: null,
    conversationId: scope.conversationId,
  };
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
  const port: PrivateEmailAssistantPort = {
    authorizeRead: async () => {
      if (!readGate.allowed) throw new Error('EMAIL_ACCESS_DENIED');
    },
    canUseContext: async () => readGate.allowed,
    protectConversation: async () => readGate.dispatchAllowed ?? readGate.allowed,
    resolveContext: async () => ({ actor, mailboxId }),
    resolveMailboxRevision: async () => mailboxRevision,
    read: async (_actor, _mailbox, input) => {
      if (readGate.nativeReads) readGate.nativeReads.count += 1;
      return {
        ok: true,
        source: {
          classification: 'private_personal',
          tenantId,
          ownerUserId: userId,
          mailboxId,
          mailboxRevision,
        },
        value:
          input.operation === 'read_many'
            ? {
                messages: [
                  {
                    message: {
                      uid: message.uid,
                      subject: message.subject,
                      from: message.from,
                      date: message.date,
                    },
                    body: '',
                    bodyTruncated: false,
                    bodyUnavailable: false,
                    attachmentsOmitted: true,
                  },
                ],
                uidValidity: '42',
              }
            : {
                messages: [message],
                ...('includeSourceIdentity' in input && input.includeSourceIdentity
                  ? { uidValidity: '42' }
                  : {}),
                truncated: false,
              },
      };
    },
    maxResponseBytes: 4096,
  };
  return port;
}

function makeServices(scope: Parameters<typeof makePort>[0], gate: Parameters<typeof makePort>[1]) {
  const port = makePort(scope, gate);
  return createPrivateEmailWorkSessionReadServices({
    scope,
    projectId: null,
    port,
    createEvidence: (authorizeRead) =>
      createPrivateEmailReadEvidence(mongoose.connection, authorizeRead),
  });
}

describe('Capability WorkSession runtime replica-set integration', () => {
  let mongoServer!: MongoMemoryReplSet;
  const runtime = createCapabilityWorkSessionRuntime(mongoose, limits);

  beforeAll(async () => {
    mongoServer = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongoServer.getUri('capability_work_session_runtime_test'));
    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      await runtime.initializeIndexes();
      const [first, concurrent] = await Promise.all([
        runtime.ensureEmailReadPilotRegistrations(tenantId, descriptors),
        runtime.ensureEmailReadPilotRegistrations(tenantId, descriptors),
      ]);
      if (
        [first, concurrent].some(
          (entries) => entries.length !== 2 || entries.some(({ enabled }) => enabled !== true),
        )
      ) {
        throw new Error('Expected two enabled Email pilot registrations');
      }
    });
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  it('enrolls, reserves, dispatches, and reads back the Email source outcome and separate raw completion', async () => {
    const runId = 'email-work-session-success-run';
    const requestId = 'email-work-session-success-request';
    const toolCallId = 'email-work-session-success-call';
    const baseScope = {
      tenantId,
      userId,
      nativeDataScope,
      conversationId,
      runId,
    };
    const gate = { allowed: true };

    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      const services = makeServices(baseScope, gate);
      await expect(services.search.authorize()).resolves.toBe(true);
      const store = await runtime.createRequestStore({
        emailReadAclAuthority: services.emailReadAclAuthority,
        executionAuthority: services.executionAuthority,
      });
      const enrolled = await store.enrollEmailReadWork({
        ...baseScope,
        agentIds: [agentId],
      });
      assertOk(enrolled);
      const scope = enrolled.value;
      assertOk(await store.begin(scope));

      const reservation = await store.reserveOperation(scope, {
        requestId,
        toolCallId,
        executingAgentId: agentId,
        descriptor: searchDescriptor,
      });
      assertOk(reservation);
      const attempt = await store.admit(scope, {
        operationId: reservation.value.operationId,
        requestId,
        toolCallId,
        argumentsDigest,
      });
      assertOk(attempt);

      const result = await services.search.execute({
        scope,
        workId: scope.work.reference.referenceId,
        argumentsDigest,
        operationId: reservation.value.operationId,
        attemptId: attempt.value.attemptId,
        toolCallId,
        input: { folder: 'INBOX', query: 'example' },
        beforeDispatch: async () => {
          const permit = await store.readDispatchPermit(scope, {
            requestId,
            toolCallId,
            argumentsDigest,
          });
          assertOk(permit);
          expect(permit.value.attemptId).toBe(attempt.value.attemptId);
          assertOk(
            await store.markDispatched(scope, permit.value.attemptId, permit.value.invocationToken),
          );
        },
      });
      expect(result.dispatchStarted).toBe(true);
      expect(result.value.data).toMatchObject({ messages: [{ uid: '1' }] });
      const sourceOutcome = await services.evidence.readOutcome(
        result.binding,
        result.outcomeEvidenceRef,
      );
      expect(sourceOutcome).toMatchObject({
        folder: 'INBOX',
        uidValidity: '42',
        uids: ['1'],
      });
      expect(sourceOutcome?.responseSha256).toBe(result.value.source.responseSha256);
      assertOk(await store.complete(scope, attempt.value.attemptId, result.outcomeEvidenceRef));

      const sourceRawRef = await services.evidence.recordRawCompletion(
        result.binding,
        result.outcomeEvidenceRef,
      );
      expect(sourceRawRef).toMatch(/^private-email-read-raw:v1:/);
      if (!sourceRawRef) throw new Error('EMAIL_READ_RAW_COMPLETION_UNAVAILABLE');
      const raw = await store.recordRawCompletion(scope, attempt.value.attemptId, sourceRawRef);
      assertOk(raw);
      const rawReadback = await store.readRawCompletion(
        scope,
        attempt.value.attemptId,
        raw.value.evidenceRef,
      );
      assertOk(rawReadback);
      expect(rawReadback.value).toMatchObject({
        operationId: reservation.value.operationId,
        attemptId: attempt.value.attemptId,
        toolCallId,
        argumentsDigest,
        rawRef: sourceRawRef,
        terminalState: 'complete',
      });

      const readRequestId = 'email-work-session-read-request';
      const readToolCallId = 'email-work-session-read-call';
      const readInput = {
        folder: sourceOutcome!.folder,
        uids: sourceOutcome!.uids,
        uidValidity: sourceOutcome!.uidValidity,
      };
      await expect(services.read.authorize()).resolves.toBe(true);
      const readReservation = await store.reserveOperation(scope, {
        requestId: readRequestId,
        toolCallId: readToolCallId,
        executingAgentId: agentId,
        descriptor: readDescriptor,
      });
      assertOk(readReservation);
      const readAttempt = await store.admit(scope, {
        operationId: readReservation.value.operationId,
        requestId: readRequestId,
        toolCallId: readToolCallId,
        argumentsDigest: readArgumentsDigest,
      });
      assertOk(readAttempt);
      const readResult = await services.read.execute({
        scope,
        workId: scope.work.reference.referenceId,
        argumentsDigest: readArgumentsDigest,
        operationId: readReservation.value.operationId,
        attemptId: readAttempt.value.attemptId,
        toolCallId: readToolCallId,
        input: readInput,
        beforeDispatch: async () => {
          const permit = await store.readDispatchPermit(scope, {
            requestId: readRequestId,
            toolCallId: readToolCallId,
            argumentsDigest: readArgumentsDigest,
          });
          assertOk(permit);
          assertOk(
            await store.markDispatched(scope, permit.value.attemptId, permit.value.invocationToken),
          );
        },
      });
      expect(readResult.dispatchStarted).toBe(true);
      expect(readResult.value.data).toMatchObject({
        uidValidity: '42',
        messages: [{ message: { uid: '1' }, body: '' }],
      });
      const readOutcome = await services.evidence.readOutcome(
        readResult.binding,
        readResult.outcomeEvidenceRef,
      );
      expect(readOutcome).toMatchObject({
        folder: 'INBOX',
        uidValidity: '42',
        uids: ['1'],
        responseSha256: readResult.value.source.responseSha256,
      });
      assertOk(
        await store.complete(scope, readAttempt.value.attemptId, readResult.outcomeEvidenceRef),
      );
      const readRawRef = await services.evidence.recordRawCompletion(
        readResult.binding,
        readResult.outcomeEvidenceRef,
      );
      if (!readRawRef) throw new Error('EMAIL_READ_RAW_COMPLETION_UNAVAILABLE');
      const readRaw = await store.recordRawCompletion(
        scope,
        readAttempt.value.attemptId,
        readRawRef,
      );
      assertOk(readRaw);
      const readRawReadback = await store.readRawCompletion(
        scope,
        readAttempt.value.attemptId,
        readRaw.value.evidenceRef,
      );
      assertOk(readRawReadback);
      expect(readRawReadback.value.rawRef).toBe(readRawRef);
    });
  });

  it('denies a revoked Email ACL at the final dispatch fence and makes no native read', async () => {
    const runId = 'email-work-session-revoked-run';
    const requestId = 'email-work-session-revoked-request';
    const toolCallId = 'email-work-session-revoked-call';
    const baseScope = {
      tenantId,
      userId,
      nativeDataScope,
      conversationId,
      runId,
    };
    const gate = {
      allowed: true,
      dispatchAllowed: true,
      nativeReads: { count: 0 },
    };

    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      const services = makeServices(baseScope, gate);
      await expect(services.search.authorize()).resolves.toBe(true);
      const store = await runtime.createRequestStore({
        emailReadAclAuthority: services.emailReadAclAuthority,
        executionAuthority: services.executionAuthority,
      });
      const enrolled = await store.enrollEmailReadWork({
        ...baseScope,
        agentIds: [agentId],
      });
      assertOk(enrolled);
      const scope = enrolled.value;
      assertOk(await store.begin(scope));
      const reservation = await store.reserveOperation(scope, {
        requestId,
        toolCallId,
        executingAgentId: agentId,
        descriptor: searchDescriptor,
      });
      assertOk(reservation);
      const attempt = await store.admit(scope, {
        operationId: reservation.value.operationId,
        requestId,
        toolCallId,
        argumentsDigest,
      });
      assertOk(attempt);
      await expect(
        services.search.execute({
          scope,
          workId: scope.work.reference.referenceId,
          argumentsDigest,
          operationId: reservation.value.operationId,
          attemptId: attempt.value.attemptId,
          toolCallId,
          input: { folder: 'INBOX', query: 'example' },
          beforeDispatch: async () => {
            const permit = await store.readDispatchPermit(scope, {
              requestId,
              toolCallId,
              argumentsDigest,
            });
            assertOk(permit);
            gate.dispatchAllowed = false;
            const dispatched = await store.markDispatched(
              scope,
              permit.value.attemptId,
              permit.value.invocationToken,
            );
            if (!dispatched.ok) throw new Error(dispatched.error.code);
          },
        }),
      ).rejects.toThrow('CAPABILITY_DISPATCH_DENIED');
      expect(gate.nativeReads.count).toBe(0);
      const permit = await store.readDispatchPermit(scope, {
        requestId,
        toolCallId,
        argumentsDigest,
      });
      assertOk(permit);
      assertOk(
        await store.releaseUndispatched(
          scope,
          permit.value.attemptId,
          permit.value.invocationToken,
        ),
      );
      expect(gate.nativeReads.count).toBe(0);
    });
  });

  it('routes an authenticated Agent request through the Email WorkSession', async () => {
    const runId = 'email-agent-chat-run';
    const request = { requestId: 'email-agent-chat-request', user: { id: userId, tenantId } };
    bindNativeDataScope(request, nativeDataScope);
    const scope = { tenantId, userId, nativeDataScope, conversationId, runId };
    const gate = { allowed: true, nativeReads: { count: 0 } };
    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      const execution = await createAgentChatCapabilityExecution({
        enabled: true,
        request,
        runId,
        conversationId,
        responseLocals: { leafPrivateEmailMcpPort: makePort(scope, gate) },
        runtime,
        createEvidence: (authorizeRead) =>
          createPrivateEmailReadEvidence(mongoose.connection, authorizeRead),
        agents: [
          {
            id: agentId,
            tools: descriptors.map(({ toolName }) =>
              tool(
                async () => {
                  throw new Error('Managed tools must execute through WorkSession');
                },
                { name: toolName, description: 'Test Email tool', schema: z.object({}) },
              ),
            ),
          },
        ],
      });
      expect(execution).toBeDefined();
      if (!execution) throw new Error('Expected authenticated Email execution');
      const search = await execution.invoke({
        toolName: searchDescriptor.toolName,
        toolCallId: 'chat-search',
        arguments: { folder: 'INBOX', query: 'test' },
        executingAgentId: agentId,
        nativeInvocation: execution.nativeInvocation,
      });
      expect(search.ok ? true : search).toBe(true);
      const read = await execution.invoke({
        toolName: readDescriptor.toolName,
        toolCallId: 'chat-read',
        arguments: { folder: 'INBOX', uids: ['1'], uidValidity: '42' },
        executingAgentId: agentId,
        nativeInvocation: execution.nativeInvocation,
      });
      expect(read.ok ? true : read).toBe(true);
      gate.allowed = false;
      const revoked = await execution.invoke({
        toolName: readDescriptor.toolName,
        toolCallId: 'chat-revoked',
        arguments: { folder: 'INBOX', uids: ['1'], uidValidity: '42' },
        executingAgentId: agentId,
        nativeInvocation: execution.nativeInvocation,
      });
      expect(revoked).toMatchObject({ ok: false });
      expect(gate.nativeReads.count).toBe(2);
    });
  });

  it('preserves disabled Email rows and creates no registrations outside search/read', async () => {
    const isolatedTenant = 'email-work-session-disabled-tenant';
    await tenantStorage.run({ tenantId: isolatedTenant, userId, nativeDataScope }, async () => {
      await runtime.registry.publishRegistration({
        tenantId: isolatedTenant,
        descriptor: searchDescriptor,
        enabled: false,
        expectedVersion: null,
      });

      const entries = await runtime.ensureEmailReadPilotRegistrations(isolatedTenant, descriptors);
      expect(
        entries.find(({ descriptor }) => descriptor.capabilityId === searchDescriptor.capabilityId)
          ?.enabled,
      ).toBe(false);
      expect(
        entries.find(({ descriptor }) => descriptor.capabilityId === readDescriptor.capabilityId)
          ?.enabled,
      ).toBe(true);
      await expect(
        runtime.registry.readRegistryEntry(isolatedTenant, {
          capabilityId: 'rc.email.message.send',
          operation: 'send',
        }),
      ).resolves.toBeNull();
    });
  });

  it('does not overwrite a mismatched pre-existing registration', async () => {
    const isolatedTenant = 'email-work-session-mismatch-tenant';
    const mismatchedSearch = {
      ...searchDescriptor,
      sourceRevision: 'unrecognized-source-revision',
    };
    await tenantStorage.run({ tenantId: isolatedTenant, userId, nativeDataScope }, async () => {
      await runtime.registry.publishRegistration({
        tenantId: isolatedTenant,
        descriptor: mismatchedSearch,
        enabled: false,
        expectedVersion: null,
      });

      await expect(
        runtime.ensureEmailReadPilotRegistrations(isolatedTenant, descriptors),
      ).rejects.toThrow('CAPABILITY_EMAIL_READ_REGISTRATION_MISMATCH');
      const readback = await runtime.registry.readRegistryEntry(isolatedTenant, {
        capabilityId: searchDescriptor.capabilityId,
        operation: searchDescriptor.operation,
      });
      expect(readback?.descriptor.sourceRevision).toBe('unrecognized-source-revision');
      expect(readback?.enabled).toBe(false);
      await expect(
        runtime.registry.readRegistryEntry(isolatedTenant, {
          capabilityId: readDescriptor.capabilityId,
          operation: readDescriptor.operation,
        }),
      ).resolves.toBeNull();
    });
  });
  it.each(['accepted', 'review-resume', 'revoked', 'unknown'])(
    'routes a persisted send attempt through Agent chat with a synthetic provider (%s)',
    async (scenario) => {
      const requestId = `email-chat-send-${scenario}`;
      const request = { requestId, user: { id: userId, tenantId } };
      bindNativeDataScope(request, nativeDataScope);
      const [{ descriptor }] = privateEmailSendCapabilityModule.operations;
      const journal = createPrivateEmailSendJournal(mongoose.connection);
      const mailbox = {
        tenantId,
        userId,
        sessionId,
        projectId: null,
        conversationId,
        mailboxId,
        mailboxRevision,
      };
      let allowed = true;
      const provider = jest.fn();
      const approvalScope = JSON.stringify([requestId, 123]);
      const port: PrivateEmailSendAssistantPort = {
        authorize: async () => undefined,
        canUseContext: async () => allowed,
        bindCapabilityAuthorization: () => undefined,
        workSession: {
          journal,
          resolveAuthorizedMailbox: async () => {
            if (!allowed) throw new Error('EMAIL_SEND_ACCESS_DENIED');
            return mailbox;
          },
        },
        send: async (_input, invocation, _signal, attempt) => {
          expect(invocation).toMatchObject({ toolCall: { id: attempt?.toolCallId } });
          if (scenario === 'review-resume') {
            const configurable = (invocation as { configurable?: Record<string, unknown> })
              .configurable;
            if (!configurable?.[TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]) {
              return { ok: false, code: 'EMAIL_SEND_APPROVAL_REQUIRED' };
            }
            expect(configurable[TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]).toBe(approvalScope);
          }
          if (!attempt) throw new Error('Expected server-owned attempt');
          const reservation = {
            ...mailbox,
            operationId: `native-${requestId}`,
            attemptId: attempt.attemptId,
            digest: argumentsDigest,
            workSessionBinding: {
              operationId: attempt.operationId,
              attemptId: attempt.attemptId,
              toolCallId: attempt.toolCallId,
              workScope: { workId: attempt.workId, argumentsDigest: attempt.argumentsDigest },
            },
          };
          expect(await journal.reserve(reservation)).toBe('acquired');
          expect(await journal.bindWorkSessionAttempt(reservation, attempt.attemptId)).toBeTruthy();
          await journal.markDispatch(reservation);
          if (scenario === 'revoked') allowed = false;
          try {
            await attempt.beforeDispatch();
          } catch (error) {
            await journal.cancelBeforeProviderCall(reservation);
            if (scenario !== 'revoked') throw error;
            return { ok: false, code: 'EMAIL_SEND_ACCESS_DENIED' };
          }
          provider();
          if (scenario === 'unknown') return { ok: false, code: 'EMAIL_SEND_OUTCOME_UNCERTAIN' };
          await journal.complete(reservation);
          return { ok: true, status: 'sent' };
        },
      };
      await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
        const current = await runtime.registry.getRegistration(
          tenantId,
          descriptor.capabilityId,
          'send',
        );
        if (!current) {
          await runtime.registry.publishRegistration({
            tenantId,
            descriptor,
            enabled: true,
            expectedVersion: null,
          });
        }
        const input = {
          enabled: true,
          sendEnabled: true,
          sendPilotTenantId: tenantId,
          request,
          runtime,
          runId: requestId,
          conversationId,
          agents: [{ id: agentId, tools: [descriptor.toolName] }],
          responseLocals: {
            leafPrivateEmailWorkSessionSendPorts: new Map([[agentId, port]]),
          },
        };
        let execution = await createAgentChatCapabilityExecution(input);
        let callToolCallId = requestId;
        if (scenario === 'review-resume') {
          // First pass pauses for approval without reaching the synthetic provider.
          expect(provider).not.toHaveBeenCalled();
          const pendingCall = {
            toolName: descriptor.toolName,
            toolCallId: requestId,
            executingAgentId: agentId,
            arguments: {
              action: 'send',
              to: ['synthetic@example.test'],
              subject: 'Fixture',
              text: 'Fixture',
            },
            nativeInvocation: { sdkConfig: { toolCall: { id: requestId } } },
          };
          await expect(execution?.invoke(pendingCall)).rejects.toThrow(
            'EMAIL_SEND_APPROVAL_REQUIRED',
          );
          await expect(execution?.readReceipt(requestId)).resolves.toMatchObject({
            disposition: { status: 'rejected', effect: 'none' },
          });
          const resumed = { ...request, requestId: `${requestId}-resumed` };
          bindNativeDataScope(resumed, nativeDataScope);
          execution = await createAgentChatCapabilityExecution({ ...input, request: resumed });
          expect(execution?.requestId).toBe(resumed.requestId);
          expect(execution?.runId).toBe(input.runId);
          callToolCallId = `${requestId}-resumed`;
          expect(
            await mongoose.connection.db!.collection('capability_work_authorities').countDocuments({
              'emailSendEnrollment.runId': input.runId,
            }),
          ).toBe(1);
        }
        if (!execution) throw new Error('Expected a managed send execution');
        const call = {
          toolName: descriptor.toolName,
          toolCallId: callToolCallId,
          executingAgentId: agentId,
          arguments: {
            action: 'send',
            to: ['synthetic@example.test'],
            subject: 'Fixture',
            text: 'Fixture',
          },
          nativeInvocation: {
            sdkConfig: {
              toolCall: { id: callToolCallId },
              metadata: { executingAgentId: agentId },
              ...(scenario === 'review-resume' && {
                configurable: { [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: approvalScope },
              }),
            },
          },
        };
        if (scenario === 'accepted' || scenario === 'review-resume') {
          await expect(execution.invoke(call)).resolves.toMatchObject({
            ok: true,
            value: 'EMAIL_SEND_ACCEPTED',
          });
          await expect(execution.readReceipt(callToolCallId)).resolves.toMatchObject({
            disposition: { status: 'succeeded', effect: 'accepted' },
          });
        } else {
          await expect(execution.invoke(call)).rejects.toThrow();
          if (scenario === 'unknown') {
            await expect(execution.readReceipt(requestId)).resolves.toMatchObject({
              disposition: { status: 'uncertain', retry: 'reconcile_only' },
            });
          }
        }
        await execution.invoke(call).catch(() => undefined);
        expect(provider).toHaveBeenCalledTimes(scenario === 'revoked' ? 0 : 1);
      });
    },
  );

  it('fails closed before native sending when no runtime is available', async () => {
    const request = { requestId: 'send-with-read-runtime', user: { id: userId, tenantId } };
    bindNativeDataScope(request, nativeDataScope);
    const send = jest.fn();
    const input = {
      enabled: true,
      sendEnabled: true,
      sendPilotTenantId: tenantId,
      request,
      runId: 'send-with-read-runtime',
      conversationId,
      agents: [{ id: agentId, tools: ['leaf_private_email_send'] }],
      responseLocals: {
        leafPrivateEmailWorkSessionSendPorts: new Map([
          [
            agentId,
            {
              authorize: async () => undefined,
              canUseContext: async () => true,
              bindCapabilityAuthorization: () => undefined,
              send,
              workSession: {
                resolveAuthorizedMailbox: async () => ({
                  tenantId,
                  userId,
                  sessionId,
                  projectId: null,
                  conversationId,
                  mailboxId,
                  mailboxRevision,
                }),
                journal: {
                  resolveWorkSessionEvidence: jest.fn(),
                  readWorkSessionEvidence: jest.fn(),
                  recordWorkSessionRawCompletion: jest.fn(),
                  readWorkSessionRawCompletion: jest.fn(),
                },
              },
            },
          ],
        ]),
      },
    };
    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      await expect(createAgentChatCapabilityExecution(input)).rejects.toThrow(
        'CAPABILITY_AUTHORITY_UNAVAILABLE',
      );
      await expect(
        createAgentEmailCapabilityExecution({ ...input, sendEnabled: false }),
      ).resolves.toBeUndefined();
    });
    expect(send).not.toHaveBeenCalled();
  });
});

