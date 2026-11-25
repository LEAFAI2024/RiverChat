import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  AGENT_CHECKPOINT_DELETION_COLLECTION,
  createAgentConversationDeletionMethods,
} from './agentConversationDeletion';
import { tenantStorage } from '~/config/tenantContext';

describe('Agent conversation deletion admission', () => {
  let server: MongoMemoryServer;
  let db: InstanceType<typeof mongoose.Mongoose>;

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    db = new mongoose.Mongoose();
    await db.connect(server.getUri(), { autoIndex: false });
  });

  afterAll(async () => {
    await db.disconnect();
    await server.stop();
  });

  it('matches only the owner, conversation, and active tenant deletion marker', async () => {
    const methods = createAgentConversationDeletionMethods(db);
    await db.connection.db!.collection(AGENT_CHECKPOINT_DELETION_COLLECTION).insertMany([
      { userId: 'owner-a', threadId: 'conversation-a', tenantId: 'tenant-a' },
      { userId: 'owner-a', threadId: 'conversation-b', tenantId: 'tenant-a' },
      { userId: 'owner-b', threadId: 'conversation-a', tenantId: 'tenant-a' },
      { userId: 'owner-a', threadId: 'conversation-a', tenantId: 'tenant-b' },
    ]);

    await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
      await expect(
        methods.isAgentConversationDeletionPending({
          ownerUserId: 'owner-a',
          conversationId: 'conversation-a',
          tenantId: 'tenant-a',
        }),
      ).resolves.toBe(true);
      await expect(
        methods.isAgentConversationDeletionPending({
          ownerUserId: 'owner-a',
          conversationId: 'conversation-b',
          tenantId: 'tenant-a',
        }),
      ).resolves.toBe(true);
      await expect(
        methods.isAgentConversationDeletionPending({
          ownerUserId: 'owner-c',
          conversationId: 'conversation-a',
          tenantId: 'tenant-a',
        }),
      ).resolves.toBe(false);
      await expect(
        methods.isAgentConversationDeletionPending({
          ownerUserId: 'owner-a',
          conversationId: 'conversation-a',
          tenantId: 'tenant-b',
        }),
      ).rejects.toThrow('AGENT_CONVERSATION_DELETION_SCOPE_MISMATCH');
    });
  });

  it('reads legacy unscoped deletion markers only outside tenant scope', async () => {
    const methods = createAgentConversationDeletionMethods(db);
    await db.connection.db!.collection(AGENT_CHECKPOINT_DELETION_COLLECTION).insertOne({
      userId: 'owner-unscoped',
      threadId: 'conversation-unscoped',
    });

    await tenantStorage.run({}, async () => {
      await expect(
        methods.isAgentConversationDeletionPending({
          ownerUserId: 'owner-unscoped',
          conversationId: 'conversation-unscoped',
        }),
      ).resolves.toBe(true);
    });

    await tenantStorage.run({ tenantId: 'tenant-a' }, async () => {
      await expect(
        methods.isAgentConversationDeletionPending({
          ownerUserId: 'owner-unscoped',
          conversationId: 'conversation-unscoped',
        }),
      ).rejects.toThrow('AGENT_CONVERSATION_DELETION_SCOPE_MISMATCH');
    });
  });
});
