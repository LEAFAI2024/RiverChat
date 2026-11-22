import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createModels,
  createMethods,
  tenantStorage,
  SYSTEM_TENANT_ID,
} from '@librechat/data-schemas';
import type { ITodoDocument } from '@librechat/data-schemas';
import type { Model } from 'mongoose';
import type { TodoHandlerDependencies } from './handlers';
import { createTodoHandlers } from './handlers';

let server: MongoMemoryServer;
let Todo: Model<ITodoDocument>;
const user = new mongoose.Types.ObjectId().toString();
const other = new mongoose.Types.ObjectId().toString();
const input = {
  title: 'Collect report',
  purpose: 'Ask for the maintenance report',
  nextWakeAt: '2026-10-08T07:00:00Z',
  timezone: 'Asia/Singapore',
};
function app(ownerId?: string, tenantId?: string, deps?: TodoHandlerDependencies) {
  const api = express();
  api.use(express.json());
  api.use((req, _res, next) => {
    if (ownerId) Object.assign(req, { user: { id: ownerId } });
    if (ownerId) {
      return tenantStorage.run({ userId: ownerId, ...(tenantId ? { tenantId } : {}) }, next);
    }
    next();
  });
  const handlers = createTodoHandlers(createMethods(mongoose), deps);
  api.get('/todos', handlers.list);
  api.post('/todos', handlers.create);
  api.patch('/todos/:id', handlers.update);
  return api;
}
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  Todo = createModels(mongoose).Todo;
  await Todo.init();
}, 60000);
afterEach(async () => {
  await Todo.deleteMany({});
});
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

it('creates and rereads a personal reminder without a work reference', async () => {
  const created = await request(app(user)).post('/todos').send(input).expect(201);
  const page = await request(app(user)).get('/todos').expect(200);
  expect(page.body.items[0].id).toBe(created.body.id);
  expect(page.body.items[0].work).toBeUndefined();
  const stored = await Todo.findOne({ id: created.body.id, user }).orFail();
  expect(stored.action).toBe('notify_user');
  expect(stored.agentId).toBeUndefined();
  expect(stored.tenantId).toBeUndefined();
});
it('requires authentication for reads and writes', async () => {
  await request(app()).get('/todos').expect(401);
  await request(app()).post('/todos').send(input).expect(401);
  expect(await Todo.countDocuments({})).toBe(0);
});

it('returns an explicit read failure instead of an empty success when storage fails', async () => {
  const find = jest.spyOn(Todo, 'find').mockImplementationOnce(() => {
    throw new Error('Private storage diagnostic must not reach the response');
  });
  try {
    const response = await request(app(user)).get('/todos').expect(500);
    expect(response.body).toEqual({ error: 'TODO_READ_FAILED' });
  } finally {
    find.mockRestore();
  }
});
it('does not expose or modify another owner record', async () => {
  const created = await request(app(user)).post('/todos').send(input).expect(201);
  const page = await request(app(other)).get('/todos').expect(200);
  expect(page.body.items).toEqual([]);
  await request(app(other))
    .patch(`/todos/${created.body.id}`)
    .send({ revision: 0, status: 'cancelled' })
    .expect(404);
});
it('isolates records for the same user by tenant, including edits', async () => {
  const tenantA = 'tenant-a';
  const tenantB = 'tenant-b';
  const recordA = await request(app(user, tenantA)).post('/todos').send(input).expect(201);
  const recordB = await request(app(user, tenantB))
    .post('/todos')
    .send({ ...input, title: 'Tenant B reminder' })
    .expect(201);

  expect((await request(app(user, tenantA)).get('/todos').expect(200)).body.items).toEqual([
    expect.objectContaining({ id: recordA.body.id }),
  ]);
  expect((await request(app(user, tenantB)).get('/todos').expect(200)).body.items).toEqual([
    expect.objectContaining({ id: recordB.body.id }),
  ]);

  await request(app(user))
    .get('/todos')
    .expect(200)
    .expect(({ body }) => expect(body.items).toEqual([]));
  await request(app(user))
    .patch(`/todos/${recordA.body.id}`)
    .send({ revision: 0, status: 'cancelled' })
    .expect(404);
  await request(app(user, tenantA))
    .patch(`/todos/${recordB.body.id}`)
    .send({ revision: 0, status: 'cancelled' })
    .expect(404);
});
it('rejects system-tenant access for request-scoped operations', async () => {
  await request(app(user, SYSTEM_TENANT_ID)).get('/todos').expect(403);
  await request(app(user, SYSTEM_TENANT_ID)).post('/todos').send(input).expect(403);
  await request(app(user, SYSTEM_TENANT_ID))
    .patch('/todos/missing')
    .send({ revision: 0, status: 'cancelled' })
    .expect(403);
  expect(await Todo.countDocuments({})).toBe(0);
});
it('rejects invalid data and owner injection without saving', async () => {
  await request(app(user))
    .post('/todos')
    .send({ ...input, nextWakeAt: 'invalid' })
    .expect(400);
  await request(app(user))
    .post('/todos')
    .send({ ...input, user: other })
    .expect(400);
  await request(app(user))
    .post('/todos')
    .send({ ...input, tenantId: 'tenant-b' })
    .expect(400);
  expect(await Todo.countDocuments({})).toBe(0);
});
it('rejects owner and tenant mutation attempts without changing the stored record', async () => {
  const tenantId = 'tenant-a';
  const created = await request(app(user, tenantId)).post('/todos').send(input).expect(201);
  const update = { revision: 0, status: 'cancelled' };

  await request(app(user, tenantId))
    .patch(`/todos/${created.body.id}`)
    .send({ ...update, user: other })
    .expect(400);
  await request(app(user, tenantId))
    .patch(`/todos/${created.body.id}`)
    .send({ ...update, tenantId: 'tenant-b' })
    .expect(400);

  const stored = await tenantStorage.run({ userId: user, tenantId }, () =>
    Todo.findOne({ id: created.body.id }).orFail(),
  );
  expect(stored.user.toString()).toBe(user);
  expect(stored.tenantId).toBe(tenantId);
  expect(stored.status).toBe('pending');
  expect(stored.__v).toBe(0);
});
it('reschedules then rejects stale edits', async () => {
  const created = await request(app(user)).post('/todos').send(input).expect(201);
  await request(app(user))
    .patch(`/todos/${created.body.id}`)
    .send({ revision: 0, nextWakeAt: '2026-10-09T07:00:00Z' })
    .expect(200);
  await request(app(user))
    .patch(`/todos/${created.body.id}`)
    .send({ revision: 0, status: 'cancelled' })
    .expect(409);
  expect((await Todo.findOne({ id: created.body.id }))?.status).toBe('pending');
});
it('completes and cancels reminders', async () => {
  const created = await request(app(user)).post('/todos').send(input).expect(201);
  await request(app(user))
    .patch(`/todos/${created.body.id}`)
    .send({ revision: 0, status: 'completed' })
    .expect(200);
  expect((await Todo.findOne({ id: created.body.id }))?.completedAt).toBeInstanceOf(Date);
  await request(app(user))
    .patch(`/todos/${created.body.id}`)
    .send({ revision: 1, status: 'cancelled' })
    .expect(200);
});
it('paginates without losing records', async () => {
  for (let i = 0; i < 51; i++) await request(app(user)).post('/todos').send(input).expect(201);
  const first = await request(app(user)).get('/todos').expect(200);
  expect(first.body.items).toHaveLength(50);
  const next = await request(app(user)).get(`/todos?cursor=${first.body.nextCursor}`).expect(200);
  expect(next.body.items).toHaveLength(1);
  expect(first.body.items.some((item: { id: string }) => item.id === next.body.items[0].id)).toBe(
    false,
  );
});

