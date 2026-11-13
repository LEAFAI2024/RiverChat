import type { Request, Response as ExpressResponse } from 'express';
import type { createPrivateEmailSendService } from './sendService';
import type { PrivateEmailSendAssistantPort } from './sendMcp';
import type { PrivateEmailSendContent } from './sendApproval';
import type { PrivateEmailSendContext } from './hostTypes';
import {
  mergeActionApprovalHooks,
  privateEmailSendActionToolName,
} from '../../actionGovernance/approval';
import { createPrivateEmailSendRequestPort } from './sendRequest';

const actor = {
  tenantId: 'tenant-1',
  userId: 'user-1',
  sessionId: 'a'.repeat(64),
  surface: 'ai' as const,
  projectId: 'project-1',
  conversationId: 'conversation-1',
};
const toolInput = {
  action: 'send' as const,
  to: ['recipient@example.test'],
  cc: [],
  bcc: [],
  subject: 'Synthetic test',
  text: 'No real message is sent.',
  attachments: [],
};
const content: PrivateEmailSendContent = {
  ...toolInput,
  tenantId: actor.tenantId,
  userId: actor.userId,
  projectId: actor.projectId,
  conversationId: actor.conversationId,
  mailboxId: 'mailbox-1',
  mailboxRevision: 1,
  envelopeFrom: 'owner@example.test',
  envelopeRecipients: toolInput.to,
  from: 'owner@example.test',
};
const generation = {
  userId: actor.userId,
  tenantId: actor.tenantId,
  generationTenantId: actor.tenantId,
  conversationId: actor.conversationId,
  runEpoch: 1000,
  assistantMessageId: 'assistant-message-1',
};
const expectation = {
  tenantId: actor.tenantId,
  userId: actor.userId,
  projectId: actor.projectId,
  conversationId: actor.conversationId,
  mailboxId: content.mailboxId,
  approvalDigest: 'a'.repeat(64),
  generation: {
    responseMessageId: generation.assistantMessageId,
    generationCreatedAt: generation.runEpoch,
  },
  policyVersion: 1,
  policyGroupId: 'group-1',
  policyDigest: 'b'.repeat(64),
};

function setup(
  resolvedContent: PrivateEmailSendContent = content,
  assessment: { approvalRequired: boolean } = { approvalRequired: false },
) {
  const response = {} as ExpressResponse;
  const readPort = {
    authorizeRead: jest.fn().mockResolvedValue(undefined),
    canUseContext: jest.fn().mockResolvedValue(true),
    protectConversation: jest.fn().mockResolvedValue(true),
    resolveContext: jest.fn().mockResolvedValue({ actor, mailboxId: 'mailbox-1' }),
    read: jest.fn(),
    maxResponseBytes: 4096,
  };
  const send = jest.fn().mockResolvedValue({
    ok: true,
    status: 'sent',
    sentReference: {
      folder: 'INBOX.Sent',
      uid: '64',
      uidValidity: '991',
      mailboxId: 'mailbox-1',
      mailboxRevision: 1,
    },
  });
  const prepareReviewPlan = jest.fn().mockResolvedValue({
    ...assessment,
    digest: expectation.approvalDigest,
    assessment: {
      policyVersion: expectation.policyVersion,
      policyGroupId: expectation.policyGroupId,
      policyDigest: expectation.policyDigest,
    },
  });
  const createSend = jest.fn(() => Object.assign(send, { prepareReviewPlan })) as unknown as (
    assessContent: PrivateEmailSendContext['assessContent'],
  ) => ReturnType<typeof createPrivateEmailSendService>;
  const store = {
    recordReview: jest.fn().mockResolvedValue(undefined),
    readReview: jest.fn().mockResolvedValue(null),
    finalizeReview: jest.fn().mockResolvedValue(undefined),
  };
  const context: PrivateEmailSendContext = {
    projectId: actor.projectId,
    conversationId: actor.conversationId,
    response,
    assessContent: jest.fn().mockResolvedValue({ quotation: 'no' }),
  };
  const resolveContent = jest.fn().mockResolvedValue(resolvedContent);
  const authorizeSend = jest.fn().mockResolvedValue(undefined);
  const port: PrivateEmailSendAssistantPort = createPrivateEmailSendRequestPort({
    request: {} as Request,
    readPort,
    context,
    authorizeSend,
    store,
    resolveContent,
    createSend,
  });
  return {
    port,
    readPort,
    send,
    prepareReviewPlan,
    createSend,
    resolveContent,
    authorizeSend,
    store,
    response,
    context,
  };
}

