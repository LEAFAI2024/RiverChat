import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createModels,
  createMethods,
  runAsSystem,
  AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
} from '@librechat/data-schemas';
import { prepareAgentTriggerDelivery } from '../agents/triggers/delivery';
import { createSocialContinuation } from './continuation';
import { resolveSocialAdmission } from './admission';

it('checks the real projected lease from the Mongo trigger store', async () => {
  const server = await MongoMemoryServer.create();
  try {
    Object.assign(mongoose.models, createModels(mongoose));
    await mongoose.connect(server.getUri());
    const methods = createMethods(mongoose);
    const ownerUserId = new mongoose.Types.ObjectId().toString();
    const envelope = createSocialContinuation({
      tenantId: 'tenant',
      ownerUserId,
      agentId: 'staff',
      conversationId: 'staff-chat',
      parentMessageId: 'parent',
      hubMessageId: 'hub',
      createdAt: '2026-11-15T00:00:00Z',
      body: 'hello',
    });
    const prepared = prepareAgentTriggerDelivery(envelope, {
      requiredWorkerCapability: AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1,
    });
    const now = new Date();
    await runAsSystem(() =>
      methods.enqueueAgentTriggerDelivery({
        ...prepared,
        user: new mongoose.Types.ObjectId(ownerUserId),
        availableAt: now,
      }),
    );
    const claim = await runAsSystem(() =>
      methods.claimNextAgentTriggerDelivery({
        workerId: 'worker',
        claimToken: 'secret-claim',
        now,
        leaseUntil: new Date(now.getTime() + 60000),
        workerCapabilities: [AGENT_TRIGGER_WORKER_CAPABILITY_SOCIAL_AGENT_HUB_V1],
      }),
    );
    expect(claim).not.toBeNull();
    const delivery = await runAsSystem(() => methods.getAgentTriggerDelivery(prepared.deliveryKey));
    expect(delivery).toMatchObject({ status: 'capability_leased', claimToken: 'secret-claim' });
    expect(
      resolveSocialAdmission({
        userId: ownerUserId,
        tenantId: 'tenant',
        conversationId: 'staff-chat',
        agentId: 'staff',
        deliveryKey: prepared.deliveryKey,
        claimToken: 'secret-claim',
        canonicalBody: 'hello',
        requestText: 'hello',
        requestParentMessageId: 'parent',
        delivery,
        now: now.getTime(),
        route: {
          tenantId: 'tenant',
          ownerUserId,
          state: 'accepted',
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
      }),
    ).toEqual({ sessionHash: 'a'.repeat(64), hubMessageId: 'hub' });
  } finally {
    await mongoose.disconnect();
    await server.stop();
  }
});
