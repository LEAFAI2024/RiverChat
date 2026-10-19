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
