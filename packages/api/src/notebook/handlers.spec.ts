import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NOTEBOOK_DAILY_SELECTION } from 'librechat-data-provider';
import { createMethods, createModels } from '@librechat/data-schemas';
import { createNotebookDailyRuntime } from './runtime';
import { createNotebookHandlers } from './handlers';

let mongo: MongoMemoryServer;
let models: ReturnType<typeof createModels>;
let methods: ReturnType<typeof createMethods>;
const a = new mongoose.Types.ObjectId().toString();
const b = new mongoose.Types.ObjectId().toString();
const app = express();
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri(), { autoIndex: false });
  models = createModels(mongoose);
  methods = createMethods(mongoose);
  const handlers = createNotebookHandlers(models.Notebook, models);
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { user: { id: req.headers['x-owner'] } });
    next();
  });
  app.get('/notes', handlers.list);
  app.post('/notes', handlers.create);
  app.patch('/notes/:id', handlers.update);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([
    models.Notebook.deleteMany({}),
    models.NotebookDailyLogRevocation.deleteMany({}),
    models.Message.deleteMany({}),
    models.Conversation.deleteMany({}),
  ]);
});
const note = { title: '[Test] Meeting', content: 'Collect the water tank report.' };
it('persists, searches and isolates owners', async () => {
  const saved = await request(app).post('/notes').set('x-owner', a).send(note).expect(201);
  const read = await request(app).get('/notes?kind=note&q=water').set('x-owner', a).expect(200);
  expect(read.body.items[0].id).toBe(saved.body.id);
  expect(read.body.items[0].source.kind).toBe('manual');
  expect((await request(app).get('/notes?kind=note').set('x-owner', b)).body.items).toHaveLength(0);
  await request(app)
    .patch(`/notes/${saved.body.id}`)
    .set('x-owner', b)
    .send({ revision: 0, title: 'Denied' })
    .expect(404);
});
it('edits with optimistic revision and archives without deletion', async () => {
  const saved = await request(app).post('/notes').set('x-owner', a).send(note);
  const edited = await request(app)
    .patch(`/notes/${saved.body.id}`)
    .set('x-owner', a)
    .send({ revision: 0, content: 'Updated plan.' })
    .expect(200);
  expect(edited.body.revision).toBe(1);
  const stored = await mongoose.models.Notebook.findOne({ id: saved.body.id });
  expect(stored.history[0].content).toBe(note.content);
  await request(app)
    .patch(`/notes/${saved.body.id}`)
    .set('x-owner', a)
    .send({ revision: 0, title: 'Stale' })
    .expect(409);
  await request(app)
    .patch(`/notes/${saved.body.id}`)
    .set('x-owner', a)
    .send({ revision: 1, archived: true })
    .expect(200);
  expect((await request(app).get('/notes?kind=note').set('x-owner', a)).body.items).toHaveLength(0);
  expect(await mongoose.models.Notebook.countDocuments()).toBe(1);
});
it('rejects invalid input, source forging and missing authentication', async () => {
  await request(app).post('/notes').send(note).expect(401);
  for (const input of [
    { title: '', content: 'Text' },
    { title: 'Missing' },
    { ...note, user: b },
    { ...note, kind: 'daily_log' },
    { ...note, source: { kind: 'activity', reference: 'invented' } },
  ]) {
    await request(app).post('/notes').set('x-owner', a).send(input).expect(400);
  }
  await request(app).get('/notes?kind=other').set('x-owner', a).expect(400);
  await request(app).get('/notes?kind=note&cursor=bad').set('x-owner', a).expect(400);
  expect(await mongoose.models.Notebook.countDocuments()).toBe(0);
});
it('does not manufacture daily logs and treats search literally', async () => {
  await request(app).post('/notes').set('x-owner', a).send(note);
  expect(
    (await request(app).get('/notes?kind=daily_log').set('x-owner', a)).body.items,
  ).toHaveLength(0);
  expect(
    (await request(app).get('/notes?kind=note&q=.*').set('x-owner', a)).body.items,
  ).toHaveLength(0);
});

