import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, tenantStorage, SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { DailyLogModels } from './daily';
import { createNotebookHandlers } from './handlers';

let mongo: MongoMemoryServer;
let models: DailyLogModels;
let app: express.Express;
const owner = new mongoose.Types.ObjectId().toString();
const other = new mongoose.Types.ObjectId().toString();
const body = { day: '2020-01-15', timezone: 'UTC' };
const endpoint = '/api/notebook/daily';
const recordedAt = new Date('2020-01-15T03:00:00Z');

const fixtureAuthentication: RequestHandler = (req, res, next) => {
  const id = req.headers['x-fixture-owner'];
  if (typeof id !== 'string') {
    res.status(401).json({ error: 'AUTH_REQUIRED' });
    return;
  }
  Object.assign(req, { user: { id } });
  const tenant = req.headers['x-fixture-tenant'];
  const contextOwner = req.headers['x-fixture-context-owner'];
  void tenantStorage.run(
    {
      tenantId: typeof tenant === 'string' ? tenant : undefined,
      userId: typeof contextOwner === 'string' ? contextOwner : id,
    },
    async () => next(),
  );
};

function application(generationDeployed = true) {
  const result = express();
  result.use(express.json());
  const handlers = createNotebookHandlers(models.Notebook, models);
  const filename = resolve(__dirname, '../../../../api/server/routes/notebook.js');
  const routeModule = { exports: undefined as express.Router | undefined };
  runInNewContext(
    readFileSync(filename, 'utf8'),
    {
      module: routeModule,
      require: (name: string) => {
        if (name === 'express') return express;
        if (name === '~/server/middleware') return { requireJwtAuth: fixtureAuthentication };
        if (name === '~/models') return { getRoleByName: jest.fn() };
        if (name === '@librechat/api')
          return {
            createNotebookHandlers: () =>
              generationDeployed
                ? handlers
                : {
                    list: handlers.list,
                    create: handlers.create,
                    update: handlers.update,
                  },
            createLeafFeatureMiddleware: () => (_req: unknown, _res: unknown, next: () => void) =>
              next(),
          };
        throw new Error(`UNEXPECTED_ROUTE_DEPENDENCY:${name}`);
      },
    },
    { filename },
  );
  if (!routeModule.exports) throw new Error('NOTEBOOK_ROUTER_NOT_EXPORTED');
  result.use('/api/notebook', routeModule.exports);
  return result;
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    instance: { args: ['--setParameter', 'enableTestCommands=1'] },
  });
  await mongoose.connect(mongo.getUri(), { autoIndex: false });
  models = createModels(mongoose);
  await models.Notebook.createIndexes();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([
    models.Notebook.deleteMany({}),
    models.Message.deleteMany({}),
    models.Conversation.deleteMany({}),
  ]);
  app = application();
});
afterEach(async () => {
  await mongoose.connection.db!.admin().command({ configureFailPoint: 'failCommand', mode: 'off' });
});

async function note(
  id = 'fixture-note',
  user = owner,
  tenantId?: string,
  at = recordedAt,
  content = 'Please collect the report; this does not record completion.',
) {
  return new models.Notebook({
    id,
    user,
    tenantId,
    kind: 'note',
    archived: false,
    title: 'Recorded request',
    content,
    source: { kind: 'manual', reference: 'notebook:manual-entry' },
    createdAt: at,
    updatedAt: at,
  }).save({ timestamps: false });
}

it('serves the actual route with created, existing and empty response contracts', async () => {
  await note();
  const first = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send(body)
    .expect(201);
  expect(first.body).toMatchObject({
    status: 'created',
    item: { kind: 'daily_log', source: { kind: 'activity' } },
    provenance: { version: 1, producer: 'notebook:daily', day: body.day, timezone: body.timezone },
  });
  expect(first.body.item.content).toContain('not verified business progress');
  const replay = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send(body)
    .expect(200);
  expect(replay.body).toEqual({ ...first.body, status: 'existing' });
  const empty = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', other)
    .send(body)
    .expect(200);
  expect(empty.body).toEqual({
    status: 'empty',
    day: body.day,
    timezone: body.timezone,
    capturedAt: expect.any(String),
  });
  expect(empty.body).not.toHaveProperty('item');
  expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(1);
  const listed = await request(app)
    .get('/api/notebook?kind=daily_log')
    .set('x-fixture-owner', owner)
    .expect(200);
  expect(listed.body.items[0].id).toBe(first.body.item.id);
});

