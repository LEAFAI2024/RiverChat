import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NOTEBOOK_DAILY_SELECTION } from 'librechat-data-provider';
import type { Model } from 'mongoose';
import type { IConversation, IMessage } from '~/types';
import { CONVERSATION_IMPORT_CLEANUP_CHUNK_SIZE, createConversationImportMethods } from './import';
import { createNotebookDailyLogRevocationModel } from '~/models/notebookDailyLogRevocation';
import { runAsSystem, tenantStorage } from '~/config/tenantContext';
import { createNotebookModel } from '~/models/notebook';
import { createModels } from '~/models';
import { createMethods } from './index';

createModels(mongoose);
const Conversation = mongoose.models.Conversation as Model<IConversation>;
const Message = mongoose.models.Message as Model<IMessage>;
const Notebook = createNotebookModel(mongoose);
const DailyLogRevocation = createNotebookDailyLogRevocationModel(mongoose);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

async function createDailyLogForMessage(input: {
  user: string;
  tenantId: string;
  conversationId: string;
  messageId: string;
  sourceContent: string;
  dailyLogContent: string;
  timestamp: Date;
}): Promise<void> {
  const provenance = {
    version: 1 as const,
    producer: 'notebook:daily' as const,
    day: input.timestamp.toISOString().slice(0, 10),
    timezone: 'UTC',
    capturedAt: input.timestamp.toISOString(),
    contentSha256: hash(input.dailyLogContent),
    selection: NOTEBOOK_DAILY_SELECTION,
    sources: [
      {
        kind: 'message' as const,
        conversationId: input.conversationId,
        messageId: input.messageId,
        role: 'user' as const,
        createdAt: input.timestamp.toISOString(),
        updatedAt: input.timestamp.toISOString(),
        sha256: hash(input.sourceContent),
      },
    ],
  };

  await new Notebook({
    id: `daily-log-${input.conversationId}`,
    user: input.user,
    tenantId: input.tenantId,
    kind: 'daily_log',
    title: 'Imported source Daily Log',
    content: input.dailyLogContent,
    source: { kind: 'activity', reference: JSON.stringify(provenance) },
    archived: false,
    history: [],
    createdAt: input.timestamp,
    updatedAt: input.timestamp,
  }).save({ timestamps: false });
}