it('preserves and hides Daily Logs with invalid provenance or content hashes during revocation', async () => {
  const model = models.Notebook;
  const invalidProvenance = {
    version: 1,
    producer: 'notebook:daily',
    day: '2026-10-17',
    timezone: 'UTC',
    capturedAt: '2026-10-17T12:00:00.000Z',
    contentSha256: createHash('sha256').update('different content').digest('hex'),
    selection: NOTEBOOK_DAILY_SELECTION,
    sources: [
      {
        kind: 'message',
        conversationId: 'conversation-1',
        messageId: 'message-1',
        role: 'assistant',
        createdAt: '2026-10-17T11:00:00.000Z',
        updatedAt: '2026-10-17T11:00:00.000Z',
        sha256: 'a'.repeat(64),
      },
    ],
  };

  await model.collection.insertOne({
    id: 'daily-invalid-provenance',
    user: new mongoose.Types.ObjectId(a),
    kind: 'daily_log',
    title: 'Daily log',
    content: 'Summary',
    source: { kind: 'activity', reference: 'not-json' },
    archived: false,
    history: [],
    createdAt: new Date('2026-10-17T12:00:00.000Z'),
    updatedAt: new Date('2026-10-17T12:00:00.000Z'),
  });
  await methods.revokeDailyLogsForConversations(a, [{ conversationId: 'conversation-1' }]);
  await expect(model.exists({ user: a, id: 'daily-invalid-provenance' })).resolves.not.toBeNull();
  const invalidReference = await request(app)
    .get('/notes?kind=daily_log')
    .set('x-owner', a)
    .expect(200);
  expect(invalidReference.body.items).toEqual([]);

  await model.deleteMany({ user: a, kind: 'daily_log' });
  await model.collection.insertOne({
    id: 'daily-invalid-content-hash',
    user: new mongoose.Types.ObjectId(a),
    kind: 'daily_log',
    title: 'Daily log',
    content: 'Summary',
    source: { kind: 'activity', reference: JSON.stringify(invalidProvenance) },
    archived: false,
    history: [],
    createdAt: new Date('2026-10-17T12:00:00.000Z'),
    updatedAt: new Date('2026-10-17T12:00:00.000Z'),
  });
  await methods.revokeDailyLogsForConversations(a, [{ conversationId: 'conversation-1' }]);
  await expect(model.exists({ user: a, id: 'daily-invalid-content-hash' })).resolves.not.toBeNull();
  const invalidHash = await request(app).get('/notes?kind=daily_log').set('x-owner', a).expect(200);
  expect(invalidHash.body.items).toEqual([]);
});

it('does not return an archived daily log after its conversation is revoked', async () => {
  const conversationId = 'revoked-archive-chat';
  const messageId = 'revoked-archive-message';
  const content = 'Private daily log content';
  const text = 'Sensitive source conversation text';
  const createdAt = new Date('2026-10-17T11:00:00.000Z');
  const provenance = {
    version: 1,
    producer: 'notebook:daily',
    day: '2026-10-17',
    timezone: 'UTC',
    capturedAt: '2026-10-17T12:00:00.000Z',
    contentSha256: createHash('sha256').update(content).digest('hex'),
    selection: NOTEBOOK_DAILY_SELECTION,
    sources: [
      {
        kind: 'message',
        conversationId,
        messageId,
        role: 'user',
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
        sha256: createHash('sha256').update(text).digest('hex'),
      },
    ],
  };

  await models.Conversation.create({ conversationId, user: a, endpoint: 'agents' });
  await models.Message.create({
    messageId,
    conversationId,
    user: a,
    text,
    isCreatedByUser: true,
    createdAt,
    updatedAt: createdAt,
  });
  await models.Notebook.create({
    id: 'daily-revoked-archive',
    user: new mongoose.Types.ObjectId(a),
    kind: 'daily_log',
    title: 'Daily log',
    content,
    source: { kind: 'activity', reference: JSON.stringify(provenance) },
    archived: false,
    history: [],
    createdAt,
    updatedAt: createdAt,
  });
  await models.NotebookDailyLogRevocation.create({
    user: a,
    tenantId: null,
    conversationId,
    state: 'pending',
  });

  const response = await request(app)
    .patch('/notes/daily-revoked-archive')
    .set('x-owner', a)
    .send({ revision: 0, archived: true })
    .expect(404);

  expect(response.body).toEqual({ error: 'NOTE_NOT_FOUND' });
  expect(response.text).not.toContain(content);
  expect(await models.Notebook.findOne({ id: 'daily-revoked-archive' }).lean()).toMatchObject({
    archived: false,
  });
});