it('does not return journal source text after the source note is deleted', async () => {
  await note();
  const created = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send(body)
    .expect(201);
  expect(created.body.item.content).toContain('Please collect the report');
  await models.Notebook.deleteOne({ user: owner, id: 'fixture-note' });

  const listed = await request(app)
    .get('/api/notebook?kind=daily_log')
    .set('x-fixture-owner', owner)
    .expect(200);
  expect(listed.body.items).toEqual([]);
  expect(JSON.stringify(listed.body)).not.toContain('Please collect the report');
  const replay = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send(body)
    .expect(409);
  expect(replay.body).toEqual({ error: 'DAILY_LOG_SOURCE_REVOKED' });
});

it('omits one revoked Daily Log while returning other current logs from the same page', async () => {
  await note(
    'revoked-note',
    owner,
    undefined,
    recordedAt,
    'The lobby report has a revoked source.',
  );
  await note(
    'current-note',
    owner,
    undefined,
    new Date('2020-01-16T03:00:00Z'),
    'The elevator report remains current.',
  );
  const stale = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send(body)
    .expect(201);
  const current = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send({ day: '2020-01-16', timezone: 'UTC' })
    .expect(201);
  await models.Notebook.deleteOne({ user: owner, id: 'revoked-note' });

  const listed = await request(app)
    .get('/api/notebook?kind=daily_log')
    .set('x-fixture-owner', owner)
    .expect(200);
  expect(listed.body.items.map((item: { id: string }) => item.id)).toEqual([current.body.item.id]);
  expect(JSON.stringify(listed.body)).toContain('elevator report remains current');
  expect(JSON.stringify(listed.body)).not.toContain('lobby report has a revoked source');
  expect(JSON.stringify(listed.body)).not.toContain(stale.body.item.id);
});

it('uses authenticated owner only, ignoring forged owner query/header values', async () => {
  await note('owned');
  await note('foreign', other);
  const result = await request(app)
    .post(`${endpoint}?ownerId=${other}&user=${other}`)
    .set('x-fixture-owner', owner)
    .set('x-owner', other)
    .send(body)
    .expect(201);
  expect(result.body.provenance.sources).toEqual([expect.objectContaining({ id: 'owned' })]);
  expect(await models.Notebook.countDocuments({ user: other, kind: 'daily_log' })).toBe(0);
});

it.each([
  {},
  { day: body.day },
  { timezone: 'UTC' },
  { ...body, day: null },
  { ...body, timezone: null },
  { ...body, ownerId: other },
  { ...body, user: other },
  { ...body, tenantId: 'forged' },
  { ...body, source: { kind: 'activity', reference: 'forged' } },
  { ...body, content: 'Forged progress' },
  { ...body, now: recordedAt.toISOString() },
  { ...body, overwrite: true },
])('rejects missing fields or generation/owner/provenance injection: %j', async (values) => {
  await note();
  const result = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send(values)
    .expect(400);
  expect(result.body).toEqual({ error: 'INVALID_DAILY_LOG_INPUT' });
  expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(0);
});

it.each([
  [{ ...body, day: '2020-02-30' }, 'INVALID_DAILY_LOG_DAY'],
  [{ ...body, timezone: 'Mars/Base' }, 'INVALID_DAILY_LOG_TIMEZONE'],
  [{ ...body, timezone: ' ' }, 'INVALID_DAILY_LOG_TIMEZONE'],
  [{ ...body, day: '9999-12-31' }, 'DAILY_LOG_FUTURE_DAY'],
])('returns honest calendar/timezone failures for %j', async (values, error) => {
  const response = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send(values)
    .expect(400);
  expect(response.body).toEqual({ error });
  expect(await models.Notebook.countDocuments()).toBe(0);
});

it('rejects missing or invalid authenticated owners without a snapshot write', async () => {
  await request(app).post(endpoint).send(body).expect(401);
  const invalid = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', 'not-an-owner')
    .send(body)
    .expect(401);
  expect(invalid.body).toEqual({ error: 'AUTH_REQUIRED' });
  expect(await models.Notebook.countDocuments()).toBe(0);
});

