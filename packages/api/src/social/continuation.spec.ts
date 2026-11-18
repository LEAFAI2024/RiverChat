import {
  createSocialContinuation,
  createSocialContinueResolver,
  getSocialInboundMessageId,
} from './continuation';
import { getAgentTriggerIdempotencyKey } from '../agents/triggers/envelope';

const input = {
  tenantId: 'tenant',
  ownerUserId: 'owner',
  agentId: 'staff',
  conversationId: 'staff-chat',
  parentMessageId: 'staff-parent',
  hubMessageId: 'hub-message',
  createdAt: '2026-11-15T00:00:00Z',
  body: 'Please review this.',
};

it('keeps the same trigger id across a retry for the durably pinned Staff parent', () => {
  const first = createSocialContinuation(input);
  const retry = createSocialContinuation(input);
  expect(getAgentTriggerIdempotencyKey(first)).toBe(getAgentTriggerIdempotencyKey(retry));
  expect(first).toMatchObject({
    mode: 'continue',
    principal: { userId: 'owner', tenantId: 'tenant' },
    target: { agentId: 'staff', conversationId: 'staff-chat', parentMessageId: 'staff-parent' },
    event: { id: 'hub-message', source: { id: 'social-hub-continue', type: 'internal' } },
    input: 'Please review this.',
  });
  expect(
    getAgentTriggerIdempotencyKey(createSocialContinuation({ ...input, parentMessageId: 'other' })),
  ).not.toBe(getAgentTriggerIdempotencyKey(first));
});

it('rejects missing chat and invalid timestamps before queueing', () => {
  expect(() => createSocialContinuation({ ...input, conversationId: '' })).toThrow(
    'SOCIAL_CONTINUATION_INVALID',
  );
  expect(() => createSocialContinuation({ ...input, createdAt: 'bad' })).toThrow(
    'SOCIAL_CONTINUATION_INVALID',
  );
});

it('rechecks durable target, current authority, busy state and branch before dispatch', async () => {
  const envelope = createSocialContinuation(input);
  const context = { idempotencyKey: getAgentTriggerIdempotencyKey(envelope) };
  const proof = {
    ...input,
    deliveryKey: context.idempotencyKey,
    sourceConversationId: 'master-chat',
    senderAgentId: 'master',
    sessionHash: 'a'.repeat(64),
    userMessageId: getSocialInboundMessageId(input.tenantId, input.ownerUserId, input.hubMessageId),
  };
  const loadProof = jest.fn(async () => proof);
  const authorize = jest.fn(async () => true);
  const currentHead = jest.fn(async () => input.parentMessageId);
  const isBusy = jest.fn(async () => false);
  const resolve = createSocialContinueResolver({ loadProof, authorize, currentHead, isBusy });
  await expect(resolve(envelope, context)).resolves.toMatchObject({
    status: 'ready',
    input: input.body,
    parentMessageId: input.parentMessageId,
  });
  isBusy.mockResolvedValueOnce(true);
  await expect(resolve(envelope, context)).rejects.toMatchObject({
    code: 'SOCIAL_CONTINUATION_BUSY',
    retryable: true,
  });
  currentHead.mockResolvedValueOnce('different');
  await expect(resolve(envelope, context)).rejects.toMatchObject({
    code: 'SOCIAL_CONTINUATION_BRANCH_CHANGED',
  });
  authorize.mockResolvedValueOnce(false);
  await expect(resolve(envelope, context)).rejects.toMatchObject({
    code: 'SOCIAL_CONTINUATION_UNAUTHORIZED',
  });
  loadProof.mockResolvedValueOnce({ ...proof, conversationId: 'other' });
  await expect(resolve(envelope, context)).rejects.toMatchObject({
    code: 'SOCIAL_CONTINUATION_UNAUTHORIZED',
  });
});
