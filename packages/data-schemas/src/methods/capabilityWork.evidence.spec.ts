import type {
  CapabilityExecutionDescriptor,
  CapabilityExecutionWorkScope,
} from 'librechat-data-provider';
import type { CapabilityWorkAttempt } from './capabilityWork';
import {
  assertCapabilityWorkAuthorities,
  validateOutcomeProofBinding,
  validateRawProofBinding,
} from './capabilityWork';

const scope: CapabilityExecutionWorkScope = {
  tenantId: 'tenant-1',
  userId: 'user-1',
  runId: 'run-1',
  conversationId: 'conversation-1',
  nativeDataScope: { kind: 'absent' },
  work: {
    reference: { sourceRef: 'human-work-source', referenceId: 'human-work-1' },
    revision: 'revision-1',
  },
};

const descriptor: CapabilityExecutionDescriptor = {
  capabilityId: 'fixture.read',
  revision: '1',
  operation: 'read',
  effect: 'read',
  executionRole: 'normal',
  sourceKind: 'api',
  sourceRef: 'fixture-source',
  sourceRevision: 'source-revision-1',
  toolName: 'fixture_read',
  description: 'Unit contract fixture',
  inputSchema: { type: 'object' },
};
const { description: _description, inputSchema: _inputSchema, ...descriptorIdentity } = descriptor;
const operation = {
  operationId: 'operation-1',
  stepReferenceId: 'step-1',
  executingAgentId: 'agent-1',
  descriptor: descriptorIdentity,
  nativeRetry: { kind: 'unsupported' as const },
};
const attempt: CapabilityWorkAttempt = {
  operationId: operation.operationId,
  requestId: 'request-1',
  toolCallId: 'tool-call-1',
  argumentsDigest: 'a'.repeat(64),
  attemptId: 'attempt-1',
  runId: scope.runId,
  registrationVersion: 1,
  dispatched: true,
  dispatchAuthorizationRef: 'dispatch-authorization-1',
  rawCompletion: { state: 'pending' },
};
const context = { scope, operation, attempt, authorityRef: 'work-authority-1' };
const evidenceRef = 'source-evidence:opaque-1';
const outcomeProof = {
  scope,
  operationId: operation.operationId,
  attemptId: attempt.attemptId,
  toolCallId: attempt.toolCallId,
  disposition: { status: 'succeeded', effect: 'none', retry: 'never' } as const,
  evidenceRef,
  argumentsDigest: attempt.argumentsDigest,
};
const rawProof = {
  scope,
  operationId: operation.operationId,
  attemptId: attempt.attemptId,
  toolCallId: attempt.toolCallId,
  evidenceRef,
  argumentsDigest: attempt.argumentsDigest,
};

describe('WorkSession source proof binding', () => {
  test('requires all original-work, operation and source-evidence authority methods', () => {
    expect(() =>
      assertCapabilityWorkAuthorities({
        authority: { resolve() {} },
        operationAuthority: { resolve() {} },
        executionAuthority: {
          authorizeDispatch() {},
          resolveOutcome() {},
        },
      }),
    ).toThrow('CAPABILITY_WORK_AUTHORITY_UNAVAILABLE');

    expect(() =>
      assertCapabilityWorkAuthorities({
        authority: { resolve() {} },
        operationAuthority: { resolve() {} },
        executionAuthority: {
          authorizeDispatch() {},
          resolveOutcome() {},
          resolveRawCompletion() {},
        },
      }),
    ).not.toThrow();
  });

  test('accepts outcome and raw proofs only when they identify the same persisted attempt', () => {
    expect(validateOutcomeProofBinding(context, evidenceRef, outcomeProof)).toEqual(outcomeProof);
    expect(validateRawProofBinding(context, evidenceRef, rawProof)).toEqual(rawProof);
  });

  test('accepts proofs when the trusted context scope crossed structuredClone', () => {
    const clonedContext = { ...context, scope: structuredClone(scope) };
    expect(validateOutcomeProofBinding(clonedContext, evidenceRef, outcomeProof)).toEqual(
      outcomeProof,
    );
    expect(validateRawProofBinding(clonedContext, evidenceRef, rawProof)).toEqual(rawProof);
  });

  test.each([
    ['work scope', { ...outcomeProof, scope: { ...scope, userId: 'other-user' } }],
    ['operation', { ...outcomeProof, operationId: 'other-operation' }],
    ['attempt', { ...outcomeProof, attemptId: 'other-attempt' }],
    ['tool call', { ...outcomeProof, toolCallId: 'other-tool-call' }],
    ['evidence reference', { ...outcomeProof, evidenceRef: 'other-evidence' }],
    ['argument digest', { ...outcomeProof, argumentsDigest: 'b'.repeat(64) }],
    [
      'missing tool call',
      Object.fromEntries(Object.entries(outcomeProof).filter(([key]) => key !== 'toolCallId')),
    ],
  ])('rejects an outcome proof with a mismatched %s', (_name, candidate) => {
    expect(validateOutcomeProofBinding(context, evidenceRef, candidate)).toBeUndefined();
  });

  test('rejects raw completion when its source record names another tool call', () => {
    expect(
      validateRawProofBinding(context, evidenceRef, { ...rawProof, toolCallId: 'other-tool-call' }),
    ).toBeUndefined();
  });

  test('rejects malformed proof values as a typed binding failure instead of throwing', () => {
    expect(
      validateOutcomeProofBinding(context, evidenceRef, { ...outcomeProof, extra: true }),
    ).toBeUndefined();
    expect(validateRawProofBinding(context, evidenceRef, null)).toBeUndefined();
  });
});
