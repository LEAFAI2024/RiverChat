import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createAgentTriggerDeliveryModel } from '../models/triggerDelivery';
import { createSocialFireResultReader } from './socialFireResult';

it('returns only a completed delivery bound to the exact Social identity', async () => {
  const server = await MongoMemoryServer.create();
  try {
    await mongoose.connect(server.getUri());
    const model = createAgentTriggerDeliveryModel(mongoose);
    const userId = new mongoose.Types.ObjectId().toString();
    const input = {
      tenantId: 'tenant-a',
      userId,
      deliveryKey: 'key-a',
      deliveryId: 'delivery-a',
      sourceId: 'source-a',
      messageId: 'message-a',
      agentId: 'agent-a',
    };
    await model.collection.insertOne({
      deliveryKey: input.deliveryKey,
      tenantId: input.tenantId,
      user: new mongoose.Types.ObjectId(userId),
      status: 'succeeded',
      envelope: {
        mode: 'fire',
        deliveryId: input.deliveryId,
        principal: { tenantId: input.tenantId, userId },
        event: {
          id: input.messageId,
          type: 'messenger_hub.message',
          source: { type: 'messenger_hub', id: input.sourceId },
        },
        target: { agentId: input.agentId },
      },
      result: { mode: 'fire', status: 'started', conversationId: 'convo-a', streamId: 'stream-a' },
    });
    const read = createSocialFireResultReader(mongoose, () => model);
    await expect(read(input)).resolves.toEqual({
      status: 'started',
      conversationId: 'convo-a',
      streamId: 'stream-a',
    });
    await expect(read({ ...input, agentId: 'other-agent' })).resolves.toBeNull();
    await expect(read({ ...input, messageId: 'other-message' })).resolves.toBeNull();
    await expect(read({ ...input, tenantId: 'other-tenant' })).resolves.toBeNull();
  } finally {
    await mongoose.disconnect();
    await server.stop();
  }
}, 60000);
