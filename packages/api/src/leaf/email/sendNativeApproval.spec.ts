import { ZodError } from 'zod';
import { logger } from '@librechat/data-schemas';
import type {
  PrivateEmailStoredApproval,
  PrivateEmailStoredReview,
  PrivateEmailReviewIdentity,
} from '@librechat/data-schemas';
import type { Agents } from 'librechat-data-provider';
import {
  bindConsumedActionApprovals,
  digestActionApprovalArguments,
  mergeActionApprovalHooks,
  resolveConsumedActionSourceReceipt,
  resolveActionApproval,
  privateEmailSendActionToolName,
} from '../../actionGovernance/approval';
import { bindPrivateEmailNativeApproval } from './sendNativeApproval';

const scope = {
  tenantId: 'email-tenant',
  generationTenantId: 'email-tenant',
  userId: 'mailbox-owner',
  conversationId: 'email-conversation',
  runEpoch: 1000,
  assistantMessageId: 'email-approval-message',
};
const args = {
  action: 'send',
  to: ['customer@example.test'],
  cc: [],
  bcc: [],
  subject: 'Quotation',
  text: 'Synthetic quotation only',
  attachments: [],
};
const expected = {
  tenantId: scope.tenantId,
  userId: scope.userId,
  projectId: 'project-1',
  conversationId: scope.conversationId,
  mailboxId: 'mailbox-1',
  approvalDigest: 'a'.repeat(64),
  generation: {
    responseMessageId: scope.assistantMessageId,
    generationCreatedAt: scope.runEpoch,
  },
  policyVersion: 7,
  policyGroupId: 'group-1',
  policyDigest: 'b'.repeat(64),
};
const pending = (): Agents.PendingAction => ({
  actionId: 'native-action-1',
  streamId: scope.conversationId,
  conversationId: scope.conversationId,
  responseMessageId: scope.assistantMessageId,
  createdAt: 1500,
  payload: {
    type: 'tool_approval',
    action_requests: [
      { tool_call_id: 'email-call-1', name: privateEmailSendActionToolName, arguments: args },
    ],
    review_configs: [
      {
        tool_call_id: 'email-call-1',
        action_name: privateEmailSendActionToolName,
        allowed_decisions: ['approve', 'reject', 'edit'],
      },
    ],
  },
});
const claim = () => ({
  userId: scope.userId,
  tenantId: scope.generationTenantId,
  streamId: scope.conversationId,
  conversationId: scope.conversationId,
  createdAt: scope.runEpoch,
  lastActiveAt: 2000,
  status: 'running',
  providerExecutionId: 'email-native-run',
  responseMessageId: scope.assistantMessageId,
});