it('does not create history entries when archiving a Daily Log', async () => {
  const conversationId = 'archive-history-free-chat';
  const messageId = 'archive-history-free-message';
  const content = 'Current daily log content';
  const text = 'Current source message';
  const createdAt = new Date('2026-10-17T11:00:00.000Z');
  const provenance = {
    version: 1,
    producer: 'notebook:daily',
    day: '2026-10-17',
    timezone: 'UTC',
    capturedAt: '2026-10-17T12:00:00.000Z',
    contentSha256: createHash('sha256').update(content).digest('hex'),
    selection: NOTEBOOK_DAILY_SELECTION,
    sources: [
      {
        kind: 'message',
        conversationId,
        messageId,
        role: 'user',
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
        sha256: createHash('sha256').update(text).digest('hex'),
      },
    ],
  };
  await models.Conversation.create({ conversationId, user: a, endpoint: 'agents' });
  await models.Message.create({
    messageId,
    conversationId,
    user: a,
    text,
    isCreatedByUser: true,
    createdAt,
    updatedAt: createdAt,
  });
  await models.Notebook.create({
    id: 'daily-archive-history-free',
    user: new mongoose.Types.ObjectId(a),
    kind: 'daily_log',
    title: 'Daily log',
    content,
    source: { kind: 'activity', reference: JSON.stringify(provenance) },
    archived: false,
    history: [],
    createdAt,
    updatedAt: createdAt,
  });

  const response = await request(app)
    .patch('/notes/daily-archive-history-free')
    .set('x-owner', a)
    .send({ revision: 0, archived: true })
    .expect(200);

  expect(response.body).toMatchObject({ id: 'daily-archive-history-free', archived: true });
  expect(response.body).not.toHaveProperty('history');
  await expect(
    models.Notebook.findOne({ id: 'daily-archive-history-free' }).lean(),
  ).resolves.toMatchObject({ archived: true, history: [] });
});

