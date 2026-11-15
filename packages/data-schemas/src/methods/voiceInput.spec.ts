import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { IMessage } from '@librechat/data-schemas';
import { createVoiceInputRepository, preserveVoiceInput } from '../../../api/dist/index.cjs';
import { createConversationMethods } from './conversation';
import { tenantStorage } from '../config/tenantContext';
import { createMessageMethods } from './message';
import { createModels } from '../models';

let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  createModels(mongoose);
  await mongoose.connect(mongo.getUri());
  await mongoose.models.Message.createIndexes();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

it('preserves, protects and reloads the complete source chain using the actual Mongo writers', async () => {
  const owner = {
    riverUserId: 'voice-owner',
    tenantId: 'voice-tenant',
    leafUserId: 'leaf-owner',
    sessionId: 'login-session',
  };
  await tenantStorage.run({ tenantId: owner.tenantId }, async () => {
    const conversationId = randomUUID();
    await mongoose.models.Conversation.create({
      conversationId,
      user: owner.riverUserId,
      title: 'Voice',
      endpoint: 'agents',
      messages: [],
    });
    const messages = createMessageMethods(mongoose);
    const conversations = createConversationMethods(mongoose, messages);
    const repository = createVoiceInputRepository(
      {
        ...messages,
        ...conversations,
        getConfig: async () => ({
          filters: {
            messages: {
              pii: {
                action: 'redact',
                fields: ['text'],
                starterPatterns: [],
                customPatterns: [
                  {
                    id: 'email',
                    label: 'Email',
                    regex: '[a-z]+@[a-z]+\\.[a-z]+',
                    category: 'email',
                  },
                ],
              },
            },
          },
        }),
        getKey: () => 'ab'.repeat(32),
      },
      owner,
    );
    const input = {
      userId: owner.riverUserId,
      sessionId: randomUUID(),
      conversationId,
      parentMessageId: '00000000-0000-0000-0000-000000000000',
      text: 'When can they reply?',
      context: {
        source: 'livekit-chat-context-v1' as const,
        selected_item_id: 'item_tail',
        items: [
          { item_id: 'item_prefix', text: 'Contact alice@example.com.' },
          { item_id: 'item_tail', text: 'When can they reply?' },
        ],
      },
    };
    const saved = await preserveVoiceInput(repository, input);
    const prefix = await repository.read(owner.riverUserId, conversationId, saved.parentMessageId);
    expect(prefix?.text).toBe(input.context.items[0].text);
    const Message: mongoose.Model<IMessage> = mongoose.models.Message;
    const raw = await Message.findOne({ messageId: saved.parentMessageId })
      .select('+privateText')
      .lean<IMessage>();
    expect(raw?.text).not.toContain('alice@example.com');
    expect(raw?.privateText).toBeDefined();
    expect(await preserveVoiceInput(repository, input)).toEqual(saved);
    expect(await mongoose.models.Message.countDocuments({ conversationId })).toBe(2);
    const conversation = await conversations.getConvo(owner.riverUserId, conversationId);
    expect(conversation?.messages).toHaveLength(2);
    await expect(
      repository.read('other-owner', conversationId, saved.parentMessageId),
    ).rejects.toThrow('VOICE_INPUT_OWNER_DENIED');
    const failedIndex = createVoiceInputRepository(
      {
        ...messages,
        ...conversations,
        saveConvo: async () => ({ message: 'Error saving conversation' }),
        getConfig: async () => ({}),
        getKey: () => 'ab'.repeat(32),
      },
      owner,
    );
    await expect(
      preserveVoiceInput(failedIndex, {
        ...input,
        sessionId: randomUUID(),
        text: 'Which is cheaper?',
        context: {
          source: 'livekit-chat-context-v1',
          selected_item_id: 'failed_index_tail',
          items: [{ item_id: 'failed_index_tail', text: 'Which is cheaper?' }],
        },
      }),
    ).rejects.toThrow('VOICE_INPUT_INDEX_FAILED');
  });
});
