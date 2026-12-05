import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type {
  CapabilityExecutionDescriptor,
  CapabilityExecutionScope,
} from 'librechat-data-provider';
import type { CapabilityEmailSendAclAuthority } from './capabilityWorkTransaction';
import type { CapabilityWorkExecutionAuthority } from './capabilityWork';
import { createCapabilityWorkSessionRuntime } from './capabilityWorkSessionRuntime';
import { tenantStorage } from '../config/tenantContext';

const tenantId = 'email-send-work-session-tenant';
const userId = 'email-send-work-session-user';
const nativeDataScope = { kind: 'tenant' as const, tenantId };
const conversationId = 'email-send-work-session-conversation';
const agentId = 'email-send-work-session-agent';
const requestId = 'email-send-work-session-request';
const toolCallId = 'email-send-work-session-tool-call';
const argumentsDigest = 'b'.repeat(64);
const descriptor: CapabilityExecutionDescriptor = {
  capabilityId: 'rc.email.message.send',
  revision: '1',
  operation: 'send',
  effect: 'write',
  executionRole: 'normal',
  sourceKind: 'local',
  sourceRef: 'private-email:local',
  sourceRevision: 'email-capability-worksession-v2',
  toolName: 'leaf_private_email_send',
  description: 'Send a user-authorized email through the private mailbox.',
  inputSchema: {
    type: 'object',
    properties: {
      to: { type: 'array', items: { type: 'string' } },
      subject: { type: 'string' },
      body: { type: 'string' },
    },
    required: ['to', 'subject', 'body'],
    additionalProperties: false,
  },
};
const limits = { maxRuns: 10, maxOperations: 10, maxAttempts: 10, cleanupReserve: 2 };

function assertOk<T>(
  result: { ok: true; value: T } | { ok: false; error: { code: string } },
): asserts result is { ok: true; value: T } {
  if (!result.ok) throw new Error(result.error.code);
}

function makeAuthorities(allowed: { value: boolean }, dispatchCalls: { value: number }) {
  const acl: CapabilityEmailSendAclAuthority = {
    async resolve(input) {
      if (!allowed.value) return { ok: false, error: { code: 'CAPABILITY_DISPATCH_DENIED' } };
      return {
        ok: true,
        value: {
          scope: { ...input.scope },
          agentIds: [...input.agentIds],
          descriptor: structuredClone(input.descriptor),
        },
      };
    },
  };
  const execution: CapabilityWorkExecutionAuthority = {
    async authorizeDispatch(input) {
      dispatchCalls.value += 1;
      return {
        ok: true,
        value: {
          scope: structuredClone(input.scope),
          operation: structuredClone(input.operation),
          attemptId: input.attempt.attemptId,
          argumentsDigest: input.attempt.argumentsDigest,
          authorityRef: input.authorityRef,
          authorizationRef: 'email-test-native-authorization',
        },
      };
    },
    async resolveOutcome(input) {
      return {
        ok: true,
        value: {
          scope: structuredClone(input.scope),
          operationId: input.operation.operationId,
          attemptId: input.attempt.attemptId,
          toolCallId: input.attempt.toolCallId,
          disposition: { status: 'succeeded', effect: 'accepted', retry: 'never' },
          evidenceRef: input.evidenceRef,
          argumentsDigest: input.attempt.argumentsDigest,
        },
      };
    },
    async resolveRawCompletion(input) {
      return {
        ok: true,
        value: {
          scope: structuredClone(input.scope),
          operationId: input.operation.operationId,
          attemptId: input.attempt.attemptId,
          toolCallId: input.attempt.toolCallId,
          evidenceRef: input.evidenceRef,
          argumentsDigest: input.attempt.argumentsDigest,
        },
      };
    },
  };
  return { acl, execution };
}

