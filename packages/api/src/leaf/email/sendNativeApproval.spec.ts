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
  privateEmailSendActionToolName,
  resolveConsumedActionSourceReceipt,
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
  const prepareReview = jest.fn(async (input?: { toolInput: unknown }) => {
    const editedText =
      input?.toolInput != null && typeof input.toolInput === 'object'
        ? (input.toolInput as { text?: unknown }).text
        : undefined;
    return {
      review: { decision: 'ask' as const },
      expectation:
        editedText === 'Human final email text'
          ? { ...expectation, approvalDigest: 'c'.repeat(64) }
          : expectation,
    };
  });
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
  decision: 'approve' | 'reject' | 'edit' = 'approve',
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
      decisions: {
        'email-call-1':
          decision === 'edit'
            ? {
                type: 'edit',
                updatedInput: {
                  ...args,
                  to: ['edited@example.test'],
                  subject: 'Human final subject',
                  text: 'Human final email text',
                },
              }
            : { type: decision },
      },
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

test('records approval for the exact human-edited email content', async () => {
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
  await bindConsumedActionApprovals(
    response,
    {
      ...scope,
      claimWon: true,
      providerExecutionId: 'email-native-run',
      pendingAction: pending(),
      decisions: {
        'email-call-1': {
          type: 'edit',
          updatedInput: {
            ...args,
            to: ['edited@example.test'],
            subject: 'Human final subject',
            text: 'Human final email text',
          },
        },
      },
    },
    async () => claim(),
  );
  expect(store.finalizeReview).toHaveBeenCalledWith(
    expect.objectContaining({ toolCallId: 'email-call-1' }),
    expect.objectContaining({ approvalDigest: 'c'.repeat(64), decision: 'approve' }),
    digestActionApprovalArguments(args),
  );
  expect(resolveConsumedActionSourceReceipt(response, scope.userId)?.finalArguments).toMatchObject({
    to: ['edited@example.test'],
    subject: 'Human final subject',
    text: 'Human final email text',
  });
  expect(digestActionApprovalArguments(args)).toMatch(/^[a-f0-9]{64}$/);
});

test('rejects edits that change protected email action or attachments', async () => {
  const { response } = setup();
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
            updatedInput: { ...args, attachments: [{ fileId: 'different', version: '1' }] },
          },
        },
      },
      async () => claim(),
    ),
  ).rejects.toMatchObject({ code: 'ACTION_APPROVAL_CONFLICT' });
});
