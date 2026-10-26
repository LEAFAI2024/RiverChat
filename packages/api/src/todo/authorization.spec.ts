import mongoose from 'mongoose';
import { createMethods, createModels, tenantStorage } from '@librechat/data-schemas';
import type { Request, Response } from 'express';
import { createTodoHandlers } from './handlers';

const user = new mongoose.Types.ObjectId().toString();
const other = new mongoose.Types.ObjectId().toString();

function request(method: 'list' | 'create' | 'update'): Request {
  return {
    user: { id: user },
    query: {},
    body: {},
    params: { id: 'todo-1' },
    method: method.toUpperCase(),
  } as unknown as Request;
}

function response() {
  const result = {
    status: jest.fn(),
    json: jest.fn(),
  };
  result.status.mockReturnValue(result);
  result.json.mockReturnValue(result);
  return result as unknown as Response & typeof result;
}

it.each(['list', 'create', 'update'] as const)(
  'rejects %s when authenticated owner and request context owner differ before database access',
  async (method) => {
    const model = createModels(mongoose).Todo;
    const find = jest.spyOn(model, 'find').mockImplementation(() => {
      throw new Error('UNEXPECTED_TODO_DATABASE_READ');
    });
    const findOne = jest.spyOn(model, 'findOne').mockImplementation(() => {
      throw new Error('UNEXPECTED_TODO_DATABASE_READ');
    });
    const create = jest.spyOn(model, 'create').mockImplementation(() => {
      throw new Error('UNEXPECTED_TODO_DATABASE_WRITE');
    });
    const handlers = createTodoHandlers(createMethods(mongoose));
    const res = response();
    const action = handlers[method];

    await tenantStorage.run({ userId: other }, async () => {
      await action(request(method), res, jest.fn());
    });

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: 'TODO_OWNER_MISMATCH' });
    expect(find).not.toHaveBeenCalled();
    expect(findOne).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  },
);