test('authorizes and sends only for the current private owner and exact chat context', async () => {
  const { port, readPort, send, createSend, context } = setup();
  await expect(port.authorize()).resolves.toBeUndefined();
  await expect(port.canUseContext(actor.projectId, actor.conversationId)).resolves.toBe(true);
  await expect(port.canUseContext('other-project', actor.conversationId)).resolves.toBe(false);
  await expect(
    port.send(toolInput, { invocation: true }, new AbortController().signal),
  ).resolves.toEqual({
    ok: true,
    status: 'sent',
    sentReference: {
      folder: 'INBOX.Sent',
      uid: '64',
      uidValidity: '991',
      mailboxId: 'mailbox-1',
      mailboxRevision: 1,
    },
  });
  expect(createSend).toHaveBeenCalledWith(context.assessContent);
  expect(readPort.resolveContext).toHaveBeenCalledWith(actor.projectId, actor.conversationId);
  expect(send).toHaveBeenCalledWith(
    content,
    actor.sessionId,
    { invocation: true },
    expect.any(AbortSignal),
  );
});

test.each([
  [{ ...content, userId: 'other-user' }, 'cross-user'],
  [{ ...content, tenantId: 'other-tenant' }, 'cross-tenant'],
  [{ ...content, projectId: 'other-project' }, 'cross-project'],
  [{ ...content, conversationId: 'other-conversation' }, 'cross-conversation'],
  [{ ...content, mailboxId: 'other-mailbox' }, 'cross-mailbox'],
])('fails closed for %s content scope mismatch', async (resolvedContent) => {
  const { port, send } = setup(resolvedContent as PrivateEmailSendContent);
  await expect(port.authorize()).resolves.toBeUndefined();
  await expect(port.send(toolInput, {}, new AbortController().signal)).resolves.toEqual({
    ok: false,
    code: 'EMAIL_SEND_ACCESS_DENIED',
  });
  expect(send).not.toHaveBeenCalled();
});

test('native approval preparation binds quotation review to the trusted owner and server plan', async () => {
  const { port, response, prepareReviewPlan, store } = setup(content, {
    approvalRequired: true,
  });
  mergeActionApprovalHooks(response, [], generation);
  await port.authorize();
  const [reviewHook] = mergeActionApprovalHooks(response, [], generation)!;
  const reviewed = await reviewHook.hook(
    {
      hook_event_name: 'PreToolUse',
      runId: 'synthetic-run',
      toolName: privateEmailSendActionToolName,
      toolInput,
      toolUseId: 'email-call-1',
    },
    new AbortController().signal,
  );

  expect(reviewed).toMatchObject({
    decision: 'ask',
    allowedDecisions: ['approve', 'reject', 'edit'],
  });
  expect(prepareReviewPlan).toHaveBeenCalledWith(
    content,
    actor.sessionId,
    expect.objectContaining({ toolCall: { id: 'email-call-1' } }),
    expect.any(AbortSignal),
  );
  expect(store.recordReview).toHaveBeenCalledWith(
    expect.objectContaining({
      tenantId: actor.tenantId,
      userId: actor.userId,
      projectId: actor.projectId,
      conversationId: actor.conversationId,
      mailboxId: content.mailboxId,
      approvalDigest: expectation.approvalDigest,
      toolCallId: 'email-call-1',
    }),
  );
});

test('rejects malformed native tool arguments before resolving mailbox content', async () => {
  const { port, response, resolveContent } = setup();
  mergeActionApprovalHooks(response, [], generation);
  await port.authorize();
  const [reviewHook] = mergeActionApprovalHooks(response, [], generation)!;
  const reviewed = await reviewHook.hook(
    {
      hook_event_name: 'PreToolUse',
      runId: 'synthetic-run',
      toolName: privateEmailSendActionToolName,
      toolInput: { ...toolInput, extra: 'unrecognized' },
      toolUseId: 'email-call-invalid',
    },
    new AbortController().signal,
  );
  expect(reviewed).toMatchObject({ decision: 'deny' });
  expect(resolveContent).not.toHaveBeenCalled();
});