describe('Email send WorkSession runtime replica-set integration', () => {
  let mongoServer!: MongoMemoryReplSet;
  const runtime = createCapabilityWorkSessionRuntime(mongoose, limits);

  beforeAll(async () => {
    mongoServer = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongoServer.getUri('capability_email_send_work_session_test'));
    await tenantStorage.run({ tenantId, userId, nativeDataScope }, () =>
      runtime.initializeIndexes(),
    );
  });

  beforeEach(async () => {
    for (const collection of [
      'capability_registrations',
      'capability_work_authorities',
      'capability_work_runs',
      'capability_work_operations',
      'capability_work_attempts',
      'capability_work_receipts',
      'capability_work_raw_completions',
    ]) {
      await mongoose.connection.db!.collection(collection).deleteMany({});
    }
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  const scope = (runId: string): CapabilityExecutionScope => ({
    tenantId,
    userId,
    nativeDataScope,
    conversationId,
    runId,
  });

  async function publishEnabledRegistration() {
    await runtime.registry.publishRegistration({
      tenantId,
      descriptor,
      enabled: true,
      expectedVersion: null,
    });
  }

  it('requires an enabled exact Email descriptor and a fresh source ACL before enrollment', async () => {
    const baseScope = scope('email-send-work-session-denied-run');
    const access = { value: false };
    const authorities = makeAuthorities(access, { value: 0 });
    const key = { capabilityId: descriptor.capabilityId, operation: descriptor.operation };

    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      await runtime.registry.publishRegistration({
        tenantId,
        descriptor,
        enabled: false,
        expectedVersion: null,
      });
      const disabled = await runtime.registry.readRegistryEntry(tenantId, key);
      expect(disabled).not.toBeNull();
      if (!disabled) throw new Error('TEST_REGISTRATION_MISSING');
      const store = await runtime.createRequestStore({
        emailSendAclAuthority: authorities.acl,
        executionAuthority: authorities.execution,
      });
      const notEnabled = await store.enrollEmailSendWork({
        ...baseScope,
        agentIds: [agentId],
        descriptor,
      });
      expect(notEnabled).toEqual({ ok: false, error: { code: 'CAPABILITY_NOT_REGISTERED' } });
      expect(await runtime.registry.readRegistryEntry(tenantId, key)).toMatchObject({
        enabled: false,
        version: disabled.version,
      });

      await runtime.registry.publishRegistration({
        tenantId,
        descriptor,
        enabled: true,
        expectedVersion: disabled.version,
      });
      const denied = await store.enrollEmailSendWork({
        ...baseScope,
        agentIds: [agentId],
        descriptor,
      });
      expect(denied).toEqual({ ok: false, error: { code: 'CAPABILITY_DISPATCH_DENIED' } });
      expect(
        await mongoose.connection.db!.collection('capability_work_authorities').countDocuments(),
      ).toBe(0);
    });
  });

  it('persists exact Email enrollment and Hub operation receipt before native dispatch', async () => {
    const baseScope = scope('email-send-work-session-success-run');
    const access = { value: true };
    const dispatchCalls = { value: 0 };
    const authorities = makeAuthorities(access, dispatchCalls);

    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      await publishEnabledRegistration();
      const store = await runtime.createRequestStore({
        emailSendAclAuthority: authorities.acl,
        executionAuthority: authorities.execution,
      });
      const first = await store.enrollEmailSendWork({
        ...baseScope,
        agentIds: [agentId],
        descriptor,
      });
      assertOk(first);
      const replay = await store.enrollEmailSendWork({
        ...baseScope,
        agentIds: [agentId],
        descriptor,
      });
      assertOk(replay);
      expect(replay.value.work).toEqual(first.value.work);
      expect(first.value.work).toMatchObject({
        reference: { sourceRef: 'riverchat.email.send-work' },
        revision: '1',
      });

      const workScope = first.value;
      assertOk(await store.begin(workScope));
      const operation = await store.reserveOperation(workScope, {
        requestId,
        toolCallId,
        executingAgentId: agentId,
        descriptor,
      });
      assertOk(operation);
      const attempt = await store.admit(workScope, {
        operationId: operation.value.operationId,
        requestId,
        toolCallId,
        argumentsDigest,
      });
      assertOk(attempt);
      const permit = await store.readDispatchPermit(workScope, {
        requestId,
        toolCallId,
        argumentsDigest,
      });
      assertOk(permit);
      expect(permit.value.attemptId).toBe(attempt.value.attemptId);
      assertOk(
        await store.markDispatched(workScope, permit.value.attemptId, permit.value.invocationToken),
      );
      expect(dispatchCalls.value).toBe(1);

      const outcome = await store.complete(
        workScope,
        attempt.value.attemptId,
        'email-send-outcome-proof',
      );
      assertOk(outcome);
      expect(outcome.value.disposition).toEqual({
        status: 'succeeded',
        effect: 'accepted',
        retry: 'never',
      });
      const raw = await store.recordRawCompletion(
        workScope,
        attempt.value.attemptId,
        'email-send-raw-proof',
      );
      assertOk(raw);
      const readback = await store.readRawCompletion(
        workScope,
        attempt.value.attemptId,
        raw.value.evidenceRef,
      );
      assertOk(readback);
      expect(readback.value).toMatchObject({
        operationId: operation.value.operationId,
        attemptId: attempt.value.attemptId,
        toolCallId,
        argumentsDigest,
        rawRef: 'email-send-raw-proof',
        evidenceRef: raw.value.evidenceRef,
      });
    });
  });

  it('denies the final dispatch fence after Email ACL revocation', async () => {
    const baseScope = scope('email-send-work-session-revoked-run');
    const access = { value: true };
    const dispatchCalls = { value: 0 };
    const authorities = makeAuthorities(access, dispatchCalls);

    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      await publishEnabledRegistration();
      const store = await runtime.createRequestStore({
        emailSendAclAuthority: authorities.acl,
        executionAuthority: authorities.execution,
      });
      const enrolled = await store.enrollEmailSendWork({
        ...baseScope,
        agentIds: [agentId],
        descriptor,
      });
      assertOk(enrolled);
      const workScope = enrolled.value;
      assertOk(await store.begin(workScope));
      const operation = await store.reserveOperation(workScope, {
        requestId,
        toolCallId,
        executingAgentId: agentId,
        descriptor,
      });
      assertOk(operation);
      const attempt = await store.admit(workScope, {
        operationId: operation.value.operationId,
        requestId,
        toolCallId,
        argumentsDigest,
      });
      assertOk(attempt);
      const permit = await store.readDispatchPermit(workScope, {
        requestId,
        toolCallId,
        argumentsDigest,
      });
      assertOk(permit);
      access.value = false;
      const denied = await store.markDispatched(
        workScope,
        permit.value.attemptId,
        permit.value.invocationToken,
      );
      expect(denied).toEqual({ ok: false, error: { code: 'CAPABILITY_DISPATCH_DENIED' } });
      expect(dispatchCalls.value).toBe(0);
      const released = await store.releaseUndispatched(
        workScope,
        permit.value.attemptId,
        permit.value.invocationToken,
      );
      assertOk(released);
      expect(released.value.disposition).toMatchObject({
        status: 'rejected',
        effect: 'none',
        retry: 'after_correction',
      });
    });
  });
});
