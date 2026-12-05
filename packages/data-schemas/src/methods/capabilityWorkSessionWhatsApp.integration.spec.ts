import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import type {
  CapabilityExecutionDescriptor,
  CapabilityExecutionScope,
} from 'librechat-data-provider';
import type {
  CapabilityWhatsAppSendAclAuthority,
  CapabilityWhatsAppSendPublicationAuthority,
} from './capabilityWorkTransaction';
import type { CapabilityWorkExecutionAuthority } from './capabilityWork';
import { createCapabilityWorkSessionRuntime } from './capabilityWorkSessionRuntime';
import { tenantStorage } from '../config/tenantContext';

const tenantId = 'wa-work-session-tenant';
const userId = 'wa-work-session-user';
const nativeDataScope = { kind: 'tenant' as const, tenantId };
const conversationId = 'wa-work-session-conversation';
const agentId = 'wa-work-session-agent';
const requestId = 'wa-work-session-request';
const toolCallId = 'wa-work-session-tool-call';
const argumentsDigest = 'a'.repeat(64);
const descriptor: CapabilityExecutionDescriptor = {
  capabilityId: 'rc.whatsapp.message.send',
  revision: '1',
  operation: 'send',
  effect: 'write',
  executionRole: 'normal',
  sourceKind: 'api',
  sourceRef: 'whatsapp_assigned_company_line',
  sourceRevision: 'whatsapp-assigned-line-worksession-v2',
  toolName: 'leaf_company_whatsapp_send',
  description: 'Send one user-authorized WhatsApp message.',
  inputSchema: {
    type: 'object',
    properties: { groupId: { type: 'string' }, text: { type: 'string' } },
    required: ['groupId', 'text'],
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
  const acl: CapabilityWhatsAppSendAclAuthority = {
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
          authorizationRef: 'wa-test-native-authorization',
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

function makePublicationAuthority(allowed: {
  value: boolean;
}): CapabilityWhatsAppSendPublicationAuthority {
  return {
    async authorizePublication() {
      return allowed.value
        ? { ok: true, value: true }
        : { ok: false, error: { code: 'CAPABILITY_DISPATCH_DENIED' } };
    },
  };
}

describe('WhatsApp WorkSession runtime replica-set integration', () => {
  let mongoServer!: MongoMemoryReplSet;
  const runtime = createCapabilityWorkSessionRuntime(mongoose, limits);

  beforeAll(async () => {
    mongoServer = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongoServer.getUri('capability_whatsapp_work_session_test'));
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

  it('denies bootstrap without source permission, preserves disabled rows, and rejects descriptor drift', async () => {
    const runId = 'wa-work-session-publication-run';
    const baseScope = scope(runId);
    const denyPublication = makePublicationAuthority({ value: false });
    const key = { capabilityId: descriptor.capabilityId, operation: descriptor.operation };

    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      await expect(
        runtime.ensureWhatsAppSendPilotRegistration({
          ...baseScope,
          agentIds: [agentId],
          descriptor,
          publicationAuthority: denyPublication,
        }),
      ).rejects.toThrow('CAPABILITY_DISPATCH_DENIED');
      expect(await runtime.registry.readRegistryEntry(tenantId, key)).toBeNull();

      await runtime.registry.publishRegistration({
        tenantId,
        descriptor,
        enabled: false,
        expectedVersion: null,
      });
      const entry = await runtime.ensureWhatsAppSendPilotRegistration({
        ...baseScope,
        agentIds: [agentId],
        descriptor,
        publicationAuthority: makePublicationAuthority({ value: true }),
      });
      expect(entry.enabled).toBe(false);
      expect(await runtime.registry.readRegistryEntry(tenantId, key)).toMatchObject({
        enabled: false,
        version: 1,
      });
      await expect(
        runtime.ensureWhatsAppSendPilotRegistration({
          ...baseScope,
          agentIds: [agentId],
          descriptor: { ...descriptor, sourceRevision: 'mismatched-source' },
          publicationAuthority: makePublicationAuthority({ value: true }),
        }),
      ).rejects.toThrow('CAPABILITY_WHATSAPP_SEND_REGISTRATION_MISMATCH');
    });
  });

  it('resolves a concurrent missing-row publish by exact readback without replacing the winner', async () => {
    const runId = 'wa-work-session-publication-race';
    const baseScope = scope(runId);
    const authority = makePublicationAuthority({ value: true });
    const key = { capabilityId: descriptor.capabilityId, operation: descriptor.operation };

    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      const originalRead = runtime.registry.readRegistryEntry.bind(runtime.registry);
      let initialReads = 0;
      let releaseInitialReads!: () => void;
      const bothReadMissing = new Promise<void>((resolve) => {
        releaseInitialReads = resolve;
      });
      runtime.registry.readRegistryEntry = async (readTenantId, readKey) => {
        const entry = await originalRead(readTenantId, readKey);
        if (
          readTenantId === tenantId &&
          readKey.capabilityId === descriptor.capabilityId &&
          readKey.operation === descriptor.operation &&
          entry === null &&
          initialReads < 2
        ) {
          initialReads += 1;
          if (initialReads === 2) releaseInitialReads();
          await bothReadMissing;
        }
        return entry;
      };
      try {
        const entries = await Promise.all([
          runtime.ensureWhatsAppSendPilotRegistration({
            ...baseScope,
            agentIds: [agentId],
            descriptor,
            publicationAuthority: authority,
          }),
          runtime.ensureWhatsAppSendPilotRegistration({
            ...baseScope,
            agentIds: [agentId],
            descriptor,
            publicationAuthority: authority,
          }),
        ]);
        expect(entries).toEqual([
          expect.objectContaining({ enabled: true, version: 1 }),
          expect.objectContaining({ enabled: true, version: 1 }),
        ]);
        expect(await originalRead(tenantId, key)).toMatchObject({ enabled: true, version: 1 });
      } finally {
        runtime.registry.readRegistryEntry = originalRead;
      }
    });
  });

  it('persists enrollment, operation and attempt before one-use dispatch, then verifies outcome and raw completion', async () => {
    const baseScope = scope('wa-work-session-success-run');
    const access = { value: true };
    const dispatchCalls = { value: 0 };
    const authorities = makeAuthorities(access, dispatchCalls);

    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      const registration = await runtime.ensureWhatsAppSendPilotRegistration({
        ...baseScope,
        agentIds: [agentId],
        descriptor,
        publicationAuthority: makePublicationAuthority(access),
      });
      expect(registration.enabled).toBe(true);
      const store = await runtime.createRequestStore({
        whatsAppSendAclAuthority: authorities.acl,
        executionAuthority: authorities.execution,
      });
      const enrolled = await store.enrollWhatsAppSendWork({
        ...baseScope,
        agentIds: [agentId],
        descriptor,
      });
      assertOk(enrolled);
      const workScope = enrolled.value;
      expect(workScope.work.reference.sourceRef).toBe('riverchat.whatsapp.send-work');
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

      const outcome = await store.complete(workScope, attempt.value.attemptId, 'wa-outcome-proof');
      assertOk(outcome);
      expect(outcome.value.disposition).toEqual({
        status: 'succeeded',
        effect: 'accepted',
        retry: 'never',
      });
      const raw = await store.recordRawCompletion(
        workScope,
        attempt.value.attemptId,
        'wa-raw-proof',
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
        rawRef: 'wa-raw-proof',
        evidenceRef: raw.value.evidenceRef,
      });
    });
  });

  it('rechecks source permission before dispatch and does not call the dispatch authority after revocation', async () => {
    const baseScope = scope('wa-work-session-revoked-run');
    const access = { value: true };
    const dispatchCalls = { value: 0 };
    const authorities = makeAuthorities(access, dispatchCalls);

    await tenantStorage.run({ tenantId, userId, nativeDataScope }, async () => {
      await runtime.ensureWhatsAppSendPilotRegistration({
        ...baseScope,
        agentIds: [agentId],
        descriptor,
        publicationAuthority: makePublicationAuthority(access),
      });
      const store = await runtime.createRequestStore({
        whatsAppSendAclAuthority: authorities.acl,
        executionAuthority: authorities.execution,
      });
      const enrolled = await store.enrollWhatsAppSendWork({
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
    });
  });
});
