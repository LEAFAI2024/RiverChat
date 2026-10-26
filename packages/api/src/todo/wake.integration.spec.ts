import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMethods, createModels, tenantStorage } from '@librechat/data-schemas';
import type { ITodoDocument } from '@librechat/data-schemas';
import type { Model } from 'mongoose';
import type { TodoWakeScope, TodoWakeSnapshot } from './wake';
import { createTodoHandlers } from './handlers';
import { prepareTodoWake } from './wake';

let server: MongoMemoryServer;
let Todo: Model<ITodoDocument>;
let methods: ReturnType<typeof createMethods>;
const scope: TodoWakeScope = {
  id: 'isolated-contract-todo',
  userId: new mongoose.Types.ObjectId().toString(),
  tenantId: 'isolated-contract-tenant',
};
const dueAt = new Date('2026-10-08T07:00:00Z');
const scoped = <T>(fn: () => Promise<T>): Promise<T> => tenantStorage.run(scope, fn);

function snapshot(row: ITodoDocument): TodoWakeSnapshot {
  const { user, __v, ...todo } = row.toObject();
  return { ...todo, user: user.toString(), revision: __v };
}

function app() {
  const api = express();
  api.use(express.json());
  api.use((req, _res, next) => {
    Object.assign(req, { user: { id: scope.userId, tenantId: scope.tenantId } });
    tenantStorage.run(scope, next);
  });
  api.patch('/todos/:id', createTodoHandlers(methods).update);
  return api;
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  Todo = createModels(mongoose).Todo;
  methods = createMethods(mongoose);
  await scoped(async () => {
    await Todo.init();
    await methods.ensureAgentTriggerDeliveryIndexes();
  });
}, 60000);

beforeEach(async () => {
  await scoped(async () => {
    await Todo.create({
      id: scope.id,
      user: scope.userId,
      tenantId: scope.tenantId,
      title: 'Isolated wake contract',
      purpose: 'Prepare the explicitly referenced meeting material',
      source: { kind: 'meeting', reference: 'meeting-contract', instruction: 'Read the agenda' },
      agentId: 'agent-contract',
      action: 'prepare_content',
      wakeMode: 'time',
      status: 'pending',
      nextWakeAt: dueAt,
      timezone: 'Asia/Singapore',
      contextRefs: ['notebook:contract-note'],
    });
  });
});

afterEach(async () => {
  await scoped(async () => {
    await Todo.deleteMany({});
    await mongoose.models.AgentTriggerDelivery.deleteMany({});
    await mongoose.models.AgentTriggerLaneSequence.deleteMany({});
  });
});

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

async function current(): Promise<TodoWakeSnapshot> {
  return scoped(async () =>
    snapshot(await Todo.findOne({ id: scope.id, user: scope.userId }).orFail()),
  );
}

it('persists exactly one occurrence across ingress retries without starting a worker', async () => {
  const todo = await current();
  const first = prepareTodoWake(todo, scope, {
    requestId: 'first',
    receivedAt: dueAt.getTime() - 20,
  });
  const retry = prepareTodoWake(todo, scope, {
    requestId: 'retry',
    receivedAt: dueAt.getTime() - 10,
  });
  await scoped(async () => {
    const queued = await methods.enqueueAgentTriggerDelivery(first);
    const replayed = await methods.enqueueAgentTriggerDelivery(retry);
    expect(replayed.delivery.id).toBe(queued.delivery.id);
    expect(replayed.replayed).toBe(true);
    expect(replayed.delivery.availableAt).toEqual(dueAt);
    expect(replayed.delivery.status).toBe('pending');
    expect(await mongoose.models.AgentTriggerDelivery.countDocuments({})).toBe(1);
  });
});

it('proves an acquired read does not fence cancellation or make the queue source-aware', async () => {
  const observed = await current();
  const prepared = prepareTodoWake(observed, scope, {
    requestId: 'read-before-edit',
    receivedAt: dueAt.getTime(),
  });
  await request(app())
    .patch(`/todos/${scope.id}`)
    .send({ revision: observed.revision, status: 'cancelled' })
    .expect(200);
  expect(await current()).toMatchObject({ status: 'cancelled', revision: observed.revision + 1 });
  await scoped(async () => {
    const queued = await methods.enqueueAgentTriggerDelivery(prepared);
    expect(queued.delivery.status).toBe('pending');
    const claimed = await methods.claimNextAgentTriggerDelivery({
      workerId: 'isolated-contract-worker',
      claimToken: 'isolated-contract-claim',
      now: dueAt,
      leaseUntil: new Date(dueAt.getTime() + 1000),
    });
    expect(claimed?.deliveryKey).toBe(prepared.deliveryKey);
  });
});

it('proves rescheduling changes the Todo revision but does not retire the old queued occurrence', async () => {
  const observed = await current();
  const prepared = prepareTodoWake(observed, scope, {
    requestId: 'old-occurrence',
    receivedAt: dueAt.getTime(),
  });
  await scoped(async () => {
    await methods.enqueueAgentTriggerDelivery(prepared);
  });
  const rescheduledAt = new Date(dueAt.getTime() + 60000);
  await request(app())
    .patch(`/todos/${scope.id}`)
    .send({
      revision: observed.revision,
      nextWakeAt: rescheduledAt.toISOString(),
    })
    .expect(200);
  const edited = await current();
  expect(edited.revision).toBe(observed.revision + 1);
  expect(edited.nextWakeAt).toEqual(rescheduledAt);
  const replacement = prepareTodoWake(edited, scope, {
    requestId: 'replacement',
    receivedAt: dueAt.getTime(),
  });
  expect(replacement.deliveryKey).not.toBe(prepared.deliveryKey);
  await scoped(async () => {
    const queued = await methods.getAgentTriggerDelivery(prepared.deliveryKey);
    expect(queued?.status).toBe('pending');
    expect(queued?.availableAt).toEqual(dueAt);
    expect(await methods.getAgentTriggerDelivery(replacement.deliveryKey)).toBeNull();
  });
});
