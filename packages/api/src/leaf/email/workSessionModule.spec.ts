import { createHash } from 'node:crypto';
import type {
  PrivateEmailReadEvidenceBinding,
  PrivateEmailReadOutcome,
} from '@librechat/data-schemas';
import type { CapabilityExecutionScope } from 'librechat-data-provider';
import type {
  PrivateEmailHubOperation,
  PrivateEmailHubOperationService,
  PrivateEmailHubRequestServices,
} from './workSessionModule';
import type { CapabilityModuleContext } from '../../mcp/capabilityModule';
import {
  privateEmailCapabilityModule,
  privateEmailModuleId,
  privateEmailReadCapabilityModule,
} from './workSessionModule';
import { createCapabilityModuleRegistry } from '../../mcp/capabilityModule';

const scope: CapabilityExecutionScope = {
  tenantId: 'tenant-a',
  userId: 'user-a',
  runId: 'run-a',
  conversationId: 'conversation-a',
  nativeDataScope: { kind: 'tenant', tenantId: 'native-a' },
};
const sourceValue = { messages: [{ uid: '1' }] };
const sourceResponseSha256 = createHash('sha256')
  .update(JSON.stringify(sourceValue), 'utf8')
  .digest('hex');

function services(
  overrides: Partial<PrivateEmailHubRequestServices['privateEmail']['operations']> = {},
) {
  const calls: Array<{ operation: PrivateEmailHubOperation; input: unknown }> = [];
  const readEvidence = {
    readOutcome: jest.fn(
      async (
        _binding: PrivateEmailReadEvidenceBinding,
        _evidenceRef: string,
      ): Promise<PrivateEmailReadOutcome | null> => ({
        folder: 'INBOX',
        uidValidity: '42',
        uids: ['1'],
        responseSha256: sourceResponseSha256,
      }),
    ),
    recordRawCompletion: jest.fn(
      async (
        _binding: PrivateEmailReadEvidenceBinding,
        _outcomeEvidenceRef: string,
      ): Promise<string | null> => 'private-email-read-raw:v1:raw-ref',
    ),
    resolveRawCompletion: jest.fn(
      async (_binding: PrivateEmailReadEvidenceBinding, _rawEvidenceRef: string) => ({
        outcomeEvidenceRef: 'private-email-read:v1:outcome-ref',
      }),
    ),
  };
  const makeBinding = (
    input: Parameters<PrivateEmailHubOperationService['execute']>[0],
    operation: 'search' | 'read',
  ): PrivateEmailReadEvidenceBinding => ({
    ...input.scope,
    sessionId: 'a'.repeat(64),
    projectId: null,
    mailboxId: 'mailbox-a',
    mailboxRevision: 1,
    workId: input.workId,
    operationId: input.operationId,
    attemptId: input.attemptId,
    toolCallId: input.toolCallId,
    argumentsDigest: input.argumentsDigest,
    operation,
  });
  const createService = (operation: PrivateEmailHubOperation) => {
    const verifyOutcomeEvidence = jest.fn(
      async (
        _input: Parameters<
          NonNullable<PrivateEmailHubOperationService['verifyOutcomeEvidence']>
        >[0],
      ) => true,
    );
    const service: PrivateEmailHubOperationService = {
      authorize: jest.fn(async () => true),
      execute: jest.fn(async (input) => {
        calls.push({ operation, input });
        await input.beforeDispatch();
        if (operation === 'search' || operation === 'read')
          return {
            binding: makeBinding(input, operation),
            outcomeEvidenceRef: `private-email-read:v1:${operation}-outcome`,
            dispatchStarted: true,
            value: {
              data: sourceValue,
              source: { responseSha256: sourceResponseSha256 },
            },
          };
        return {
          outcomeEvidenceRef: `email-outcome:${operation}`,
          rawEvidenceRef: `email-raw:${operation}`,
          dispatchStarted: true,
          value: { accepted: operation === 'send' },
        };
      }),
      verifyOutcomeEvidence,
    };
    return { service, verifyOutcomeEvidence };
  };
  const search = createService('search');
  const read = createService('read');
  const draftCreate = createService('draft.create');
  const draftUpdate = createService('draft.update');
  const send = createService('send');
  const serviceSet = {
    search: search.service,
    read: read.service,
    'draft.create': draftCreate.service,
    'draft.update': draftUpdate.service,
    send: send.service,
  } satisfies PrivateEmailHubRequestServices['privateEmail']['operations'];
  Object.assign(serviceSet, overrides);
  return {
    calls,
    requestServices: { privateEmail: { operations: serviceSet, readEvidence } },
    verifiers: { search: search.verifyOutcomeEvidence },
    readEvidence,
  };
}