function setup(expectation = expected) {
  const response = {};
  const stored: PrivateEmailStoredApproval[] = [];
  const reviews = new Map<string, PrivateEmailStoredReview>();
  const identityKey = (identity: PrivateEmailReviewIdentity) => JSON.stringify(identity);
  const prepareReview = jest.fn(async () => ({
    review: { decision: 'ask' as const },
    expectation,
    crsAssessment: {
      decision: 'requires_approval' as const,
      report: { reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD', score: 20, threshold: 16 },
    },
  }));
  const store = {
    recordReview: jest.fn(async (review: PrivateEmailStoredReview) => {
      const identity: PrivateEmailReviewIdentity = {
        tenantId: review.tenantId,
        userId: review.userId,
        responseMessageId: review.responseMessageId,
        generationCreatedAt: review.generationCreatedAt,
        toolCallId: review.toolCallId,
      };
      const key = identityKey(identity);
      const existing = reviews.get(key);
      if (existing && JSON.stringify(existing) !== JSON.stringify(review))
        throw new Error('EMAIL_APPROVAL_REVIEW_CONFLICT');
      reviews.set(key, review);
    }),
    readReview: jest.fn(
      async (identity: PrivateEmailReviewIdentity) => reviews.get(identityKey(identity)) ?? null,
    ),
    finalizeReview: jest.fn(
      async (identity: PrivateEmailReviewIdentity, receipt: PrivateEmailStoredApproval) => {
        if (!reviews.has(identityKey(identity))) throw new Error('EMAIL_APPROVAL_REVIEW_MISSING');
        if (!stored.some((item) => item.receiptId === receipt.receiptId)) stored.push(receipt);
      },
    ),
  };
  bindPrivateEmailNativeApproval(response, {
    tenantId: scope.tenantId,
    userId: scope.userId,
    store,
    prepareReview,
  });
  return { response, store, stored, prepareReview };
}

async function createNativeApproval(
  response: object,
  store: ReturnType<typeof setup>['store'],
  decision: 'approve' | 'reject' = 'approve',
) {
  const [hook] = mergeActionApprovalHooks(response, [], scope)!;
  const reviewed = await hook.hook(
    {
      hook_event_name: 'PreToolUse',
      runId: 'synthetic-run',
      toolName: privateEmailSendActionToolName,
      toolInput: args,
      toolUseId: 'email-call-1',
    },
    new AbortController().signal,
  );
  expect(reviewed).toMatchObject({
    decision: 'ask',
    allowedDecisions: ['approve', 'reject', 'edit'],
  });
  // The native decision resumes in a fresh response/request; recover review state from storage.
  const resumedResponse = {};
  bindPrivateEmailNativeApproval(resumedResponse, {
    tenantId: scope.tenantId,
    userId: scope.userId,
    store,
    prepareReview: async () => ({ review: { decision: 'deny' as const }, expectation: null }),
  });
  await bindConsumedActionApprovals(
    resumedResponse,
    {
      ...scope,
      claimWon: true,
      providerExecutionId: 'email-native-run',
      pendingAction: pending(),
      decisions: { 'email-call-1': { type: decision } },
    },
    async () => claim(),
  );
}

test('native approval creates a durable, owner-bound receipt for the exact CRS/MIME digest', async () => {
  const { response, store, stored, prepareReview } = setup();
  await createNativeApproval(response, store);
  expect(prepareReview).toHaveBeenCalledTimes(1);
  expect(store.recordReview).toHaveBeenCalledTimes(1);
  expect(store.readReview).toHaveBeenCalledTimes(1);
  expect(store.finalizeReview).toHaveBeenCalledTimes(1);
  expect(stored[0]).toMatchObject({
    tenantId: scope.tenantId,
    userId: scope.userId,
    projectId: expected.projectId,
    conversationId: scope.conversationId,
    mailboxId: expected.mailboxId,
    approvalDigest: expected.approvalDigest,
    responseMessageId: scope.assistantMessageId,
    generationCreatedAt: scope.runEpoch,
    policyVersion: expected.policyVersion,
    policyGroupId: expected.policyGroupId,
    policyDigest: expected.policyDigest,
    decision: 'approve',
    receiptId: expect.any(String),
  });
  expect(stored[0].receiptId).toHaveLength(64);
  expect(JSON.stringify(stored[0])).not.toContain(args.text);
});

test.each(['approve', 'edit'] as const)(
  'binds a pending email with omitted optional fields through %s and resume',
  async (decision) => {
    const { response, store } = setup();
    const proposed = { action: 'send', to: args.to, subject: args.subject, text: args.text };
    const [hook] = mergeActionApprovalHooks(response, [], scope)!;
    await expect(
      hook.hook(
        {
          hook_event_name: 'PreToolUse',
          runId: 'synthetic-run',
          toolName: privateEmailSendActionToolName,
          toolInput: proposed,
          toolUseId: 'email-call-1',
        },
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ decision: 'ask' });
    const pendingAction = pending();
    if (pendingAction.payload.type !== 'tool_approval') throw new Error('Unexpected payload');
    pendingAction.payload.action_requests[0].arguments = proposed;
    const finalArguments =
      decision === 'edit'
        ? { ...proposed, cc: [], bcc: [], attachments: [], text: 'Edited synthetic content' }
        : proposed;
    const selected =
      decision === 'edit'
        ? { type: 'edit' as const, updatedInput: finalArguments }
        : { type: 'approve' as const };
    await bindConsumedActionApprovals(
      response,
      {
        ...scope,
        claimWon: true,
        providerExecutionId: 'email-native-run',
        pendingAction,
        decisions: { 'email-call-1': selected },
      },
      async () => claim(),
    );
    const receipt = resolveActionApproval(response, {
      ...scope,
      toolCallId: 'email-call-1',
      toolName: privateEmailSendActionToolName,
      arguments: finalArguments,
    });
    expect(receipt.proposedArgumentsDigest).toBe(digestActionApprovalArguments(proposed));
    expect(receipt.argumentsDigest).toBe(digestActionApprovalArguments(finalArguments));
    expect(store.finalizeReview).toHaveBeenCalledTimes(decision === 'approve' ? 1 : 0);
  },
);

test('approval persistence failure stays denied and exposes the computed CRS result', async () => {
  const { response, store } = setup();
  store.recordReview.mockRejectedValue(new Error('EMAIL_APPROVAL_STORE_UNAVAILABLE'));
  const log = jest.spyOn(logger, 'error').mockReturnValue(logger);
  const [hook] = mergeActionApprovalHooks(response, [], scope)!;

  const result = await hook.hook(
    {
      hook_event_name: 'PreToolUse',
      runId: 'synthetic-run',
      toolName: privateEmailSendActionToolName,
      toolInput: args,
      toolUseId: 'email-call-1',
    },
    new AbortController().signal,
  );

  expect(result).toMatchObject({ decision: 'deny' });
  expect(result?.reason).toContain('EMAIL_SEND_APPROVAL_UNAVAILABLE');
  expect(result?.reason).toContain(
    'CRS score 20 · review threshold 16 · CRS_SCORE_ABOVE_THRESHOLD',
  );
  expect(result?.reason).not.toContain(args.text);
  expect(log).toHaveBeenCalledWith(
    '[PrivateEmailApproval] Review persistence failed: EMAIL_APPROVAL_STORE_UNAVAILABLE',
  );
  expect(JSON.stringify(log.mock.calls)).not.toContain(args.text);
  log.mockRestore();
});

test.each([
  [new ZodError([]), 'EMAIL_APPROVAL_REVIEW_INVALID'],
  [
    Object.assign(new Error('sensitive detail'), { name: 'MongoServerError', code: 13 }),
    'EMAIL_APPROVAL_DATABASE_UNAUTHORIZED',
  ],
  [
    Object.assign(new Error('sensitive detail'), { name: 'MongoServerError', code: 64 }),
    'EMAIL_APPROVAL_DATABASE_WRITE_CONCERN',
  ],
  [
    Object.assign(new Error('sensitive detail'), { name: 'MongoServerError', code: 121 }),
    'EMAIL_APPROVAL_DATABASE_DOCUMENT_INVALID',
  ],
  [
    Object.assign(new Error('sensitive detail'), { name: 'MongoServerError', code: 999 }),
    'EMAIL_APPROVAL_DATABASE_WRITE_FAILED',
  ],
  [
    Object.assign(new Error('sensitive detail'), { name: 'MongoServerSelectionError' }),
    'EMAIL_APPROVAL_DATABASE_UNREACHABLE',
  ],
])('classifies review write errors without exposing their details', async (error, code) => {
  const { response, store } = setup();
  store.recordReview.mockRejectedValue(error);
  const log = jest.spyOn(logger, 'error').mockReturnValue(logger);
  try {
    const [hook] = mergeActionApprovalHooks(response, [], scope)!;
    const result = await hook.hook(
      {
        hook_event_name: 'PreToolUse',
        runId: 'synthetic-run',
        toolName: privateEmailSendActionToolName,
        toolInput: args,
        toolUseId: 'email-call-1',
      },
      new AbortController().signal,
    );
    expect(result).toMatchObject({ decision: 'deny' });
    expect(log).toHaveBeenCalledWith(`[PrivateEmailApproval] Review persistence failed: ${code}`);
    expect(JSON.stringify(log.mock.calls)).not.toContain('sensitive detail');
  } finally {
    log.mockRestore();
  }
});

test.each([false, true])(
  'keeps only the original matching review on replay (changed: %s)',
  async (changed) => {
    const { response, prepareReview } = setup();
    const [hook] = mergeActionApprovalHooks(response, [], scope)!;
    const input = {
      hook_event_name: 'PreToolUse' as const,
      runId: 'synthetic-run',
      toolName: privateEmailSendActionToolName,
      toolInput: args,
      toolUseId: 'email-call-1',
    };
    const signal = new AbortController().signal;
    expect(await hook.hook(input, signal)).toMatchObject({ decision: 'ask' });
    prepareReview.mockResolvedValueOnce({
      review: { decision: 'ask' },
      expectation: changed ? { ...expected, approvalDigest: 'c'.repeat(64) } : expected,
      crsAssessment: {
        decision: 'requires_approval',
        report: { reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD', score: 31, threshold: 16 },
      },
    });
    const replay = await hook.hook(input, signal);
    expect(replay).toMatchObject({ decision: changed ? 'deny' : 'ask' });
    expect(replay?.reason).toContain(changed ? 'EMAIL_SEND_APPROVAL_UNAVAILABLE' : 'CRS score 20');
  },
);

test('rejection is recorded but never becomes a consumable approval', async () => {
  const { response, store, stored } = setup();
  await createNativeApproval(response, store, 'reject');
  expect(store.finalizeReview).toHaveBeenCalledTimes(1);
  expect(stored[0].decision).toBe('reject');
});

test('a prepared receipt cannot cross owner, project, conversation, generation or tool arguments', async () => {
  const wrongOwner = setup({ ...expected, userId: 'other-user' });
  const [ownerHook] = mergeActionApprovalHooks(wrongOwner.response, [], scope)!;
  await expect(
    ownerHook.hook(
      {
        hook_event_name: 'PreToolUse',
        runId: 'synthetic-run',
        toolName: privateEmailSendActionToolName,
        toolInput: args,
        toolUseId: 'email-call-1',
      },
      new AbortController().signal,
    ),
  ).resolves.toMatchObject({ decision: 'deny' });
  expect(wrongOwner.store.recordReview).not.toHaveBeenCalled();

  const { response, store } = setup();
  const [hook] = mergeActionApprovalHooks(response, [], scope)!;
  await hook.hook(
    {
      hook_event_name: 'PreToolUse',
      runId: 'synthetic-run',
      toolName: privateEmailSendActionToolName,
      toolInput: args,
      toolUseId: 'email-call-1',
    },
    new AbortController().signal,
  );
  await expect(
    bindConsumedActionApprovals(
      response,
      {
        ...scope,
        claimWon: true,
        providerExecutionId: 'email-native-run',
        pendingAction: pending(),
        decisions: { 'email-call-1': { type: 'approve' } },
      },
      async () => claim(),
    ),
  ).resolves.toBeUndefined();
  expect(store.finalizeReview).toHaveBeenCalledWith(
    expect.objectContaining({ toolCallId: 'email-call-1' }),
    expect.objectContaining({ approvalDigest: expected.approvalDigest }),
  );
});

test('pre-review rejects changing protected attachments', async () => {
  const { response, store } = setup();
  const [hook] = mergeActionApprovalHooks(response, [], scope)!;
  await hook.hook(
    {
      hook_event_name: 'PreToolUse',
      runId: 'synthetic-run',
      toolName: privateEmailSendActionToolName,
      toolInput: args,
      toolUseId: 'email-call-1',
    },
    new AbortController().signal,
  );
  await expect(
    bindConsumedActionApprovals(
      response,
      {
        ...scope,
        claimWon: true,
        providerExecutionId: 'email-native-run',
        pendingAction: pending(),
        decisions: {
          'email-call-1': {
            type: 'edit',
            updatedInput: { ...args, attachments: [{ fileId: 'other', version: '1' }] },
          },
        },
      },
      async () => claim(),
    ),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_CONFLICT' });
  expect(store.finalizeReview).not.toHaveBeenCalled();
  expect(digestActionApprovalArguments(args)).toMatch(/^[a-f0-9]{64}$/);
});

test('retains original recipients while binding edited recipients and content to the decision', async () => {
  const { response } = setup();
  const [hook] = mergeActionApprovalHooks(response, [], scope)!;
  await hook.hook(
    {
      hook_event_name: 'PreToolUse',
      runId: 'run',
      toolName: privateEmailSendActionToolName,
      toolInput: args,
      toolUseId: 'email-call-1',
    },
    new AbortController().signal,
  );
  const updatedInput = {
    ...args,
    to: ['new@example.test'],
    cc: ['copy@example.test'],
    subject: 'Revised',
    text: '',
  };
  await bindConsumedActionApprovals(
    response,
    {
      ...scope,
      claimWon: true,
      providerExecutionId: 'email-native-run',
      pendingAction: pending(),
      decisions: { 'email-call-1': { type: 'edit', updatedInput } },
    },
    async () => claim(),
  );
  const receipt = resolveConsumedActionSourceReceipt(response, scope.userId, 'email-call-1');
  expect(receipt?.emailOriginalText).toMatchObject({
    to: args.to,
    cc: args.cc,
    bcc: args.bcc,
    subject: args.subject,
    text: args.text,
  });
  expect(receipt?.emailEditedArguments).toEqual(updatedInput);
  expect(receipt?.argumentsDigest).toBe(digestActionApprovalArguments(updatedInput));
});

test.each([
  { ...args, to: ['invalid address'] },
  { ...args, to: [] },
  { ...args, attachments: [{ fileId: 'different', version: '1' }] },
])('rejects malformed recipients or changes to protected attachments', async (updatedInput) => {
  const { response } = setup();
  const [hook] = mergeActionApprovalHooks(response, [], scope)!;
  await hook.hook(
    {
      hook_event_name: 'PreToolUse',
      runId: 'run',
      toolName: privateEmailSendActionToolName,
      toolInput: args,
      toolUseId: 'email-call-1',
    },
    new AbortController().signal,
  );
  await expect(
    bindConsumedActionApprovals(
      response,
      {
        ...scope,
        claimWon: true,
        providerExecutionId: 'email-native-run',
        pendingAction: pending(),
        decisions: { 'email-call-1': { type: 'edit', updatedInput } },
      },
      async () => claim(),
    ),
  ).rejects.toThrow();
});
