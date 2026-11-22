import express from 'express';
import {
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1,
} from '@librechat/data-schemas';
import type { Request } from 'express';
import {
  createSocialContinuation,
  createOpenIMContinuation,
  getSocialInboundMessageId,
} from './continuation';
import { getAgentTriggerIdempotencyKey } from '../agents/triggers/envelope';
import { createSocialSessionResolver } from './continuationSession';
import { generateSocialContinuationToken } from '../crypto/jwt';

it('binds OpenIM agent source only after the leased route and current authority pass', async () => {
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'social-test-secret';
  try {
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
    const deliveryKey = getAgentTriggerIdempotencyKey(envelope);
    const token = generateSocialContinuationToken('owner', {
      agentId: 'staff',
      deliveryKey,
      claimToken: 'claim',
    });
    const req: Request = Object.assign(Object.create(express.request), {
      user: { id: 'owner', tenantId: 'tenant' },
      headers: { 'x-lc-agent-trigger': '1', authorization: `Bearer ${token}` },
      body: {
        agent_id: 'staff',
        conversationId: 'staff-chat',
        clientRequestId: deliveryKey,
        text: 'hello',
        parentMessageId: 'parent',
        overrideUserMessageId: getSocialInboundMessageId('tenant', 'owner', 'openim:server'),
      },
    });
    const resolve = createSocialSessionResolver({
      load: async () => ({
        canonicalBody: 'hello',
        kind: 'openim' as const,
        senderAgentName: 'Master Agent',
        delivery: {
          deliveryKey,
          status: 'capability_leased',
          claimToken: 'claim',
          leaseUntil: new Date(2000),
          requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1,
          envelope,
        },
        route: {
          tenantId: 'tenant',
          ownerUserId: 'owner',
          state: 'accepted' as const,
          messageId: 'server',
          receiveParentMessageId: 'parent',
          route: {
            sourceConversationId: 'master-chat',
            senderAgentId: 'master',
            targetConversationId: 'staff-chat',
            recipientAgentId: 'staff',
            leafSessionHash: 'a'.repeat(64),
          },
        },
      }),
      authorize: async () => true,
      resolveSession: async () => 'session',
      tenantId: () => 'tenant',
      now: () => 1000,
    });
    expect(await resolve(req)).toBe('session');
    expect(Reflect.get(req, '_socialContinuationProof')).toMatchObject({
      kind: 'openim',
      senderAgentId: 'master',
      senderAgentName: 'Master Agent',
      userMessageId: getSocialInboundMessageId('tenant', 'owner', 'openim:server'),
    });
    expect(Object.isFrozen(Reflect.get(req, '_socialContinuationProof'))).toBe(true);
  } finally {
    if (previous === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previous;
  }
});

it('rejects an OpenIM continuation with a noncanonical inbound message ID', async () => {
  const old = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'social-test-secret';
  try {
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
    const deliveryKey = getAgentTriggerIdempotencyKey(envelope);
    const token = generateSocialContinuationToken('owner', {
      agentId: 'staff',
      deliveryKey,
      claimToken: 'claim',
    });
    const req: Request = Object.assign(Object.create(express.request), {
      user: { id: 'owner', tenantId: 'tenant' },
      headers: { 'x-lc-agent-trigger': '1', authorization: `Bearer ${token}` },
      body: {
        agent_id: 'staff',
        conversationId: 'staff-chat',
        clientRequestId: deliveryKey,
        text: 'hello',
        parentMessageId: 'parent',
        overrideUserMessageId: 'attacker-chosen',
      },
    });
    const authorize = jest.fn(async () => true);
    const resolveSession = jest.fn(async () => 'session');
    const resolve = createSocialSessionResolver({
      load: async () => ({
        canonicalBody: 'hello',
        kind: 'openim' as const,
        senderAgentName: 'Master Agent',
        delivery: {
          deliveryKey,
          status: 'capability_leased',
          claimToken: 'claim',
          leaseUntil: new Date(2000),
          requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_OPENIM_V1,
          envelope,
        },
        route: {
          tenantId: 'tenant',
          ownerUserId: 'owner',
          state: 'accepted' as const,
          messageId: 'server',
          receiveParentMessageId: 'parent',
          route: {
            sourceConversationId: 'master-chat',
            senderAgentId: 'master',
            targetConversationId: 'staff-chat',
            recipientAgentId: 'staff',
            leafSessionHash: 'a'.repeat(64),
          },
        },
      }),
      authorize,
      resolveSession,
      tenantId: () => 'tenant',
      now: () => 1000,
    });

    expect(await resolve(req)).toBeUndefined();
    expect(authorize).not.toHaveBeenCalled();
    expect(resolveSession).not.toHaveBeenCalled();
    expect(Reflect.get(req, '_socialContinuationProof')).toBeUndefined();
  } finally {
    if (old === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = old;
  }
});

it('binds a Leaf session only after the signed request, live lease, exact route and current authority match', async () => {
  const old = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'social-test-secret';
  try {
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
    const deliveryKey = getAgentTriggerIdempotencyKey(envelope);
    const token = generateSocialContinuationToken('owner', {
      agentId: 'staff',
      deliveryKey,
      claimToken: 'claim',
    });
    const req: Request = Object.assign(Object.create(express.request), {
      user: { id: 'owner', tenantId: 'tenant' },
      headers: { 'x-lc-agent-trigger': '1', authorization: `Bearer ${token}` },
      body: {
        agent_id: 'staff',
        conversationId: 'staff-chat',
        clientRequestId: deliveryKey,
        text: 'hello',
        parentMessageId: 'parent',
      },
    });
    const load = jest.fn(async () => ({
      canonicalBody: 'hello',
      delivery: {
        deliveryKey,
        status: 'capability_leased',
        claimToken: 'claim',
        leaseUntil: new Date(2000),
        requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
        envelope,
      },
      route: {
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
      },
    }));
    const authorize = jest.fn(async () => true);
    const resolveSession = jest.fn(async () => 'session');
    const resolve = createSocialSessionResolver({
      load,
      authorize,
      resolveSession,
      tenantId: () => 'tenant',
      now: () => 1000,
    });
    expect(await resolve(req)).toBe('session');
    expect(resolveSession).toHaveBeenCalledWith('owner', 'a'.repeat(64));
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'owner',
        tenantId: 'tenant',
        conversationId: 'staff-chat',
        agentId: 'staff',
        route: expect.objectContaining({
          route: expect.objectContaining({
            sourceConversationId: 'master-chat',
            senderAgentId: 'master',
          }),
        }),
      }),
    );
    req.body.text = 'tampered';
    expect(await resolve(req)).toBeUndefined();
    req.body.text = 'hello';
    authorize.mockResolvedValueOnce(false);
    expect(await resolve(req)).toBeUndefined();
    req.headers.authorization = 'Bearer forged';
    expect(await resolve(req)).toBeUndefined();
    expect(resolveSession).toHaveBeenCalledTimes(1);
  } finally {
    if (old === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = old;
  }
});