function executionInput(operation: PrivateEmailHubOperation, args: Record<string, unknown>) {
  const toolCallId = `sdk-call-${operation}`;
  const executingAgentId = 'agent-a';
  return {
    arguments: args,
    workId: 'work-ref-a',
    argumentsDigest: 'b'.repeat(64),
    operationId: `operation-${operation}`,
    attemptId: `attempt-${operation}`,
    toolCallId,
    executingAgentId,
    nativeInvocation: {
      resolveExecutionContext: () => ({
        requestId: 'request-a',
        tenantId: scope.tenantId,
        userId: scope.userId,
        runId: scope.runId,
        conversationId: scope.conversationId,
        nativeDataScope: scope.nativeDataScope,
        toolCallId,
        executingAgentId,
      }),
    },
    beforeDispatch: async () => undefined,
  };
}

function moduleContext(requestServices: object): CapabilityModuleContext {
  return {
    tenantId: 'tenant-a',
    requestId: 'request-a',
    scope,
    requestServices,
  };
}

describe('Email WorkSession module', () => {
  test('defines all five source-owned capabilities with unique tool names', () => {
    expect(privateEmailCapabilityModule.moduleId).toBe(privateEmailModuleId);
    expect(privateEmailCapabilityModule.operations).toHaveLength(5);
    expect(
      new Set(privateEmailCapabilityModule.operations.map(({ descriptor }) => descriptor.toolName))
        .size,
    ).toBe(5);
    expect(
      privateEmailCapabilityModule.operations.map(({ descriptor }) => descriptor.capabilityId),
    ).toEqual([
      'rc.email.message.search',
      'rc.email.message.read',
      'rc.email.draft.create',
      'rc.email.draft.update',
      'rc.email.message.send',
    ]);
  });

  test('leaves Email read authorization to enrollment and the persisted dispatch fence', async () => {
    const fixture = services();
    const search = privateEmailReadCapabilityModule.operations.find(
      ({ descriptor }) => descriptor.operation === 'search',
    );
    expect(search).toBeDefined();
    const adapter = search!.createAdapter(moduleContext(fixture.requestServices));
    const authorize = fixture.requestServices.privateEmail.operations.search.authorize;

    await expect(
      adapter.authorize({ stage: 'dispatch', executingAgentId: 'agent-a' }),
    ).resolves.toBe(true);
    expect(authorize).not.toHaveBeenCalled();

    await expect(
      adapter.authorize({ stage: 'invocation', executingAgentId: 'agent-a' }),
    ).resolves.toBe(true);
    expect(authorize).not.toHaveBeenCalled();
  });

  test('routes read operations with exact WorkSession identity and seals distinct raw evidence', async () => {
    const fixture = services();
    const inputs: Record<'search' | 'read', Record<string, unknown>> = {
      search: { folder: 'INBOX', query: 'hello' },
      read: { folder: 'INBOX', uids: ['1'], uidValidity: '42' },
    };
    const readOperation = privateEmailCapabilityModule.operations.find(
      ({ descriptor }) => descriptor.operation === 'read',
    );
    expect(readOperation?.descriptor.revision).toBe('3');
    expect(
      readOperation?.createAdapter(moduleContext(fixture.requestServices)).parse({
        folder: 'INBOX',
        uid: '1',
      }),
    ).toMatchObject({ ok: false, code: 'CAPABILITY_ARGUMENTS_INVALID' });
    const resolveExecutionContext = jest.fn(
      ({ toolCallId, executingAgentId }: { toolCallId: string; executingAgentId: string }) => ({
        requestId: 'request-a',
        tenantId: scope.tenantId,
        userId: scope.userId,
        runId: scope.runId,
        conversationId: scope.conversationId,
        nativeDataScope: scope.nativeDataScope,
        toolCallId,
        executingAgentId,
      }),
    );
    const nativeInvocation = Object.freeze({ resolveExecutionContext });

    for (const operationName of Object.keys(inputs) as Array<'search' | 'read'>) {
      const operation = privateEmailCapabilityModule.operations.find(
        ({ descriptor }) => descriptor.operation === operationName,
      );
      expect(operation).toBeDefined();
      const adapter = operation!.createAdapter(moduleContext(fixture.requestServices));
      const input = inputs[operationName];
      expect(adapter.parse({ ...input, unexpected: true })).toEqual({
        ok: false,
        code: 'CAPABILITY_ARGUMENTS_INVALID',
      });
      const parsed = adapter.parse(input);
      if (!parsed.ok) throw new Error(`Valid ${operationName} fixture was rejected`);
      await expect(
        adapter.execute({
          ...executionInput(operationName, input),
          nativeInvocation,
        }),
      ).resolves.toMatchObject({
        outcomeEvidenceRef: `private-email-read:v1:${operationName}-outcome`,
        rawEvidenceRef: 'private-email-read-raw:v1:raw-ref',
        value: JSON.stringify({
          data: sourceValue,
          source: { responseSha256: sourceResponseSha256 },
        }),
      });
      const serviceInput = fixture.calls.find((call) => call.operation === operationName);
      expect(serviceInput).toMatchObject({
        operation: operationName,
        input: {
          scope,
          workId: 'work-ref-a',
          argumentsDigest: 'b'.repeat(64),
          operationId: `operation-${operationName}`,
          attemptId: `attempt-${operationName}`,
          toolCallId: `sdk-call-${operationName}`,
          nativeInvocation,
        },
      });
      expect(resolveExecutionContext).toHaveBeenCalledWith({
        toolCallId: `sdk-call-${operationName}`,
        executingAgentId: 'agent-a',
      });
    }
    expect(fixture.calls).toHaveLength(2);
    expect(fixture.readEvidence.readOutcome).toHaveBeenCalledTimes(2);
    expect(fixture.readEvidence.recordRawCompletion).toHaveBeenCalledTimes(2);
    expect(fixture.readEvidence.readOutcome.mock.invocationCallOrder[0]).toBeLessThan(
      fixture.readEvidence.recordRawCompletion.mock.invocationCallOrder[0],
    );
  });

  test('rejects a native context resolver bound to a different run before Email dispatch', async () => {
    const fixture = services();
    const search = privateEmailReadCapabilityModule.operations.find(
      ({ descriptor }) => descriptor.operation === 'search',
    );
    expect(search).toBeDefined();
    const adapter = search!.createAdapter(moduleContext(fixture.requestServices));
    await expect(
      adapter.execute({
        ...executionInput('search', { folder: 'INBOX', query: 'invoice' }),
        nativeInvocation: {
          resolveExecutionContext: () => ({
            requestId: 'request-a',
            tenantId: scope.tenantId,
            userId: scope.userId,
            runId: 'other-run',
            conversationId: scope.conversationId,
            nativeDataScope: scope.nativeDataScope,
            toolCallId: 'sdk-call-search',
            executingAgentId: 'agent-a',
          }),
        },
      }),
    ).rejects.toThrow('CAPABILITY_CONTEXT_MISMATCH');
    expect(fixture.calls).toHaveLength(0);
  });

  test('fails closed when request-scoped Email services or native evidence are absent', async () => {
    const operation = privateEmailCapabilityModule.operations[0];
    expect(() => operation.createAdapter(moduleContext({}))).toThrow(
      'EMAIL_HUB_NATIVE_ADAPTER_UNAVAILABLE',
    );
    const fixture = services({
      search: {
        authorize: async () => true,
        execute: async () => ({
          outcomeEvidenceRef: '',
          rawEvidenceRef: '',
          dispatchStarted: false,
        }),
        verifyOutcomeEvidence: async () => true,
      },
    });
    const missingEvidence = {
      privateEmail: { operations: fixture.requestServices.privateEmail.operations },
    };
    expect(() => operation.createAdapter(moduleContext(missingEvidence))).toThrow(
      'EMAIL_HUB_NATIVE_ADAPTER_UNAVAILABLE',
    );
    const adapter = operation.createAdapter(moduleContext(fixture.requestServices));
    await expect(
      adapter.execute({
        ...executionInput('search', { folder: 'INBOX', query: 'hello' }),
        nativeInvocation: undefined,
      }),
    ).rejects.toThrow('CAPABILITY_CONTEXT_REQUIRED');
  });

  test('does not report dispatch when the WorkSession fence rejects', async () => {
    const fixture = services();
    const operation = privateEmailCapabilityModule.operations[0];
    const adapter = operation.createAdapter(moduleContext(fixture.requestServices));
    const beforeDispatch = jest.fn(async () => {
      throw new Error('CAPABILITY_EXECUTION_DENIED');
    });

    await expect(
      adapter.execute({
        ...executionInput('search', { folder: 'INBOX', query: 'hello' }),
        beforeDispatch,
      }),
    ).rejects.toThrow('CAPABILITY_EXECUTION_DENIED');
    expect(beforeDispatch).toHaveBeenCalledTimes(1);
    expect(
      fixture.requestServices.privateEmail.operations.search.verifyOutcomeEvidence,
    ).not.toHaveBeenCalled();
  });

  test('rejects a mismatched source binding before outcome or raw evidence readback', async () => {
    const fixture = services({
      search: {
        authorize: async () => true,
        execute: async (input) => {
          await input.beforeDispatch();
          const { userId: _userId, ...binding } = {
            ...scope,
            sessionId: 'a'.repeat(64),
            projectId: null,
            mailboxId: 'mailbox-a',
            mailboxRevision: 1,
            workId: input.workId,
            operationId: input.operationId,
            attemptId: input.attemptId,
            toolCallId: input.toolCallId,
            argumentsDigest: input.argumentsDigest,
            operation: 'search' as const,
          };
          return {
            binding: { ...binding, userId: 'other-user' } as PrivateEmailReadEvidenceBinding,
            outcomeEvidenceRef: 'private-email-read:v1:mismatch',
            dispatchStarted: true,
          };
        },
      },
    });
    const operation = privateEmailCapabilityModule.operations[0];
    const adapter = operation.createAdapter(moduleContext(fixture.requestServices));

    await expect(
      adapter.execute(executionInput('search', { folder: 'INBOX', query: 'hello' })),
    ).rejects.toThrow('EMAIL_HUB_SOURCE_EVIDENCE_INVALID');
    expect(fixture.readEvidence.readOutcome).not.toHaveBeenCalled();
    expect(fixture.readEvidence.recordRawCompletion).not.toHaveBeenCalled();
  });

  test('does not seal raw completion when the source outcome is no longer readable', async () => {
    const fixture = services();
    fixture.readEvidence.readOutcome.mockResolvedValueOnce(null);
    const operation = privateEmailCapabilityModule.operations[0];
    const adapter = operation.createAdapter(moduleContext(fixture.requestServices));

    await expect(
      adapter.execute(executionInput('search', { folder: 'INBOX', query: 'hello' })),
    ).rejects.toThrow('EMAIL_HUB_SOURCE_EVIDENCE_INVALID');
    expect(fixture.readEvidence.readOutcome).toHaveBeenCalledTimes(1);
    expect(fixture.readEvidence.recordRawCompletion).not.toHaveBeenCalled();
  });

  test('does not return a response whose content digest disagrees with source evidence', async () => {
    const fixture = services();
    const search = fixture.requestServices.privateEmail.operations.search!;
    jest.spyOn(search, 'execute').mockImplementationOnce(async (input) => {
      await input.beforeDispatch();
      const binding: PrivateEmailReadEvidenceBinding = {
        ...scope,
        sessionId: 'a'.repeat(64),
        projectId: null,
        mailboxId: 'mailbox-a',
        mailboxRevision: 1,
        workId: input.workId,
        operationId: input.operationId,
        attemptId: input.attemptId,
        toolCallId: input.toolCallId,
        argumentsDigest: input.argumentsDigest,
        operation: 'search',
      };
      return {
        binding,
        outcomeEvidenceRef: 'private-email-read:v1:tampered-result',
        dispatchStarted: true,
        value: {
          data: { messages: [{ uid: '2' }] },
          source: { responseSha256: sourceResponseSha256 },
        },
      };
    });
    const operation = privateEmailCapabilityModule.operations[0];
    const adapter = operation.createAdapter(moduleContext(fixture.requestServices));

    await expect(
      adapter.execute(executionInput('search', { folder: 'INBOX', query: 'hello' })),
    ).rejects.toThrow('EMAIL_HUB_SOURCE_EVIDENCE_INVALID');
    expect(fixture.readEvidence.readOutcome).toHaveBeenCalledTimes(1);
    expect(fixture.readEvidence.recordRawCompletion).not.toHaveBeenCalled();
  });

  test('rejects source evidence that claims dispatch without a granted Hub fence', async () => {
    const fixture = services({
      search: {
        authorize: async () => true,
        execute: async () => ({
          outcomeEvidenceRef: 'email-outcome:invalid',
          rawEvidenceRef: 'email-raw:invalid',
          dispatchStarted: true,
        }),
        verifyOutcomeEvidence: jest.fn(async () => true),
      },
    });
    const operation = privateEmailCapabilityModule.operations[0];
    const adapter = operation.createAdapter(moduleContext(fixture.requestServices));

    await expect(
      adapter.execute({
        ...executionInput('search', { folder: 'INBOX', query: 'hello' }),
        beforeDispatch: async () => undefined,
      }),
    ).rejects.toThrow('EMAIL_HUB_SOURCE_EVIDENCE_INVALID');
    expect(
      fixture.requestServices.privateEmail.operations.search.verifyOutcomeEvidence,
    ).not.toHaveBeenCalled();
  });
});