it('enforces owner-context and tenant boundaries through the endpoint', async () => {
  await note('tenant-a-source', owner, 'tenant-a');
  await note('tenant-b-source', owner, 'tenant-b');
  const response = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .set('x-fixture-tenant', 'tenant-a')
    .send(body)
    .expect(201);
  expect(response.body.provenance.sources).toEqual([
    expect.objectContaining({ id: 'tenant-a-source' }),
  ]);
  const mismatch = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .set('x-fixture-context-owner', other)
    .send(body)
    .expect(403);
  expect(mismatch.body).toEqual({ error: 'DAILY_LOG_OWNER_MISMATCH' });
  const system = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .set('x-fixture-tenant', SYSTEM_TENANT_ID)
    .send(body)
    .expect(403);
  expect(system.body).toEqual({ error: 'DAILY_LOG_TENANT_REQUIRED' });
});

it('includes only real messages from an available owner conversation', async () => {
  await models.Conversation.create({
    conversationId: 'owned-conversation',
    user: owner,
    endpoint: 'agents',
  });
  await new models.Message({
    messageId: 'recorded-message',
    conversationId: 'owned-conversation',
    user: owner,
    text: 'Plan an inspection. No inspection has happened in this record.',
    isCreatedByUser: true,
    createdAt: recordedAt,
    updatedAt: recordedAt,
  }).save({ timestamps: false });
  const response = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send(body)
    .expect(201);
  expect(response.body.provenance.sources).toEqual([
    expect.objectContaining({
      kind: 'message',
      conversationId: 'owned-conversation',
      messageId: 'recorded-message',
    }),
  ]);
});

it.each([
  ['find', { times: 1 }, 'DAILY_LOG_READ_FAILED'],
  ['find', { skip: 1 }, 'DAILY_LOG_SOURCE_READ_FAILED'],
  ['insert', { times: 1 }, 'DAILY_LOG_WRITE_FAILED'],
])(
  'returns a stable error rather than database details for %s failures',
  async (command, mode, error) => {
    await note();
    await mongoose.connection.db!.admin().command({
      configureFailPoint: 'failCommand',
      mode,
      data: { failCommands: [command], errorCode: 2 },
    });
    const response = await request(app)
      .post(endpoint)
      .set('x-fixture-owner', owner)
      .send(body)
      .expect(500);
    expect(response.body).toEqual({ error });
    await mongoose.connection
      .db!.admin()
      .command({ configureFailPoint: 'failCommand', mode: 'off' });
    expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(0);
  },
);

it('returns 422 without a partial entry when content exceeds the journal bound', async () => {
  const source = await note();
  source.content = 'x'.repeat(49_999);
  await source.save({ timestamps: false });
  const response = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send(body)
    .expect(422);
  expect(response.body).toEqual({ error: 'DAILY_LOG_CONTENT_LIMIT_EXCEEDED' });
  expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(0);
});

it('returns 409 without overwriting damaged stored provenance', async () => {
  await note();
  const first = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send(body)
    .expect(201);
  await models.Notebook.updateOne(
    { id: first.body.item.id },
    { $set: { 'source.reference': '{invalid JSON' } },
  );
  const response = await request(app)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send(body)
    .expect(409);
  expect(response.body).toEqual({ error: 'DAILY_LOG_PROVENANCE_INVALID' });
  expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(1);
});

it('returns 503 instead of invoking a missing handler in an older pinned bundle', async () => {
  const older = application(false);
  const response = await request(older)
    .post(endpoint)
    .set('x-fixture-owner', owner)
    .send(body)
    .expect(503);
  expect(response.body).toEqual({ error: 'DAILY_LOG_NOT_DEPLOYED' });
  await request(older).get('/api/notebook?kind=note').set('x-fixture-owner', owner).expect(200);
  expect(await models.Notebook.countDocuments()).toBe(0);
});

it('returns 503 without creating an index or entry when the unique index is absent', async () => {
  await note();
  await models.Notebook.collection.dropIndex('user_1_id_1');
  try {
    const response = await request(app)
      .post(endpoint)
      .set('x-fixture-owner', owner)
      .send(body)
      .expect(503);
    expect(response.body).toEqual({ error: 'DAILY_LOG_INDEX_REQUIRED' });
    expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(0);
    expect(
      (await models.Notebook.collection.indexes()).some((index) => index.name === 'user_1_id_1'),
    ).toBe(false);
  } finally {
    await models.Notebook.createIndexes();
  }
});