it('retries a durable Daily Log purge after the runtime is restarted', async () => {
  const conversationId = 'runtime-retry-chat';
  const messageId = 'runtime-retry-message';
  const content = 'Private runtime retry summary';
  const text = 'Sensitive runtime retry source';
  const createdAt = new Date('2026-10-17T11:00:00.000Z');
  const provenance = {
    version: 1,
    producer: 'notebook:daily',
    day: '2026-10-17',
    timezone: 'UTC',
    capturedAt: '2026-10-17T12:00:00.000Z',
    contentSha256: createHash('sha256').update(content).digest('hex'),
    selection: NOTEBOOK_DAILY_SELECTION,
    sources: [
      {
        kind: 'message',
        conversationId,
        messageId,
        role: 'user',
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
        sha256: createHash('sha256').update(text).digest('hex'),
      },
    ],
  };

  await models.Conversation.create({ conversationId, user: a, endpoint: 'agents' });
  await models.Message.create({
    messageId,
    conversationId,
    user: a,
    text,
    isCreatedByUser: true,
    createdAt,
    updatedAt: createdAt,
  });
  await models.Notebook.create({
    id: 'daily-runtime-retry',
    user: new mongoose.Types.ObjectId(a),
    kind: 'daily_log',
    title: 'Daily log',
    content,
    source: { kind: 'activity', reference: JSON.stringify(provenance) },
    archived: false,
    history: [],
    createdAt,
    updatedAt: createdAt,
  });

  const initialPurge = jest
    .spyOn(models.Notebook, 'deleteMany')
    .mockRejectedValueOnce(new Error('database unavailable'));
  try {
    await expect(methods.revokeDailyLogsForConversations(a, [{ conversationId }])).resolves.toEqual(
      {
        ok: false,
        code: 'DAILY_LOG_REVOCATION_PURGE_FAILED',
      },
    );
  } finally {
    initialPurge.mockRestore();
  }
  await expect(
    models.NotebookDailyLogRevocation.findOne({ user: a, conversationId }),
  ).resolves.toMatchObject({ state: 'pending' });

  const startRuntime = (
    processPendingDailyLogRevocations: () => Promise<{ complete: boolean; processed: number }>,
  ) =>
    createNotebookDailyRuntime(
      { enabled: false },
      { resolve: async () => undefined },
      {
        listOwners: async () => [],
        getRole: async () => undefined,
        generate: async () => ({
          status: 'empty' as const,
          day: '2026-10-17',
          timezone: 'UTC',
          capturedAt: '2026-10-17T12:00:00.000Z',
        }),
        processPendingDailyLogRevocations,
      },
    );

  let resolveFailedAttempt!: (result: { complete: boolean; processed: number }) => void;
  let rejectFailedAttempt!: (error: unknown) => void;
  const failedAttempt = new Promise<{ complete: boolean; processed: number }>((resolve, reject) => {
    resolveFailedAttempt = resolve;
    rejectFailedAttempt = reject;
  });
  const failingPurge = jest
    .spyOn(models.Notebook, 'deleteMany')
    .mockRejectedValueOnce(new Error('database unavailable'));
  const firstRuntime = startRuntime(async () => {
    try {
      const result = await methods.processPendingDailyLogRevocations();
      resolveFailedAttempt(result);
      return result;
    } catch (error) {
      rejectFailedAttempt(error);
      throw error;
    }
  });
  const failedResult = await failedAttempt.finally(async () => {
    try {
      await firstRuntime.stop();
    } finally {
      failingPurge.mockRestore();
    }
  });

  expect(failedResult).toEqual({ complete: false, processed: 0 });

  const hidden = await request(app).get('/notes?kind=daily_log').set('x-owner', a).expect(200);
  expect(hidden.body.items).toEqual([]);
  expect(hidden.text).not.toContain(content);
  await expect(models.Notebook.exists({ id: 'daily-runtime-retry' })).resolves.not.toBeNull();

  let resolveRetry!: (result: { complete: boolean; processed: number }) => void;
  let rejectRetry!: (error: unknown) => void;
  const retryAttempt = new Promise<{ complete: boolean; processed: number }>((resolve, reject) => {
    resolveRetry = resolve;
    rejectRetry = reject;
  });
  const secondRuntime = startRuntime(async () => {
    try {
      const result = await methods.processPendingDailyLogRevocations();
      resolveRetry(result);
      return result;
    } catch (error) {
      rejectRetry(error);
      throw error;
    }
  });
  const retryResult = await retryAttempt.finally(() => secondRuntime.stop());

  expect(retryResult).toEqual({ complete: true, processed: 1 });
  await expect(models.Notebook.exists({ id: 'daily-runtime-retry' })).resolves.toBeNull();
  await expect(
    models.NotebookDailyLogRevocation.findOne({ user: a, conversationId }),
  ).resolves.toMatchObject({ state: 'complete' });
  await request(app).get('/notes?kind=daily_log').set('x-owner', a).expect(200, { items: [] });
});