test('fails closed when private protection or current send permission is unavailable', async () => {
  const { port, readPort } = setup();
  readPort.protectConversation.mockResolvedValueOnce(false);
  await expect(port.authorize()).rejects.toThrow('EMAIL_SEND_ACCESS_DENIED');
  readPort.protectConversation.mockResolvedValueOnce(true);
  readPort.canUseContext.mockResolvedValueOnce(false);
  await expect(port.send(toolInput, {}, new AbortController().signal)).resolves.toMatchObject({
    ok: false,
    code: 'EMAIL_SEND_ACCESS_DENIED',
  });
});

test('stops capability admission when request-level Email read authorization fails', async () => {
  const { port, readPort, authorizeSend, resolveContent, prepareReviewPlan, send } = setup();
  readPort.authorizeRead.mockRejectedValueOnce(new Error('EMAIL_READ_ACCESS_DENIED'));

  await expect(port.authorize()).rejects.toThrow('EMAIL_READ_ACCESS_DENIED');

  expect(authorizeSend).not.toHaveBeenCalled();
  expect(readPort.canUseContext).not.toHaveBeenCalled();
  expect(readPort.protectConversation).not.toHaveBeenCalled();
  expect(readPort.resolveContext).not.toHaveBeenCalled();
  expect(resolveContent).not.toHaveBeenCalled();
  expect(prepareReviewPlan).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('stops capability admission when the host denies Email send access', async () => {
  const { port, readPort, authorizeSend, resolveContent, prepareReviewPlan, send } = setup();
  authorizeSend.mockRejectedValueOnce(new Error('EMAIL_SEND_ACCESS_DENIED'));

  await expect(port.authorize()).rejects.toThrow('EMAIL_SEND_ACCESS_DENIED');

  expect(readPort.canUseContext).not.toHaveBeenCalled();
  expect(readPort.protectConversation).not.toHaveBeenCalled();
  expect(readPort.resolveContext).not.toHaveBeenCalled();
  expect(resolveContent).not.toHaveBeenCalled();
  expect(prepareReviewPlan).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('stops capability admission when the conversation is not in the current private scope', async () => {
  const { port, readPort, authorizeSend, resolveContent, prepareReviewPlan, send } = setup();
  readPort.canUseContext.mockResolvedValueOnce(false);

  await expect(port.authorize()).rejects.toThrow('EMAIL_SEND_ACCESS_DENIED');

  expect(authorizeSend).toHaveBeenCalledTimes(1);
  expect(readPort.protectConversation).not.toHaveBeenCalled();
  expect(readPort.resolveContext).not.toHaveBeenCalled();
  expect(resolveContent).not.toHaveBeenCalled();
  expect(prepareReviewPlan).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('stops capability admission when the private-conversation guard denies the chat', async () => {
  const { port, readPort, resolveContent, prepareReviewPlan, send } = setup();
  readPort.protectConversation.mockResolvedValueOnce(false);

  await expect(port.authorize()).rejects.toThrow('EMAIL_SEND_ACCESS_DENIED');

  expect(readPort.canUseContext).toHaveBeenCalledTimes(1);
  expect(readPort.resolveContext).not.toHaveBeenCalled();
  expect(resolveContent).not.toHaveBeenCalled();
  expect(prepareReviewPlan).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('stops capability admission when the resolved actor identity is invalid', async () => {
  const { port, readPort, resolveContent, prepareReviewPlan, send } = setup();
  readPort.resolveContext.mockResolvedValueOnce({
    actor: { ...actor, userId: '' },
    mailboxId: 'mailbox-1',
  });

  await expect(port.authorize()).rejects.toThrow('EMAIL_SEND_ACCESS_DENIED');

  expect(readPort.resolveContext).toHaveBeenCalledTimes(1);
  expect(resolveContent).not.toHaveBeenCalled();
  expect(prepareReviewPlan).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test('stops capability admission when no mailbox is resolved', async () => {
  const { port, readPort, resolveContent, prepareReviewPlan, send } = setup();
  readPort.resolveContext.mockResolvedValueOnce({ actor, mailboxId: '' });

  await expect(port.authorize()).rejects.toThrow('EMAIL_SEND_ACCESS_DENIED');

  expect(readPort.resolveContext).toHaveBeenCalledTimes(1);
  expect(resolveContent).not.toHaveBeenCalled();
  expect(prepareReviewPlan).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
