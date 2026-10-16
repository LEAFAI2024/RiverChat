import axios from 'axios';
import { createTodo, getTodos, updateTodo } from './data-service';
import { todoEditSchema, todoInputSchema, todoItemResponseSchema } from './todo';

const input = {
  title: 'Prepare report',
  purpose: 'Collect the maintenance report',
  nextWakeAt: '2026-10-16T09:00:00+08:00',
  timezone: 'Asia/Singapore',
};
const todoResponse = {
  id: 'todo-1',
  revision: 3,
  title: 'Prepare report',
  purpose: 'Collect the maintenance report',
  status: 'waiting' as const,
  nextWakeAt: '2026-10-16T09:00:00+08:00',
  timezone: 'Asia/Singapore',
  source: {
    kind: 'instruction' as const,
    reference: 'conversation:test/message:test',
    instruction: 'Remind me to collect the maintenance report',
  },
};

afterEach(() => jest.restoreAllMocks());

it('encodes the optional To-Do cursor on the registered collection endpoint', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [] } });
  await getTodos('cursor & next');
  expect(get).toHaveBeenCalledWith('/api/todos?cursor=cursor%20%26%20next', {});
  await getTodos('');
  expect(get).toHaveBeenLastCalledWith('/api/todos', {});
});

it('validates To-Do create and update bodies before using their exact endpoints', async () => {
  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: todoResponse });
  const patch = jest
    .spyOn(axios, 'patch')
    .mockResolvedValue({ data: { ...todoResponse, id: 'todo/1' } });

  await createTodo({ ...input, title: ' Prepare report ' });
  expect(post).toHaveBeenCalledWith(
    '/api/todos',
    JSON.stringify({ ...input, title: 'Prepare report' }),
    expect.objectContaining({ headers: { 'Content-Type': 'application/json' } }),
  );

  await updateTodo('todo/1', { revision: 3, status: 'waiting' });
  expect(patch).toHaveBeenCalledWith(
    '/api/todos/todo%2F1',
    JSON.stringify({ revision: 3, status: 'waiting' }),
    expect.objectContaining({ headers: { 'Content-Type': 'application/json' } }),
  );
});

it('rejects incomplete To-Do list and mutation responses instead of trusting their TS types', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { items: [{ id: 'todo-1' }] } });
  await expect(getTodos()).rejects.toThrow();

  const post = jest.spyOn(axios, 'post').mockResolvedValue({ data: { id: 'todo-1' } });
  await expect(createTodo(input)).rejects.toThrow();
  expect(get).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
});

it('rejects a work-sourced To-Do response without linked work references', () => {
  expect(
    todoItemResponseSchema.safeParse({
      ...todoResponse,
      source: { ...todoResponse.source, kind: 'work' },
    }).success,
  ).toBe(false);
  expect(
    todoItemResponseSchema.safeParse({
      ...todoResponse,
      source: { ...todoResponse.source, kind: 'work' },
      work: { groupId: '764', taskId: '2032' },
    }).success,
  ).toBe(true);
});

it('rejects invalid, incomplete, or owner-injected To-Do writes before transport', async () => {
  const post = jest.spyOn(axios, 'post');
  const patch = jest.spyOn(axios, 'patch');

  await expect(createTodo({ ...input, timezone: 'Not/AZone' })).rejects.toThrow();
  await expect(createTodo({ ...input, nextWakeAt: '2026-10-16T09:00:00' })).rejects.toThrow();
  await expect(createTodo({ ...input, ownerId: 'forged' } as never)).rejects.toThrow();
  await expect(updateTodo('', { revision: 0 })).rejects.toThrow('INVALID_TODO_ID');
  await expect(updateTodo('todo-1', { revision: -1 })).rejects.toThrow();
  await expect(updateTodo('todo-1', { revision: 0 })).rejects.toThrow();

  expect(post).not.toHaveBeenCalled();
  expect(patch).not.toHaveBeenCalled();
  expect(todoInputSchema.safeParse({ ...input, timezone: '' }).success).toBe(false);
  expect(todoEditSchema.safeParse({ revision: 0, status: 'running' }).success).toBe(false);
  expect(todoEditSchema.safeParse({ revision: 0 }).success).toBe(false);
  expect(todoEditSchema.safeParse({ revision: 0, title: undefined }).success).toBe(false);
});

it('rejects an update response for a different To-Do ID', async () => {
  jest.spyOn(axios, 'patch').mockResolvedValue({ data: todoResponse });
  await expect(updateTodo('requested-todo', { revision: 0, title: 'Updated' })).rejects.toThrow(
    'TODO_UPDATE_RESPONSE_MISMATCH',
  );
});
