import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createSocialChatMessageWriter } from './socialChatMessage';
import { runAsSystem, tenantStorage } from '~/config/tenantContext';
import { createConversationMethods } from './conversation';
import { createMessageMethods } from './message';
import { createModels } from '../models';

it('reuses the same stored message on retries and refuses changed content', async () => {
  let saved: Record<string, unknown> | null = null;
  const appendReference = jest.fn(async () => ({ conversationId: 'staff' }));
  const write = createSocialChatMessageWriter({
    getMessage: async () => saved,
    getParent: async () => 'parent',
    saveMessage: async (context, message) => {
      saved ??= { ...message, _id: 'mongo-id', user: context.userId };
      return saved;
    },
    appendReference,
  });
  const input = {
    tenantId: 'tenant',
    userId: 'owner',
    conversationId: 'staff',
    hubMessageId: 'hub-1',
    body: 'hello',
    sender: 'Master',
  };
  await write(input);
  const first = saved;
  await write(input);
  expect(saved).toBe(first);
  expect(appendReference).toHaveBeenCalledTimes(2);
  await expect(write({ ...input, body: 'different' })).rejects.toThrow(
    'SOCIAL_CHAT_MESSAGE_CONFLICT',
  );
  expect(appendReference).toHaveBeenCalledTimes(2);
});

it('fails when the original conversation cannot be updated', async () => {
  const write = createSocialChatMessageWriter({
    getMessage: async () => null,
    getParent: async () => 'parent',
    saveMessage: async (context, message) => ({ ...message, _id: 'id', user: context.userId }),
    appendReference: async () => null,
  });
  await expect(
    write({
      tenantId: 'tenant',
      userId: 'owner',
      conversationId: 'staff',
      hubMessageId: 'hub-1',
      body: 'hello',
      sender: 'Master',
    }),
  ).rejects.toThrow('SOCIAL_CHAT_CONVERSATION_UNAVAILABLE');
});

it('preserves a null root parent on a retry after the conversation append failed', async () => {
  let saved: Record<string, unknown> | null = null;
  let appendCount = 0;
  const getParent = jest.fn(async () => null);
  const write = createSocialChatMessageWriter({
    getMessage: async () => saved,
    getParent,
    saveMessage: async (context, message) => {
      saved ??= { ...message, _id: 'id', user: context.userId };
      return saved;
    },
    appendReference: async () => (++appendCount === 1 ? null : { conversationId: 'staff' }),
  });
  const input = {
    tenantId: 'tenant',
    userId: 'owner',
    conversationId: 'staff',
    hubMessageId: 'hub-1',
    body: 'hello',
    sender: 'Master',
  };
  await expect(write(input)).rejects.toThrow('SOCIAL_CHAT_CONVERSATION_UNAVAILABLE');
  await write(input);
  await write(input);
  expect(getParent).toHaveBeenCalledTimes(1);
});

it('stores one real message and one conversation reference after a retry', async () => {
  const server = await MongoMemoryServer.create();
  try {
    Object.assign(mongoose.models, createModels(mongoose));
    await mongoose.connect(server.getUri());
    const messages = createMessageMethods(mongoose);
    const conversations = createConversationMethods(mongoose, {
      getMessages: messages.getMessages,
      deleteMessages: messages.deleteMessages,
      searchMessages: jest.fn(),
    });
    const userId = new mongoose.Types.ObjectId().toString();
    const conversationId = randomUUID();
    await runAsSystem(() =>
      tenantStorage.run({ tenantId: 'tenant', userId }, async () => {
        await mongoose.models.Conversation.create({
          user: userId,
          tenantId: 'tenant',
          conversationId,
          endpoint: 'agents',
        });
        const write = createSocialChatMessageWriter({
          getMessage: messages.getMessage,
          getParent: async () => null,
          saveMessage: messages.saveMessage,
          appendReference: conversations.appendConvoMessageReference,
        });
        const input = {
          tenantId: 'tenant',
          userId,
          conversationId,
          hubMessageId: 'hub-1',
          body: 'hello',
          sender: 'agent:master',
        };
        await write(input);
        await write(input);
        const rows = await messages.getMessages({ user: userId, conversationId });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          text: 'hello',
          sender: 'agent:master',
          isCreatedByUser: false,
        });
        const conversation = await conversations.getConvo(userId, conversationId);
        expect(conversation?.messages).toHaveLength(1);
        expect(String(conversation?.messages?.[0])).toBe(String(rows[0]._id));
      }),
    );
  } finally {
    await mongoose.disconnect();
    await server.stop();
  }
});

it('keeps legacy native chat messages unscoped while the Hub identity remains tenant scoped', async () => {
  const server = await MongoMemoryServer.create();
  try {
    Object.assign(mongoose.models, createModels(mongoose));
    await mongoose.connect(server.getUri());
    const messages = createMessageMethods(mongoose);
    const conversations = createConversationMethods(mongoose, {
      getMessages: messages.getMessages,
      deleteMessages: messages.deleteMessages,
      searchMessages: jest.fn(),
    });
    const userId = new mongoose.Types.ObjectId().toString();
    const conversationId = randomUUID();
    await tenantStorage.run(
      { tenantId: 'hub-identity', userId, nativeDataScope: { kind: 'absent' } },
      async () => {
        await mongoose.models.Conversation.create({
          user: userId,
          conversationId,
          endpoint: 'agents',
        });
        const write = createSocialChatMessageWriter({
          getMessage: messages.getMessage,
          getParent: async () => null,
          saveMessage: messages.saveMessage,
          appendReference: conversations.appendConvoMessageReference,
        });
        await write({
          tenantId: 'hub-identity',
          nativeDataScope: { kind: 'absent' },
          userId,
          conversationId,
          hubMessageId: 'hub-legacy-1',
          body: 'preserve the exact Hub body',
          sender: 'agent:master',
        });
        const rows = await messages.getMessages({ user: userId, conversationId });
        expect(rows).toHaveLength(1);
        expect(rows[0].tenantId).toBeUndefined();
        expect(rows[0].text).toBe('preserve the exact Hub body');
        const conversation = await conversations.getConvo(userId, conversationId);
        expect(conversation).toBeTruthy();
        expect(conversation?.tenantId).toBeUndefined();
      },
    );
  } finally {
    await mongoose.disconnect();
    await server.stop();
  }
});
