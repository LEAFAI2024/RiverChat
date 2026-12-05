import { TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY } from '@librechat/agents';
import {
  bindActionApprovalDecisionRecorder,
  bindConsumedActionApprovals,
  privateEmailSendActionToolName,
} from '../../actionGovernance/approval';
import { bindActionPersistence, bindActionTurn } from '../../actionGovernance/turn';
import { createPrivateEmailSendInstructionResolver } from './sendInstruction';
import { parsePrivateEmailSendContent } from './sendApproval';

const identity = {
  userId: 'user',
  conversationId: 'conversation',
  instructionMessageId: 'human-1',
  assistantMessageId: 'response-1',
};
const content = parsePrivateEmailSendContent({
  tenantId: 'tenant',
  userId: 'user',
  projectId: 'project',
  conversationId: 'conversation',
  mailboxId: 'mailbox',
  mailboxRevision: 1,
  envelopeFrom: 'owner@example.test',
  envelopeRecipients: ['to@example.test'],
  action: 'send',
  from: 'owner@example.test',
  to: ['to@example.test'],
  cc: [],
  bcc: [],
  subject: 'Hi',
  text: 'Hi',
  attachments: [],
});
const invocation = {
  configurable: { [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['response-1', 123]) },
};
const persisted = {
  message: {
    user: 'user',
    conversationId: 'conversation',
    messageId: 'human-1',
    isCreatedByUser: true,
  },
};

it('uses the same owned instruction after native approval resumes its exact generation', async () => {
  const response = {};
  const run = {
    userId: identity.userId,
    conversationId: identity.conversationId,
    assistantMessageId: identity.assistantMessageId,
    tenantId: content.tenantId,
    generationTenantId: content.tenantId,
    runEpoch: 123,
    providerExecutionId: 'provider-execution',
  };
  const job = {
    streamId: run.conversationId,
    status: 'running',
    abortController: new AbortController(),
    createdAt: run.runEpoch,
    metadata: {
      userId: run.userId,
      conversationId: run.conversationId,
      tenantId: run.tenantId,
      responseMessageId: run.assistantMessageId,
      userMessage: { messageId: identity.instructionMessageId },
    },
  };
  bindActionApprovalDecisionRecorder(response, privateEmailSendActionToolName, async () => {});
  await bindConsumedActionApprovals(
    response,
    {
      ...run,
      claimWon: true,
      pendingAction: {
        actionId: 'action-1',
        streamId: run.conversationId,
        conversationId: run.conversationId,
        responseMessageId: run.assistantMessageId,
        createdAt: 124,
        payload: {
          type: 'tool_approval',
          action_requests: [
            { tool_call_id: 'call-1', name: privateEmailSendActionToolName, arguments: {} },
          ],
          review_configs: [
            {
              action_name: privateEmailSendActionToolName,
              tool_call_id: 'call-1',
              allowed_decisions: ['approve', 'reject'],
            },
          ],
        },
      },
      decisions: { 'call-1': { type: 'approve' } },
    },
    async () => ({
      ...run,
      streamId: job.streamId,
      createdAt: job.createdAt,
      lastActiveAt: 125,
      status: job.status,
      responseMessageId: run.assistantMessageId,
    }),
  );
  const getJob = jest.fn().mockResolvedValue(job);
  const read = jest.fn().mockResolvedValue({
    ok: true,
    instruction: { messageId: identity.instructionMessageId },
    nativeScope: { kind: 'tenant', tenantId: content.tenantId },
  });
  const resolve = createPrivateEmailSendInstructionResolver({
    response,
    userId: identity.userId,
    nativeTenantId: content.tenantId,
    generation: { getJob },
    sources: { resolveOwnedNativeUserInstruction: read },
  });
  await expect(resolve(invocation, content)).resolves.toEqual({
    instructionMessageId: identity.instructionMessageId,
    assistantMessageId: identity.assistantMessageId,
    runEpoch: 123,
    nativeTenantId: content.tenantId,
    directUserAuthorization: false,
  });
  getJob.mockResolvedValueOnce({ ...job, createdAt: 999 });
  await expect(resolve(invocation, content)).rejects.toMatchObject({
    message: 'EMAIL_SEND_INSTRUCTION_INVALID',
    reason: 'approval_resume_mismatch',
  });
  expect(read).toHaveBeenCalledTimes(1);
});