it('rejects unsupported list query parameters without reading todos', async () => {
  const find = jest.spyOn(Todo, 'find');
  try {
    const response = await request(app(user))
      .get('/todos?cursor=507f1f77bcf86cd799439011&debug=true')
      .expect(400);

    expect(response.body).toEqual({ error: 'INVALID_TODO_QUERY' });
    expect(find).not.toHaveBeenCalled();
  } finally {
    find.mockRestore();
  }
});

it('stores a server-bound executable Master wake without exposing authority material', async () => {
  const bindExecution = jest.fn(async () => ({
    channel: 'chat' as const,
    masterAgentId: 'saved-master',
    principalCreatedAt: '2026-10-01T00:00:00.000Z',
    leafSessionHash: 'a'.repeat(64),
  }));
  const response = await request(app(user, undefined, { bindExecution }))
    .post('/todos')
    .send({ ...input, wake: { target: 'master' } })
    .expect(201);
  expect(bindExecution).toHaveBeenCalledWith(expect.anything());
  expect(response.body.wake).toEqual({ target: 'master' });
  expect(response.body).not.toHaveProperty('execution');
  const row = await Todo.findOne({ id: response.body.id }).orFail();
  expect(row.action).toBe('prepare_content');
  expect(row.execution?.leafSessionHash).toBe('a'.repeat(64));
});

it('rejects arbitrary conversation wake targets from the public To-Do endpoint', async () => {
  const bindExecution = jest.fn();
  const response = await request(app(user, undefined, { bindExecution }))
    .post('/todos')
    .send({
      ...input,
      wake: {
        target: 'window',
        conversationId: '9ca07e2b-c043-4217-b399-8aa91e717210',
        descriptionRevision: 1,
      },
    })
    .expect(403);

  expect(response.body).toEqual({ error: 'TODO_SPECIAL_AGENT_REQUIRED' });
  expect(bindExecution).not.toHaveBeenCalled();
  expect(await Todo.countDocuments({})).toBe(0);
});

it('does not store an executable wake without server binding or accept client-supplied authority', async () => {
  await request(app(user))
    .post('/todos')
    .send({ ...input, wake: { target: 'master' } })
    .expect(503);
  await request(app(user))
    .post('/todos')
    .send({ ...input, execution: { channel: 'chat', leafSessionHash: 'a'.repeat(64) } })
    .expect(400);
  expect(await Todo.countDocuments()).toBe(0);
});
