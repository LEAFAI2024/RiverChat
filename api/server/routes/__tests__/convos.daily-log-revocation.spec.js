const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const { createHash } = require('node:crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createMethods, createModels } = require('@librechat/data-schemas');
const { NOTEBOOK_DAILY_SELECTION } = require('librechat-data-provider');

const MOCKS = '../__test-utils__/convos-route-mocks';
let mongo;
let mockDb;
let models;
let app;

jest.mock('~/server/services/leaf', () => ({
  history: {
    present: (_res, conversation) => conversation,
    prepare: (_req, _res, next) => next(),
    ids: jest.fn(() => undefined),
    listIds: jest.fn(async () => undefined),
    storageBindings: jest.fn(() => undefined),
    storageOwnerId: jest.fn((req) => req.user?.id),
    permits: jest.fn(() => true),
    verify: jest.fn(async () => true),
  },
  existingConversation: (_req, _res, next) => next(),
}));
jest.mock('~/server/services/PermissionService', () => ({ checkPermission: jest.fn() }));
jest.mock('~/server/controllers/workspace', () => ({
  protectMaster: (_req, _res, next) => next(),
}));
jest.mock('~/server/services/Config/app', () => ({ getAppConfig: jest.fn() }));
jest.mock('@librechat/agents', () => require(MOCKS).agents());
jest.mock('@librechat/api', () =>
  require(MOCKS).api({
    createContentFilter: jest.fn(() => (_req, _res, next) => next()),
    extractConversationTitleContent: jest.fn(() => []),
    extractStoredMessageContent: jest.fn((input) => [input]),
    inspectContent: jest.fn(() => null),
    contentFilterBlockResponse: jest.fn(),
    isContentFilterError: jest.fn((error) => error?.code === 'content_filter_block'),
    resolveNativeRequestTenantId: jest.fn((req) => req.user?.tenantId),
  }),
);
jest.mock('~/models', () => mockDb);
jest.mock('~/server/services/Config', () => require(MOCKS).appConfig());
jest.mock('~/server/middleware/requireJwtAuth', () => require(MOCKS).requireJwtAuth());
jest.mock('~/server/middleware', () => require(MOCKS).middlewarePassthrough());
jest.mock('~/server/utils/import/fork', () => require(MOCKS).forkUtils());
jest.mock('~/server/utils/import', () => require(MOCKS).importUtils());
jest.mock('~/cache/getLogStores', () => require(MOCKS).logStores());
jest.mock('~/server/routes/files/multer', () => require(MOCKS).multerSetup());
jest.mock('multer', () => require(MOCKS).multerLib());
jest.mock('~/server/services/Endpoints/azureAssistants', () => require(MOCKS).assistantEndpoint());
jest.mock('~/server/services/Endpoints/assistants', () => require(MOCKS).assistantEndpoint());
jest.mock('~/server/services/Endpoints/agents/subagentThreadStore', () =>
  require(MOCKS).subagentThreadStore(),
);
jest.mock('~/server/services/Endpoints/agents/backgroundCompletion', () => ({
  pendingBackgroundToolCompletions: { list: jest.fn() },
}));

describe('conversation deletion route revokes persisted Daily Logs for an authenticated request context', () => {
  const ownerId = new mongoose.Types.ObjectId().toString();
  const conversationId = 'http-delete-daily-log-source';
  const messageId = 'http-delete-source-message';
  const summary = 'Daily Log content that must be removed';
  const historicalSummary = 'Previous Daily Log content that must also be removed';
  const sourceText = 'Original conversation content';
  const sourceDate = new Date('2026-11-13T10:00:00.000Z');

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    models = createModels(mongoose);
    const methods = createMethods(mongoose);
    mockDb = { ...require(MOCKS).sharedModels(), ...methods };

    const convosRouter = require('../convos');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.user = { id: ownerId, role: 'USER' };
      req.config = { endpoints: { agents: {} } };
      next();
    });
    app.use('/api/convos', convosRouter);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongo.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      models.Conversation.deleteMany({}),
      models.Message.deleteMany({}),
      models.Notebook.deleteMany({}),
      models.NotebookDailyLogRevocation.deleteMany({}),
    ]);
  });

  it('writes a durable revocation and purges the log through the real route and data methods', async () => {
    const provenance = {
      version: 1,
      producer: 'notebook:daily',
      day: '2026-11-13',
      timezone: 'UTC',
      capturedAt: sourceDate.toISOString(),
      contentSha256: createHash('sha256').update(summary).digest('hex'),
      selection: NOTEBOOK_DAILY_SELECTION,
      sources: [
        {
          kind: 'message',
          conversationId,
          messageId,
          role: 'user',
          createdAt: sourceDate.toISOString(),
          updatedAt: sourceDate.toISOString(),
          sha256: createHash('sha256').update(sourceText).digest('hex'),
        },
      ],
    };

    await models.Conversation.create({ conversationId, user: ownerId, endpoint: 'agents' });
    await models.Message.create({
      messageId,
      conversationId,
      user: ownerId,
      text: sourceText,
      isCreatedByUser: true,
      createdAt: sourceDate,
      updatedAt: sourceDate,
    });
    await models.Notebook.create({
      id: 'daily-log-from-deleted-chat',
      user: new mongoose.Types.ObjectId(ownerId),
      kind: 'daily_log',
      title: 'Daily Log',
      content: summary,
      source: { kind: 'activity', reference: JSON.stringify(provenance) },
      archived: false,
      history: [
        {
          title: 'Previous Daily Log',
          content: historicalSummary,
          archived: false,
          revision: 1,
          changedAt: sourceDate,
        },
      ],
      createdAt: sourceDate,
      updatedAt: sourceDate,
    });

    const response = await request(app)
      .delete('/api/convos')
      .send({ arg: { conversationId } })
      .expect(201);

    expect(response.body.deletedCount).toBe(1);
    expect(response.text).not.toContain(summary);
    expect(response.text).not.toContain(historicalSummary);
    await expect(models.Conversation.exists({ user: ownerId, conversationId })).resolves.toBeNull();
    await expect(
      models.Message.exists({ user: ownerId, conversationId, messageId }),
    ).resolves.toBeNull();
    await expect(
      models.Notebook.exists({ user: ownerId, id: 'daily-log-from-deleted-chat' }),
    ).resolves.toBeNull();
    await expect(
      models.NotebookDailyLogRevocation.findOne({
        user: ownerId,
        tenantId: null,
        conversationId,
      }).lean(),
    ).resolves.toMatchObject({ state: 'complete' });
  });

  it('fails the delete route and retains the source while Daily Log purge is pending', async () => {
    await models.Conversation.create({ conversationId, user: ownerId, endpoint: 'agents' });
    await models.Message.create({
      messageId,
      conversationId,
      user: ownerId,
      text: sourceText,
      isCreatedByUser: true,
      createdAt: sourceDate,
      updatedAt: sourceDate,
    });
    const pendingContent = 'Content awaiting physical removal';
    const pendingProvenance = {
      version: 1,
      producer: 'notebook:daily',
      day: '2026-11-13',
      timezone: 'UTC',
      capturedAt: sourceDate.toISOString(),
      contentSha256: createHash('sha256').update(pendingContent).digest('hex'),
      selection: NOTEBOOK_DAILY_SELECTION,
      sources: [
        {
          kind: 'message',
          conversationId,
          messageId,
          role: 'user',
          createdAt: sourceDate.toISOString(),
          updatedAt: sourceDate.toISOString(),
          sha256: createHash('sha256').update(sourceText).digest('hex'),
        },
      ],
    };
    await models.Notebook.create({
      id: 'daily-log-with-failed-purge',
      user: new mongoose.Types.ObjectId(ownerId),
      kind: 'daily_log',
      title: 'Daily Log',
      content: pendingContent,
      source: { kind: 'activity', reference: JSON.stringify(pendingProvenance) },
      archived: false,
      createdAt: sourceDate,
      updatedAt: sourceDate,
    });
    const failPurge = jest
      .spyOn(models.Notebook, 'deleteMany')
      .mockRejectedValueOnce(new Error('private purge diagnostic'));

    try {
      const response = await request(app)
        .delete('/api/convos')
        .send({ arg: { conversationId } })
        .expect(500, 'Error clearing conversations');
      expect(response.text).not.toContain('private purge diagnostic');
    } finally {
      failPurge.mockRestore();
    }

    await expect(
      models.Conversation.exists({ user: ownerId, conversationId }),
    ).resolves.not.toBeNull();
    await expect(
      models.Message.exists({ user: ownerId, conversationId, messageId }),
    ).resolves.not.toBeNull();
    await expect(
      models.Notebook.exists({ user: ownerId, id: 'daily-log-with-failed-purge' }),
    ).resolves.not.toBeNull();
    await expect(
      models.NotebookDailyLogRevocation.findOne({
        user: ownerId,
        tenantId: null,
        conversationId,
      }).lean(),
    ).resolves.toMatchObject({ state: 'pending' });

    await expect(mockDb.processPendingDailyLogRevocations()).resolves.toEqual({
      complete: true,
      processed: 1,
    });
    await expect(
      models.Notebook.exists({ user: ownerId, id: 'daily-log-with-failed-purge' }),
    ).resolves.toBeNull();
    await expect(
      models.NotebookDailyLogRevocation.findOne({
        user: ownerId,
        tenantId: null,
        conversationId,
      }).lean(),
    ).resolves.toMatchObject({ state: 'complete' });
  });
});