describe('conversation import cleanup methods', () => {
  let mongoServer: MongoMemoryServer;

  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    await Notebook.init();
    await DailyLogRevocation.init();
  });

  beforeEach(async () => {
    await mongoose.connection.dropDatabase();
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  });

  it('removes only the generated IDs for the authenticated owner and tenant', async () => {
    const methods = createMethods(mongoose);
    const project = await tenantStorage.run({ tenantId: 'tenant-a', userId: 'owner-a' }, async () =>
      methods.createChatProject('owner-a', { name: 'Imported chats' }),
    );
    const chatProjectId = project._id!.toString();
    const target = {
      user: 'owner-a',
      conversationId: 'generated-target',
      tenantId: 'tenant-a',
      chatProjectId,
    };
    const records = [
      target,
      { ...target, conversationId: 'untouched-id' },
      { ...target, user: 'owner-b' },
      { ...target, tenantId: 'tenant-b' },
    ];

    await runAsSystem(async () => {
      await mongoose.models.Conversation.insertMany(
        records.map((record) => ({
          ...record,
          endpoint: 'openAI',
          title: record.conversationId,
          createdAt: new Date(
            record.conversationId === target.conversationId
              ? '2026-02-01T00:00:00.000Z'
              : '2026-01-01T00:00:00.000Z',
          ),
          updatedAt: new Date(
            record.conversationId === target.conversationId
              ? '2026-02-01T00:00:00.000Z'
              : '2026-01-01T00:00:00.000Z',
          ),
        })),
      );
      await mongoose.models.Message.insertMany(
        records.map((record, index) => ({
          ...record,
          messageId: `message-${index}`,
          parentMessageId: '00000000-0000-0000-0000-000000000000',
          text: record.conversationId,
        })),
      );
      await mongoose.models.ChatProject.updateOne(
        { _id: project._id },
        {
          $set: {
            conversationCount: 2,
            lastConversationAt: new Date('2026-02-01T00:00:00.000Z'),
            lastConversationId: target.conversationId,
          },
        },
      );
    });

    await tenantStorage.run({ tenantId: target.tenantId, userId: target.user }, async () => {
      const scope = {
        user: target.user,
        conversationIds: [target.conversationId],
        tenantId: target.tenantId,
      };
      await methods.deleteImportedMessages(scope);
      await methods.deleteImportedConversations(scope);
    });

    const remaining = await runAsSystem(async () => {
      const conversations = await mongoose.models.Conversation.find({}).lean();
      const messages = await mongoose.models.Message.find({}).lean();
      const refreshedProject = await mongoose.models.ChatProject.findById(project._id).lean();
      return { conversations, messages, refreshedProject };
    });
    expect(remaining.conversations).toHaveLength(3);
    expect(remaining.messages).toHaveLength(3);
    expect(
      remaining.conversations.some(
        (record) =>
          record.user === target.user &&
          record.tenantId === target.tenantId &&
          record.conversationId === target.conversationId,
      ),
    ).toBe(false);
    expect(
      remaining.messages.some(
        (record) =>
          record.user === target.user &&
          record.tenantId === target.tenantId &&
          record.conversationId === target.conversationId,
      ),
    ).toBe(false);
    expect(remaining.refreshedProject).toMatchObject({
      conversationCount: 1,
      lastConversationId: 'untouched-id',
    });
  });

  it('requires an absent tenant field for tenantless cleanup', async () => {
    const methods = createMethods(mongoose);
    const base = { user: 'owner-a', conversationId: 'generated-target' };
    await runAsSystem(async () => {
      await mongoose.models.Conversation.insertMany([
        { ...base, endpoint: 'openAI', title: 'tenantless' },
        { ...base, endpoint: 'openAI', tenantId: 'tenant-a', title: 'tenant' },
      ]);
      await mongoose.models.Message.insertMany([
        { ...base, messageId: 'tenantless-message', text: 'tenantless' },
        { ...base, tenantId: 'tenant-a', messageId: 'tenant-message', text: 'tenant' },
      ]);
    });

    await methods.deleteImportedMessages({
      user: base.user,
      conversationIds: [base.conversationId],
    });
    await methods.deleteImportedConversations({
      user: base.user,
      conversationIds: [base.conversationId],
    });

    const remaining = await runAsSystem(async () => ({
      conversations: await mongoose.models.Conversation.find({}).lean(),
      messages: await mongoose.models.Message.find({}).lean(),
    }));
    expect(remaining.conversations).toHaveLength(1);
    expect(remaining.conversations[0].tenantId).toBe('tenant-a');
    expect(remaining.messages).toHaveLength(1);
    expect(remaining.messages[0].tenantId).toBe('tenant-a');
  });

  it('revokes Daily Logs before deleting imported messages or conversations', async () => {
    const methods = createMethods(mongoose);
    const user = new mongoose.Types.ObjectId().toString();
    const tenantId = 'tenant-a';
    const conversationId = 'imported-chat-with-daily-log';
    const messageId = 'imported-message-with-daily-log';
    const timestamp = new Date('2026-11-14T00:00:00.000Z');
    const sourceContent = 'Imported message captured by a Daily Log';
    const dailyLogContent = 'Daily Log copied imported conversation content';
    const scope = { user, tenantId, conversationIds: [conversationId] };

    await runAsSystem(async () => {
      await Conversation.create({
        user,
        tenantId,
        conversationId,
        endpoint: 'openAI',
        title: 'Imported conversation',
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      await Message.create({
        user,
        tenantId,
        conversationId,
        messageId,
        parentMessageId: '00000000-0000-0000-0000-000000000000',
        text: sourceContent,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      await createDailyLogForMessage({
        user,
        tenantId,
        conversationId,
        messageId,
        sourceContent,
        dailyLogContent,
        timestamp,
      });
    });

    const revocationWrite = jest.spyOn(DailyLogRevocation, 'updateOne');
    const dailyLogDelete = jest.spyOn(Notebook, 'deleteMany');
    const messageDelete = jest.spyOn(Message, 'deleteMany');
    const conversationDelete = jest.spyOn(Conversation, 'deleteMany');
    try {
      await tenantStorage.run({ tenantId, userId: user }, async () => {
        await methods.deleteImportedMessages(scope);
        await methods.deleteImportedConversations(scope);
      });

      expect(revocationWrite).toHaveBeenCalled();
      expect(dailyLogDelete).toHaveBeenCalled();
      expect(revocationWrite.mock.invocationCallOrder[0]).toBeLessThan(
        dailyLogDelete.mock.invocationCallOrder[0],
      );
      expect(dailyLogDelete.mock.invocationCallOrder[0]).toBeLessThan(
        messageDelete.mock.invocationCallOrder[0],
      );
      expect(messageDelete.mock.invocationCallOrder[0]).toBeLessThan(
        conversationDelete.mock.invocationCallOrder[0],
      );

      const persisted = await runAsSystem(async () => ({
        conversation: await Conversation.findOne({ user, tenantId, conversationId }).lean(),
        message: await Message.findOne({ user, tenantId, conversationId, messageId }).lean(),
        dailyLog: await Notebook.findOne({
          user,
          tenantId,
          id: `daily-log-${conversationId}`,
        }).lean(),
        revocation: await DailyLogRevocation.findOne({
          user,
          tenantId,
          conversationId,
        }).lean(),
      }));
      expect(persisted.conversation).toBeNull();
      expect(persisted.message).toBeNull();
      expect(persisted.dailyLog).toBeNull();
      expect(persisted.revocation).toMatchObject({ state: 'complete' });
    } finally {
      revocationWrite.mockRestore();
      dailyLogDelete.mockRestore();
      messageDelete.mockRestore();
      conversationDelete.mockRestore();
    }
  });

  it('revokes Daily Logs for orphaned imported messages without a Conversation row', async () => {
    const methods = createMethods(mongoose);
    const user = new mongoose.Types.ObjectId().toString();
    const tenantId = 'tenant-a';
    const conversationId = 'orphaned-imported-chat-with-daily-log';
    const messageId = 'orphaned-imported-message-with-daily-log';
    const timestamp = new Date('2026-11-14T00:00:00.000Z');
    const sourceContent = 'Orphaned imported message captured by a Daily Log';
    const dailyLogContent = 'Daily Log copied orphaned imported conversation content';
    const scope = { user, tenantId, conversationIds: [conversationId] };

    await runAsSystem(async () => {
      await Message.create({
        user,
        tenantId,
        conversationId,
        messageId,
        parentMessageId: '00000000-0000-0000-0000-000000000000',
        text: sourceContent,
        createdAt: timestamp,
        updatedAt: timestamp,
      });
      await createDailyLogForMessage({
        user,
        tenantId,
        conversationId,
        messageId,
        sourceContent,
        dailyLogContent,
        timestamp,
      });
    });

    const revocationWrite = jest.spyOn(DailyLogRevocation, 'updateOne');
    const dailyLogDelete = jest.spyOn(Notebook, 'deleteMany');
    const messageDelete = jest.spyOn(Message, 'deleteMany');
    try {
      await tenantStorage.run({ tenantId, userId: user }, () =>
        methods.deleteImportedMessages(scope),
      );

      expect(revocationWrite).toHaveBeenCalled();
      expect(dailyLogDelete).toHaveBeenCalled();
      expect(revocationWrite.mock.invocationCallOrder[0]).toBeLessThan(
        messageDelete.mock.invocationCallOrder[0],
      );
      expect(dailyLogDelete.mock.invocationCallOrder[0]).toBeLessThan(
        messageDelete.mock.invocationCallOrder[0],
      );

      const persisted = await runAsSystem(async () => ({
        conversation: await Conversation.findOne({ user, tenantId, conversationId }).lean(),
        message: await Message.findOne({ user, tenantId, conversationId, messageId }).lean(),
        dailyLog: await Notebook.findOne({
          user,
          tenantId,
          id: `daily-log-${conversationId}`,
        }).lean(),
        revocation: await DailyLogRevocation.findOne({ user, tenantId, conversationId }).lean(),
      }));
      expect(persisted.conversation).toBeNull();
      expect(persisted.message).toBeNull();
      expect(persisted.dailyLog).toBeNull();
      expect(persisted.revocation).toMatchObject({ state: 'complete' });
    } finally {
      revocationWrite.mockRestore();
      dailyLogDelete.mockRestore();
      messageDelete.mockRestore();
    }
  });

  it('fails closed before import cleanup when Daily Log revocation is unavailable', async () => {
    const user = new mongoose.Types.ObjectId().toString();
    const tenantId = 'tenant-a';
    const conversationId = 'import-cleanup-revocation-unavailable';
    const scope = { user, tenantId, conversationIds: [conversationId] };
    await runAsSystem(async () => {
      await Conversation.create({
        user,
        tenantId,
        conversationId,
        endpoint: 'openAI',
        title: 'Retained while revocation is unavailable',
      });
      await Message.create({
        user,
        tenantId,
        conversationId,
        messageId: 'retained-message',
        parentMessageId: '00000000-0000-0000-0000-000000000000',
        text: 'Retained while revocation is unavailable',
      });
    });

    const methods = createConversationImportMethods(mongoose);
    await tenantStorage.run({ tenantId, userId: user }, async () => {
      await expect(methods.deleteImportedMessages(scope)).rejects.toThrow(
        'DAILY_LOG_REVOCATION_UNAVAILABLE',
      );
      await expect(methods.deleteImportedConversations(scope)).rejects.toThrow(
        'DAILY_LOG_REVOCATION_UNAVAILABLE',
      );
    });

    const persisted = await runAsSystem(async () => ({
      conversation: await Conversation.findOne({ user, tenantId, conversationId }).lean(),
      message: await Message.findOne({ user, tenantId, conversationId }).lean(),
    }));
    expect(persisted.conversation).not.toBeNull();
    expect(persisted.message).not.toBeNull();
  });

  it('chunks every cleanup query while retaining its exact owner and tenant scope', async () => {
    const deleteMessages = jest.fn().mockResolvedValue(undefined);
    const findProjects = jest.fn().mockResolvedValue([]);
    const findMasters = jest.fn().mockResolvedValue([]);
    const deleteConversations = jest.fn().mockResolvedValue(undefined);
    const cleanupMongoose = {
      isObjectIdOrHexString: () => false,
      models: {
        Message: { deleteMany: deleteMessages },
        Conversation: {
          distinct: (field: string, filter: Record<string, unknown>) =>
            field === 'conversationId' ? findMasters(filter) : findProjects(field, filter),
          deleteMany: deleteConversations,
        },
      },
    } as unknown as typeof mongoose;
    const methods = createConversationImportMethods(cleanupMongoose);
    const conversationIds = Array.from(
      { length: CONVERSATION_IMPORT_CLEANUP_CHUNK_SIZE * 2 + 1 },
      (_, index) => `generated-${index}`,
    );
    const scope = { user: 'owner-a', tenantId: 'tenant-a', conversationIds };

    await methods.deleteImportedMessages(scope);
    await methods.deleteImportedConversations(scope);

    for (const cleanupMock of [deleteMessages, findMasters, findProjects, deleteConversations]) {
      expect(cleanupMock).toHaveBeenCalledTimes(3);
      const filters = cleanupMock.mock.calls.map((call) => call.at(-1));
      expect(filters.flatMap((filter) => filter.conversationId.$in)).toEqual(conversationIds);
      expect(filters.every((filter) => filter.user === scope.user)).toBe(true);
      expect(filters.every((filter) => filter.tenantId === scope.tenantId)).toBe(true);
      expect(
        filters.every(
          (filter) => filter.conversationId.$in.length <= CONVERSATION_IMPORT_CLEANUP_CHUNK_SIZE,
        ),
      ).toBe(true);
    }
  });
});
