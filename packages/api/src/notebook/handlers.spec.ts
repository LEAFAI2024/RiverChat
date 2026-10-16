import { createHash } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels } from '@librechat/data-schemas';
import { NOTEBOOK_DAILY_SELECTION } from 'librechat-data-provider';
import { createNotebookHandlers } from './handlers';

let mongo: MongoMemoryServer;
const a = new mongoose.Types.ObjectId().toString();
const b = new mongoose.Types.ObjectId().toString();
const app = express();
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri(), { autoIndex: false });
  const model = createModels(mongoose).Notebook;
  const handlers = createNotebookHandlers(model);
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
  await mongoose.models.Notebook.deleteMany({});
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

it('fails the daily-log list closed for invalid provenance or content hashes', async () => {
  const model = createModels(mongoose).Notebook;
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

  await model.create({
    id: 'daily-invalid-provenance',
    user: a,
    kind: 'daily_log',
    title: 'Daily log',
    content: 'Summary',
    source: { kind: 'activity', reference: 'not-json' },
    archived: false,
  });
  const invalidReference = await request(app)
    .get('/notes?kind=daily_log')
    .set('x-owner', a)
    .expect(500);
  expect(invalidReference.body.error).toBe('DAILY_LOG_PROVENANCE_INVALID');

  await model.deleteMany({ user: a, kind: 'daily_log' });
  await model.create({
    id: 'daily-invalid-content-hash',
    user: a,
    kind: 'daily_log',
    title: 'Daily log',
    content: 'Summary',
    source: { kind: 'activity', reference: JSON.stringify(invalidProvenance) },
    archived: false,
  });
  const invalidHash = await request(app).get('/notes?kind=daily_log').set('x-owner', a).expect(500);
  expect(invalidHash.body.error).toBe('DAILY_LOG_ID_CONFLICT');
});
