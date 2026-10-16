import { createHash } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, tenantStorage, SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import { NOTEBOOK_DAILY_SELECTION } from 'librechat-data-provider';
import type { RequestHandler } from 'express';
import type { INotebook } from '@librechat/data-schemas';
import type { Model } from 'mongoose';
import { createNotebookHandlers } from './handlers';

let mongo: MongoMemoryServer;
let model: Model<INotebook>;
let app: express.Express;
const owner = new mongoose.Types.ObjectId().toString();
const other = new mongoose.Types.ObjectId().toString();
const endpoint = '/api/notebook';
const content = { title: 'Meeting preparation', content: 'Collect the maintenance report.' };
const authentication: RequestHandler = (req, _res, next) => {
  const id = req.headers['x-owner'];
  const tenantId = req.headers['x-tenant'];
  const contextUser = req.headers['x-context-owner'];
  const authenticatedUser = typeof id === 'string' ? id : undefined;
  Object.assign(req, { user: { id } });
  tenantStorage.run(
    {
      userId: typeof contextUser === 'string' ? contextUser : authenticatedUser,
      tenantId: typeof tenantId === 'string' ? tenantId : undefined,
    },
    next,
  );
};

function application(organizationDeployed = true) {
  const result = express();
  result.use(express.json());
  const handlers = createNotebookHandlers(model);
  const filename = resolve(__dirname, '../../../../api/server/routes/notebook.js');
  const routeModule = { exports: undefined as express.Router | undefined };
  runInNewContext(
    readFileSync(filename, 'utf8'),
    {
      module: routeModule,
      require: (name: string) => {
        if (name === 'express') return express;
        if (name === '~/server/middleware') return { requireJwtAuth: authentication };
        if (name === '~/models') return { getRoleByName: jest.fn() };
        if (name === '@librechat/api')
          return {
            createNotebookHandlers: () =>
              organizationDeployed
                ? handlers
                : {
                    list: handlers.list,
                    create: handlers.create,
                    update: handlers.update,
                    generate: handlers.generate,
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
  result.use(endpoint, routeModule.exports);
  return result;
}

const listing = (categoryPath?: string[], state?: 'active' | 'archived', cursor?: string) =>
  request(app)
    .get(endpoint)
    .set('x-owner', owner)
    .query({
      kind: 'note',
      ...(categoryPath !== undefined ? { categoryPath: JSON.stringify(categoryPath) } : {}),
      ...(state ? { state } : {}),
      ...(cursor ? { cursor } : {}),
    });
const create = (categoryPath?: string[]) =>
  request(app)
    .post(endpoint)
    .set('x-owner', owner)
    .send({ ...content, ...(categoryPath !== undefined ? { categoryPath } : {}) });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    instance: { args: ['--setParameter', 'enableTestCommands=1'] },
  });
  await mongoose.connect(mongo.getUri(), { autoIndex: false });
  model = createModels(mongoose).Notebook;
  app = application();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await model.deleteMany({});
});

it('persists categories and their prior revision without changing provenance', async () => {
  const saved = await create([' LEAF AI ', ' Notebook ']).expect(201);
  expect(saved.body.categoryPath).toEqual(['LEAF AI', 'Notebook']);
  const edit = await request(app)
    .patch(`${endpoint}/${saved.body.id}`)
    .set('x-owner', owner)
    .send({ revision: 0, categoryPath: ['Business', 'Reports'] })
    .expect(200);
  expect(edit.body.categoryPath).toEqual(['Business', 'Reports']);
  expect(edit.body.revision).toBe(1);
  const stored = await model.findOne({ id: saved.body.id }).orFail();
  expect(stored.history[0].categoryPath).toEqual(['LEAF AI', 'Notebook']);
  expect(stored.source.reference).toBe('notebook:manual-entry');
  await request(app)
    .patch(`${endpoint}/${saved.body.id}`)
    .set('x-owner', owner)
    .send({ revision: 0, categoryPath: ['Stale'] })
    .expect(409);
  expect((await model.findOne({ id: saved.body.id }).orFail()).categoryPath).toEqual([
    'Business',
    'Reports',
  ]);
});

it('filters prefix categories before pagination, combines literal search, and includes deeper paths', async () => {
  await model.insertMany(
    Array.from({ length: 111 }, (_, index) => ({
      id: `page-${index}`,
      user: owner,
      kind: 'note',
      ...content,
      archived: false,
      source: { kind: 'manual', reference: `fixture:${index}` },
      categoryPath: index < 61 ? ['LEAF AI', 'Notebook', 'Planning'] : ['Other'],
    })),
  );
  const first = await listing(['LEAF AI']).expect(200);
  expect(first.body.items).toHaveLength(50);
  expect(first.body.items.every((item: INotebook) => item.categoryPath?.[0] === 'LEAF AI')).toBe(
    true,
  );
  const second = await listing(['LEAF AI'], 'active', first.body.nextCursor).expect(200);
  expect(second.body.items).toHaveLength(11);
  expect(second.body.nextCursor).toBeUndefined();
  expect(
    new Set([...first.body.items, ...second.body.items].map((item: INotebook) => item.id)).size,
  ).toBe(61);
  expect((await listing(['LEAF'])).body.items).toHaveLength(0);
  expect((await listing(['LEAF AI', 'Notebook', 'Different'])).body.items).toHaveLength(0);
  expect((await listing(['LEAF AI']).query({ q: 'maintenance' })).body.items).toHaveLength(50);
  expect((await listing(['LEAF AI']).query({ q: '.*' })).body.items).toHaveLength(0);
});

it('exact-matches legacy categories with surrounding whitespace', async () => {
  const legacy = await model.create({
    id: 'legacy-whitespace-category',
    user: owner,
    kind: 'note',
    ...content,
    archived: false,
    source: { kind: 'manual', reference: 'fixture:legacy-whitespace' },
    categoryPath: [' Work ', ' Notes '],
  });

  const categories = await request(app)
    .get(`${endpoint}/categories`)
    .set('x-owner', owner)
    .expect(200);
  expect(categories.body.paths).toContainEqual([' Work ', ' Notes ']);

  const selected = await listing([' Work ', ' Notes ']).expect(200);
  expect(selected.body.items.map((item: INotebook) => item.id)).toContain(legacy.id);
  expect((await listing(['Work', 'Notes']).expect(200)).body.items).toHaveLength(0);
});

it('includes legacy missing and explicit empty paths as unfiled without inventing a stored category', async () => {
  const legacy = await create().expect(201);
  expect(legacy.body).not.toHaveProperty('categoryPath');
  const empty = await create([]).expect(201);
  await create(['Filed']).expect(201);
  const unfiled = await listing([]).expect(200);
  expect(unfiled.body.items.map((item: INotebook) => item.id).sort()).toEqual(
    [legacy.body.id, empty.body.id].sort(),
  );
  expect((await listing()).body.items).toHaveLength(3);
  await request(app)
    .patch(`${endpoint}/${legacy.body.id}`)
    .set('x-owner', owner)
    .send({ revision: 0, categoryPath: ['New'] })
    .expect(200);
  expect(
    (await model.findOne({ id: legacy.body.id }).orFail()).history[0].categoryPath,
  ).toBeUndefined();
});

it('lists distinct complete category paths from all pages and both archive states, not daily logs', async () => {
  await model.insertMany(
    Array.from({ length: 61 }, (_, index) => ({
      id: `category-${index}`,
      user: owner,
      kind: 'note',
      ...content,
      archived: index === 0,
      source: { kind: 'manual', reference: `fixture:${index}` },
      categoryPath: ['Root', `Child-${index}`],
    })),
  );
  await create(['Root', 'Child-1']);
  await model.create({
    id: 'daily-category',
    user: owner,
    kind: 'daily_log',
    ...content,
    archived: false,
    categoryPath: ['Excluded'],
    source: { kind: 'activity', reference: 'fixture:daily' },
  });
  const result = await request(app).get(`${endpoint}/categories`).set('x-owner', owner).expect(200);
  expect(result.body.paths).toHaveLength(61);
  expect(result.body.paths).toContainEqual(['Root', 'Child-0']);
  expect(result.body.paths).toContainEqual(['Root', 'Child-60']);
  expect(result.body.paths).not.toContainEqual(['Excluded']);
});

it('archives and restores notes without losing category or history', async () => {
  const saved = await create(['Reports']);
  await request(app)
    .patch(`${endpoint}/${saved.body.id}`)
    .set('x-owner', owner)
    .send({ revision: 0, archived: true })
    .expect(200);
  expect((await listing()).body.items).toHaveLength(0);
  expect((await listing(['Reports'], 'archived')).body.items[0].id).toBe(saved.body.id);
  await request(app)
    .patch(`${endpoint}/${saved.body.id}`)
    .set('x-owner', owner)
    .send({ revision: 1, archived: false })
    .expect(200);
  expect((await listing(['Reports'])).body.items[0].categoryPath).toEqual(['Reports']);
  expect((await model.findOne({ id: saved.body.id }).orFail()).history).toHaveLength(2);
});

it('deletes the entire document/history atomically, refuses stale revision and retains source conversation', async () => {
  const models = createModels(mongoose);
  await models.Conversation.create({
    conversationId: 'delete-source',
    user: owner,
    endpoint: 'agents',
  });
  const saved = await model.create({
    id: 'delete-note',
    user: owner,
    kind: 'note',
    ...content,
    archived: false,
    source: { kind: 'chat', reference: 'conversation:delete-source' },
  });
  await request(app)
    .patch(`${endpoint}/${saved.id}`)
    .set('x-owner', owner)
    .send({ revision: 0, title: 'Updated' })
    .expect(200);
  await request(app)
    .delete(`${endpoint}/${saved.id}`)
    .set('x-owner', owner)
    .send({ revision: 0 })
    .expect(409);
  expect(await model.countDocuments({ id: saved.id })).toBe(1);
  const result = await request(app)
    .delete(`${endpoint}/${saved.id}`)
    .set('x-owner', owner)
    .send({ revision: 1 })
    .expect(200);
  expect(result.body).toEqual({ id: saved.id });
  expect(await model.countDocuments({ id: saved.id })).toBe(0);
  expect(await models.Conversation.countDocuments({ conversationId: 'delete-source' })).toBe(1);
  await request(app)
    .delete(`${endpoint}/${saved.id}`)
    .set('x-owner', owner)
    .send({ revision: 1 })
    .expect(404);
  await models.Conversation.deleteMany({ conversationId: 'delete-source' });
});

it('daily logs allow archive/restore/delete, never title, content, category or source changes', async () => {
  const provenance = {
    version: 1,
    producer: 'notebook:daily',
    day: '2026-10-17',
    timezone: 'UTC',
    capturedAt: '2026-10-17T12:00:00.000Z',
    contentSha256: createHash('sha256').update(content.content).digest('hex'),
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
  const row = await model.create({
    id: 'daily-immutable',
    user: owner,
    kind: 'daily_log',
    ...content,
    archived: false,
    source: { kind: 'activity', reference: JSON.stringify(provenance) },
  });
  for (const change of [
    {},
    { title: 'Changed' },
    { content: 'Changed' },
    { categoryPath: [] },
    { source: { kind: 'manual', reference: 'forged' } },
  ]) {
    await request(app)
      .patch(`${endpoint}/${row.id}`)
      .set('x-owner', owner)
      .send({ revision: 0, ...change })
      .expect(400);
  }
  await request(app)
    .patch(`${endpoint}/${row.id}`)
    .set('x-owner', owner)
    .send({ revision: 0, archived: true })
    .expect(200);
  const archived = await request(app)
    .get(endpoint)
    .set('x-owner', owner)
    .query({ kind: 'daily_log', state: 'archived' })
    .expect(200);
  expect(archived.body.items[0]).not.toHaveProperty('categoryPath');
  expect(archived.body.items[0].source.reference).toBe(JSON.stringify(provenance));
  await request(app)
    .patch(`${endpoint}/${row.id}`)
    .set('x-owner', owner)
    .send({ revision: 1, archived: false })
    .expect(200);
  await request(app)
    .delete(`${endpoint}/${row.id}`)
    .set('x-owner', owner)
    .send({ revision: 2 })
    .expect(200);
  expect(await model.countDocuments({ id: row.id })).toBe(0);
});

it('isolates owners and explicit tenants including a request with no tenant context', async () => {
  for (const [id, user, tenantId] of [
    ['legacy', owner, undefined],
    ['tenant-a', owner, 'a'],
    ['tenant-b', owner, 'b'],
    ['other-user', other, 'a'],
  ])
    await model.create({
      id,
      user,
      tenantId,
      kind: 'note',
      ...content,
      archived: false,
      categoryPath: [id],
      source: { kind: 'manual', reference: `fixture:${id}` },
    });
  for (const [tenant, id] of [
    ['a', 'tenant-a'],
    ['b', 'tenant-b'],
    ['', 'legacy'],
  ]) {
    const headers = { 'x-owner': owner, ...(tenant ? { 'x-tenant': tenant } : {}) };
    const result = await request(app)
      .get(endpoint)
      .set(headers)
      .query({ kind: 'note' })
      .expect(200);
    expect(result.body.items.map((item: INotebook) => item.id)).toEqual([id]);
    expect(
      (await request(app).get(`${endpoint}/categories`).set(headers).expect(200)).body.paths,
    ).toEqual([[id]]);
  }
  for (const id of ['tenant-b', 'legacy', 'other-user']) {
    await request(app)
      .patch(`${endpoint}/${id}`)
      .set({ 'x-owner': owner, 'x-tenant': 'a' })
      .send({ revision: 0, archived: true })
      .expect(404);
    await request(app)
      .delete(`${endpoint}/${id}`)
      .set({ 'x-owner': owner, 'x-tenant': 'a' })
      .send({ revision: 0 })
      .expect(404);
  }
  await request(app)
    .delete(`${endpoint}/tenant-a`)
    .set('x-owner', other)
    .send({ revision: 0 })
    .expect(404);
  expect(await model.countDocuments()).toBe(4);
  const saved = await request(app)
    .post(endpoint)
    .set({ 'x-owner': owner, 'x-tenant': 'a' })
    .send({ ...content, categoryPath: ['New'] })
    .expect(201);
  expect((await model.findOne({ id: saved.body.id }).orFail()).tenantId).toBe('a');
});

it.each([undefined, 'not-an-id'])('requires a valid authenticated owner (%s)', async (id) => {
  const headers = id ? { 'x-owner': id } : {};
  const response = await request(app)
    .get(endpoint)
    .set(headers)
    .query({ kind: 'note' })
    .expect(401);
  expect(response.body).toEqual({ error: 'AUTH_REQUIRED' });
  await request(app).get(`${endpoint}/categories`).set(headers).expect(401);
  await request(app).delete(`${endpoint}/missing`).set(headers).send({ revision: 0 }).expect(401);
});

it('rejects context owner mismatch and system tenant on every organization route without writes', async () => {
  for (const context of [{ 'x-context-owner': other }, { 'x-tenant': SYSTEM_TENANT_ID }]) {
    const headers = { 'x-owner': owner, ...context };
    await request(app).get(endpoint).set(headers).query({ kind: 'note' }).expect(403);
    await request(app).get(`${endpoint}/categories`).set(headers).expect(403);
    await request(app).post(endpoint).set(headers).send(content).expect(403);
    await request(app)
      .patch(`${endpoint}/missing`)
      .set(headers)
      .send({ revision: 0, archived: true })
      .expect(403);
    await request(app).delete(`${endpoint}/missing`).set(headers).send({ revision: 0 }).expect(403);
  }
  expect(await model.countDocuments()).toBe(0);
});

it.each([
  'bad-json',
  'null',
  '{}',
  '"Root"',
  '[""]',
  '["Root/Child"]',
  '[1]',
  JSON.stringify(Array(9).fill('Root')),
])('rejects invalid path query %s', async (path) => {
  const response = await request(app)
    .get(endpoint)
    .set('x-owner', owner)
    .query({ kind: 'note', categoryPath: path })
    .expect(400);
  expect(response.body).toEqual({ error: 'INVALID_NOTE_QUERY' });
});
it.each([
  { state: 'all' },
  { state: ['active', 'archived'] },
  { categoryPath: ['[]', '[]'] },
  { user: other },
  { tenantId: 'forged' },
  { cursor: 'bad' },
  { kind: 'other' },
])('rejects invalid or forged list filters %j', async (query) => {
  const response = await request(app)
    .get(endpoint)
    .set('x-owner', owner)
    .query({ kind: 'note', ...query })
    .expect(400);
  expect(response.body).toEqual({ error: 'INVALID_NOTE_QUERY' });
});

it.each([null, [''], ['Root/Child'], Array(9).fill('Root'), ['x'.repeat(81)]])(
  'rejects invalid category writes %j at HTTP and model boundaries',
  async (categoryPath) => {
    await request(app)
      .post(endpoint)
      .set('x-owner', owner)
      .send({ ...content, categoryPath })
      .expect(400);
    await expect(
      model.create({
        id: 'invalid-category',
        user: owner,
        ...content,
        kind: 'note',
        archived: false,
        categoryPath,
        source: { kind: 'manual', reference: 'fixture:invalid' },
      }),
    ).rejects.toThrow();
    expect(await model.countDocuments()).toBe(0);
  },
);

it.each([
  {},
  { revision: null },
  { revision: -1 },
  { revision: 0.5 },
  { revision: '0' },
  { revision: 0, user: other },
])('rejects invalid delete payload without deleting %j', async (payload) => {
  const saved = await create();
  await request(app)
    .delete(`${endpoint}/${saved.body.id}`)
    .set('x-owner', owner)
    .send(payload)
    .expect(400);
  expect(await model.countDocuments({ id: saved.body.id })).toBe(1);
});

it('returns 503 rather than calling absent organization handlers on a mixed deployment', async () => {
  const old = application(false);
  const response = await request(old)
    .get(`${endpoint}/categories`)
    .set('x-owner', owner)
    .expect(503);
  expect(response.body).toEqual({ error: 'NOTEBOOK_ORGANIZATION_NOT_DEPLOYED' });
  await request(old)
    .delete(`${endpoint}/missing`)
    .set('x-owner', owner)
    .send({ revision: 0 })
    .expect(503);
});

it('rejects additional category query arguments rather than widening ownership', async () => {
  const response = await request(app)
    .get(`${endpoint}/categories`)
    .set('x-owner', owner)
    .query({ user: other })
    .expect(400);
  expect(response.body).toEqual({ error: 'INVALID_NOTE_QUERY' });
});

it('allows only one winner when two deletes use the same revision', async () => {
  const saved = await create(['Concurrent']);
  const responses = await Promise.all(
    [0, 1].map(() =>
      request(app)
        .delete(`${endpoint}/${saved.body.id}`)
        .set('x-owner', owner)
        .send({ revision: 0 }),
    ),
  );
  expect(responses.map((response) => response.status).sort()).toEqual([200, 404]);
  expect(await model.countDocuments({ id: saved.body.id })).toBe(0);
});

it.each([
  ['aggregate', 'categories', 'NOTE_READ_FAILED'],
  ['findAndModify', 'delete', 'NOTE_DELETE_FAILED'],
] as const)(
  'reports Mongo %s failure instead of successful organization mutation',
  async (command, action, code) => {
    if (!mongoose.connection.db) throw new Error('TEST_DATABASE_REQUIRED');
    const saved = await create();
    await mongoose.connection.db.admin().command({
      configureFailPoint: 'failCommand',
      mode: { times: 1 },
      data: { failCommands: [command], errorCode: 2 },
    });
    try {
      const response =
        action === 'categories'
          ? await request(app).get(`${endpoint}/categories`).set('x-owner', owner).expect(500)
          : await request(app)
              .delete(`${endpoint}/${saved.body.id}`)
              .set('x-owner', owner)
              .send({ revision: 0 })
              .expect(500);
      expect(response.body).toEqual({ error: code });
    } finally {
      await mongoose.connection.db
        .admin()
        .command({ configureFailPoint: 'failCommand', mode: 'off' });
    }
    expect(await model.countDocuments({ id: saved.body.id })).toBe(1);
  },
);
