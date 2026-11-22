import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createTodoModel } from '~/models/todo';
import { createTodoMethods } from './todo';

let server: MongoMemoryServer;
const Todo = mongoose.models.Todo ?? createTodoModel(mongoose);
const methods = createTodoMethods(mongoose);

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  await Todo.init();
});

afterEach(async () => {
  await Todo.deleteMany({});
});

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

it('creates, lists, and updates To-Dos only for the requested user', async () => {
  const scope = { userId: new mongoose.Types.ObjectId().toString() };
  const created = await methods.createTodo({
    id: 'todo-method-test',
    scope,
    input: {
      title: 'Review lift schedule',
      purpose: 'Check the contractor update',
      nextWakeAt: '2026-10-20T09:00:00.000Z',
      timezone: 'Asia/Singapore',
    },
  });

  expect(created).toMatchObject({
    id: 'todo-method-test',
    status: 'pending',
    source: { kind: 'instruction', reference: 'todo:todo-method-test' },
  });
  await expect(methods.listTodos(scope)).resolves.toMatchObject({
    records: [expect.objectContaining({ id: created.id })],
  });
  await expect(
    methods.listTodos({ userId: new mongoose.Types.ObjectId().toString() }),
  ).resolves.toMatchObject({ records: [] });

  await expect(
    methods.updateTodo({
      scope,
      id: created.id,
      input: { revision: created.revision, title: 'Review updated lift schedule' },
    }),
  ).resolves.toMatchObject({
    status: 'updated',
    record: { title: 'Review updated lift schedule', revision: created.revision + 1 },
  });
});

it('replays a tool-call reminder idempotently and rejects an ID reused for different input', async () => {
  const scope = { userId: new mongoose.Types.ObjectId().toString() };
  const input = {
    title: 'Call the vendor',
    purpose: 'Ask for the updated quotation',
    nextWakeAt: '2026-10-20T09:00:00.000Z',
    timezone: 'Asia/Singapore',
    wake: { target: 'window' as const, conversationId: 'special-chat', descriptionRevision: 2 },
  };
  const execution = {
    channel: 'chat' as const,
    masterAgentId: 'master-agent',
    assignment: {
      conversationId: 'special-chat',
      descriptionRevision: 2,
      agentId: 'purchase-agent',
    },
  };
  const params = { id: 'stable-tool-call-id', scope, input, execution };
  const [first, replay] = await Promise.all([
    methods.createTodo(params),
    methods.createTodo(params),
  ]);

  expect(replay.id).toBe(first.id);
  expect(await Todo.countDocuments({ user: scope.userId })).toBe(1);
  await expect(
    methods.createTodo({
      ...params,
      input: { ...input, purpose: 'A different reminder' },
    }),
  ).rejects.toThrow('TODO_REQUEST_ID_CONFLICT');
});

it('deletes only the selected user and tenant To-Dos', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  await Todo.insertMany([
    {
      id: 'erase-a',
      user: userId,
      title: 'A',
      purpose: 'A',
      status: 'pending',
      action: 'notify_user',
      source: { kind: 'instruction', reference: 'todo:a', instruction: 'A' },
      wakeMode: 'time',
      timezone: 'UTC',
      nextWakeAt: new Date(),
    },
    {
      id: 'erase-b',
      user: userId,
      tenantId: 'tenant-b',
      title: 'B',
      purpose: 'B',
      status: 'pending',
      action: 'notify_user',
      source: { kind: 'instruction', reference: 'todo:b', instruction: 'B' },
      wakeMode: 'time',
      timezone: 'UTC',
      nextWakeAt: new Date(),
    },
    {
      id: 'erase-other-user',
      user: new mongoose.Types.ObjectId().toString(),
      title: 'Other',
      purpose: 'Other',
      status: 'pending',
      action: 'notify_user',
      source: { kind: 'instruction', reference: 'todo:other', instruction: 'Other' },
      wakeMode: 'time',
      timezone: 'UTC',
      nextWakeAt: new Date(),
    },
  ]);

  await methods.deleteAllTodosForUser({ userId });

  await expect(Todo.countDocuments({ user: userId })).resolves.toBe(1);
  await expect(Todo.exists({ id: 'erase-b', tenantId: 'tenant-b' })).resolves.not.toBeNull();
  await expect(Todo.exists({ id: 'erase-other-user' })).resolves.not.toBeNull();
});
