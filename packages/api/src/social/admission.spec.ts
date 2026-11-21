import {
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1,
} from '@librechat/data-schemas';
import { createSocialContinuation, createOpenIMContinuation } from './continuation';
import { getAgentTriggerIdempotencyKey } from '../agents/triggers/envelope';
import { resolveSocialAdmission } from './admission';

const envelope = createSocialContinuation({
  tenantId: 'tenant',
  ownerUserId: 'owner',
  agentId: 'staff',
  conversationId: 'staff-chat',
  parentMessageId: 'parent',
  hubMessageId: 'hub',
  createdAt: '2026-11-15T00:00:00Z',
  body: 'hello',
});

it('admits only the exact leased OpenIM delivery and original route', () => {
  const direct = createOpenIMContinuation({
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
  const directKey = getAgentTriggerIdempotencyKey(direct);
  const directRoute = { ...route, messageId: 'server' };
  const directDelivery = {
    ...delivery,
    deliveryKey: directKey,
    envelope: direct,
    requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1,
  };
  const directInput = {
    ...input,
    deliveryKey: directKey,
    delivery: directDelivery,
    route: directRoute,
  };
  expect(resolveSocialAdmission(directInput)).toEqual({
    sessionHash: 'a'.repeat(64),
    hubMessageId: 'openim:server',
  });
  expect(resolveSocialAdmission({ ...directInput, requestText: 'changed' })).toBeNull();
  expect(resolveSocialAdmission({ ...directInput, claimToken: 'forged' })).toBeNull();
  expect(
    resolveSocialAdmission({ ...directInput, route: { ...directRoute, messageId: 'other' } }),
  ).toBeNull();
  expect(
    resolveSocialAdmission({
      ...directInput,
      delivery: {
        ...directDelivery,
        requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
      },
    }),
  ).toBeNull();
});
const deliveryKey = getAgentTriggerIdempotencyKey(envelope);
const route = {
  tenantId: 'tenant',
  ownerUserId: 'owner',
  state: 'accepted' as const,
  messageId: 'hub',
  receiveParentMessageId: 'parent',
  route: {
    sourceConversationId: 'master-chat',
    senderAgentId: 'master',
    targetConversationId: 'staff-chat',
    recipientAgentId: 'staff',
    leafSessionHash: 'a'.repeat(64),
  },
};
const delivery = {
  deliveryKey,
  status: 'capability_leased',
  requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
  claimToken: 'claim',
  leaseUntil: new Date(2000),
  envelope,
};
const input = {
  userId: 'owner',
  tenantId: 'tenant',
  conversationId: 'staff-chat',
  agentId: 'staff',
  deliveryKey,
  claimToken: 'claim',
  canonicalBody: 'hello',
  requestText: 'hello',
  requestParentMessageId: 'parent',
  delivery,
  route,
  now: 1000,
};

it('resolves only the accepted Hub route for the currently leased exact continuation', () => {
  expect(resolveSocialAdmission(input)).toEqual({
    sessionHash: 'a'.repeat(64),
    hubMessageId: 'hub',
  });
  expect(resolveSocialAdmission({ ...input, claimToken: 'forged' })).toBeNull();
  expect(resolveSocialAdmission({ ...input, canonicalBody: 'changed' })).toBeNull();
  expect(resolveSocialAdmission({ ...input, requestText: 'changed' })).toBeNull();
  expect(resolveSocialAdmission({ ...input, requestParentMessageId: 'changed' })).toBeNull();
  expect(resolveSocialAdmission({ ...input, now: 2000 })).toBeNull();
  expect(resolveSocialAdmission({ ...input, conversationId: 'other' })).toBeNull();
  expect(resolveSocialAdmission({ ...input, userId: 'other' })).toBeNull();
  expect(
    resolveSocialAdmission({
      ...input,
      route: { ...route, route: { ...route.route, senderAgentId: '' } },
    }),
  ).toBeNull();
  expect(
    resolveSocialAdmission({
      ...input,
      route: { ...route, route: { ...route.route, sourceConversationId: '' } },
    }),
  ).toBeNull();
  expect(resolveSocialAdmission({ ...input, tenantId: 'other' })).toBeNull();
  expect(resolveSocialAdmission({ ...input, route: { ...route, messageId: 'other' } })).toBeNull();
  expect(
    resolveSocialAdmission({ ...input, route: { ...route, receiveParentMessageId: 'other' } }),
  ).toBeNull();
  expect(
    resolveSocialAdmission({ ...input, delivery: { ...delivery, status: 'succeeded' } }),
  ).toBeNull();
  expect(resolveSocialAdmission({ ...input, delivery: null })).toBeNull();
});