test('mounts only the exact enabled local Email descriptors', async () => {
  const registry = createCapabilityModuleRegistry([privateEmailReadCapabilityModule]);
  const { requestServices } = services();
  const descriptors = privateEmailReadCapabilityModule.operations.map(
    ({ descriptor }) => descriptor,
  );
  expect(descriptors.map(({ revision }) => revision)).toEqual(['4', '3']);
  for (const descriptor of descriptors) {
    expect(descriptor).toMatchObject({
      sourceKind: 'local',
      sourceRef: 'private-email:local',
      sourceRevision: 'email-capability-worksession-v2',
    });
  }

  const mount = (override: Partial<(typeof descriptors)[number]>) =>
    registry.mount({
      ...moduleContext(requestServices),
      moduleId: privateEmailModuleId,
      registrations: {
        getRegistration: async (_tenantId, capabilityId, operation) => {
          const descriptor = descriptors.find(
            (entry) => entry.capabilityId === capabilityId && entry.operation === operation,
          );
          return descriptor
            ? { descriptor: { ...descriptor, ...override }, version: 1, enabled: true }
            : null;
        },
      },
    });

  const mounted = await mount({});
  expect(mounted).toMatchObject({ ok: true, descriptors: expect.arrayContaining(descriptors) });
  if (mounted.ok) expect(mounted.descriptors).toHaveLength(2);
  for (const mismatch of [
    { sourceKind: 'mcp' as const },
    { sourceRef: 'private-email:mcp' },
    { sourceRevision: 'email-capability-worksession-v1' },
    { revision: '99' },
  ]) {
    await expect(mount(mismatch)).resolves.toMatchObject({ ok: false });
  }
});