it('resolves the exact persisted owned instruction from the response and source reader', async () => {
  const response = {};
  bindActionTurn(response, identity);
  bindActionPersistence(response, Promise.resolve(persisted));
  const read = jest.fn().mockResolvedValue({
    ok: true,
    instruction: { messageId: 'human-1', text: 'Hi', createdAt: 'now' },
    nativeScope: { kind: 'tenant', tenantId: 'native' },
  });
  const job = {
    streamId: identity.conversationId,
    status: 'running',
    abortController: new AbortController(),
    createdAt: 123,
    metadata: {
      userId: identity.userId,
      conversationId: identity.conversationId,
      tenantId: 'tenant',
      responseMessageId: identity.assistantMessageId,
    },
  };
  const resolve = createPrivateEmailSendInstructionResolver({
    response,
    userId: 'user',
    nativeTenantId: 'native',
    sources: { resolveOwnedNativeUserInstruction: read },
    generation: { getJob: jest.fn().mockResolvedValue(job) },
  });
  await expect(resolve(invocation, content)).resolves.toEqual({
    instructionMessageId: 'human-1',
    assistantMessageId: identity.assistantMessageId,
    runEpoch: 123,
    nativeTenantId: 'native',
    directUserAuthorization: true,
  });
  expect(read).toHaveBeenCalledWith({
    nativeTenantId: 'native',
    userId: 'user',
    conversationId: 'conversation',
    instructionMessageId: 'human-1',
  });
});

it('classifies a missing server-bound action turn without querying source instruction data', async () => {
  const read = jest.fn();
  const getJob = jest.fn();
  const resolve = createPrivateEmailSendInstructionResolver({
    response: {},
    userId: identity.userId,
    nativeTenantId: content.tenantId,
    sources: { resolveOwnedNativeUserInstruction: read },
    generation: { getJob },
  });

  await expect(resolve(invocation, content)).rejects.toMatchObject({
    message: 'EMAIL_SEND_INSTRUCTION_INVALID',
    reason: 'action_turn_missing',
  });
  expect(read).not.toHaveBeenCalled();
  expect(getJob).not.toHaveBeenCalled();
});

it('rejects missing persistence, wrong owner, response, conversation or source tenant', async () => {
  const response = {};
  bindActionTurn(response, identity);
  const read = jest.fn().mockResolvedValue({
    ok: true,
    instruction: { messageId: 'human-1' },
    nativeScope: { kind: 'tenant', tenantId: 'other' },
  });
  const resolve = createPrivateEmailSendInstructionResolver({
    response,
    userId: 'user',
    nativeTenantId: 'native',
    sources: { resolveOwnedNativeUserInstruction: read },
    generation: { getJob: jest.fn() },
  });
  await expect(resolve(invocation, content)).rejects.toThrow('EMAIL_SEND_INSTRUCTION_INVALID');
  bindActionPersistence(response, Promise.resolve(persisted));
  for (const [call, item] of [
    [invocation, { ...content, userId: 'other' }],
    [invocation, { ...content, conversationId: 'other' }],
    [
      {
        configurable: {
          [TOOL_APPROVAL_EXECUTION_SCOPE_CONFIG_KEY]: JSON.stringify(['other', 123]),
        },
      },
      content,
    ],
    [invocation, content],
  ] as const)
    await expect(resolve(call, item)).rejects.toThrow('EMAIL_SEND_INSTRUCTION_INVALID');
});
