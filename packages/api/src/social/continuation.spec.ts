import {
  createSocialContinuation,
  createOpenIMContinuation,
  createSocialContinueResolver,
  getSocialInboundMessageId,
} from './continuation';
import {
  getAgentTriggerIdempotencyKey,
  OPENIM_CONTINUATION_SOURCE,
} from '../agents/triggers/envelope';
import { prepareAgentTriggerDelivery } from '../agents/triggers/delivery';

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

it('gives a repeated OpenIM event the same durable delivery key and fingerprint', () => {
  const event = {
    tenantId: 'tenant',
    ownerUserId: 'owner',
    agentId: 'staff',
    senderAgentId: 'master',
    correlationId: 'client',
    sourceHash: 'a'.repeat(64),
    conversationId: 'staff-chat',
    parentMessageId: 'pinned-parent',
    messageId: 'server',
    occurredAt: 1000,
    body: 'hello',
  };
  const first = prepareAgentTriggerDelivery(createOpenIMContinuation(event));
  const replay = prepareAgentTriggerDelivery(createOpenIMContinuation(event));
  expect(replay.deliveryKey).toBe(first.deliveryKey);
  expect(replay.fingerprint).toBe(first.fingerprint);
  const changed = prepareAgentTriggerDelivery(
    createOpenIMContinuation({ ...event, body: 'changed' }),
  );
  expect(changed.deliveryKey).toBe(first.deliveryKey);
  expect(changed.fingerprint).not.toBe(first.fingerprint);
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

it('prepares the exact OpenIM incoming body for the saved Staff chat without a Hub request', async () => {
  const envelope = createOpenIMContinuation({
    tenantId: 'tenant',
    ownerUserId: 'owner',
    agentId: 'staff',
    senderAgentId: 'master',
    correlationId: 'client',
    sourceHash: 'a'.repeat(64),
    conversationId: 'staff-chat',
    parentMessageId: 'parent',
    messageId: 'server',
    occurredAt: 1000,
    body: 'hello',
  });
  const context = { idempotencyKey: getAgentTriggerIdempotencyKey(envelope) };
  const proof = {
    kind: 'openim' as const,
    tenantId: 'tenant',
    ownerUserId: 'owner',
    hubMessageId: 'openim:server',
    agentId: 'staff',
    conversationId: 'staff-chat',
    parentMessageId: 'parent',
    deliveryKey: context.idempotencyKey,
    body: 'hello',
    sourceConversationId: 'master-chat',
    senderAgentId: 'master',
    sessionHash: 'a'.repeat(64),
    userMessageId: getSocialInboundMessageId('tenant', 'owner', 'openim:server'),
  };
  const authorize = jest.fn(async () => true);
  const resolve = createSocialContinueResolver({
    sourceId: OPENIM_CONTINUATION_SOURCE,
    loadProof: async () => proof,
    authorize,
    currentHead: async () => 'parent',
    isBusy: async () => false,
  });
  await expect(resolve(envelope, context)).resolves.toEqual({
    status: 'ready',
    input: 'hello',
    parentMessageId: 'parent',
    userMessageId: proof.userMessageId,
  });
  expect(authorize).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'openim', senderAgentId: 'master' }),
  );
});
