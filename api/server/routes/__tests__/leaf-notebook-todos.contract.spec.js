const express = require('express');
const request = require('supertest');

const mockNotebookHandlers = {
  list: jest.fn((_req, res) => res.status(200).json({ items: [] })),
  categories: jest.fn((_req, res) => res.status(200).json({ paths: [] })),
  create: jest.fn((_req, res) => res.status(201).json({ id: 'note-1' })),
  generate: jest.fn((_req, res) => res.status(200).json({ status: 'empty' })),
  update: jest.fn((_req, res) => res.status(200).json({ id: 'note-1' })),
  remove: jest.fn((_req, res) => res.status(200).json({ id: 'note-1' })),
};
const mockTodoHandlers = {
  list: jest.fn((_req, res) => res.status(200).json({ items: [] })),
  create: jest.fn((_req, res) => res.status(201).json({ id: 'todo-1' })),
  update: jest.fn((_req, res) => res.status(200).json({ id: 'todo-1' })),
};
const mockFeatureKeys = [];
const mockFeatureMiddleware = (_models, featureKey) => {
  mockFeatureKeys.push(featureKey);
  return (_req, _res, next) => next();
};

jest.mock('@librechat/api', () => ({
  createNotebookHandlers: jest.fn(() => mockNotebookHandlers),
  createTodoHandlers: jest.fn(() => mockTodoHandlers),
  createLeafFeatureMiddleware: mockFeatureMiddleware,
  resolveNativeRequestTenantId: jest.fn(() => undefined),
}));
jest.mock('~/server/controllers/workspace', () => ({ bindTodoExecution: jest.fn() }));
jest.mock('~/server/middleware/config/app', () => ({
  strictConfigMiddleware: jest.fn((req, res, next) => {
    if (req.headers['x-test-config'] === 'failed')
      return res.status(503).json({ error: 'CONFIG_UNAVAILABLE' });
    req.config = { config: { workspace: { enabled: true, todoWake: { enabled: true } } } };
    next();
  }),
}));
jest.mock('~/models', () => ({
  getRoleByName: jest.fn(),
  listTodos: jest.fn(),
  createTodo: jest.fn(),
  updateTodo: jest.fn(),
}));
jest.mock('~/server/middleware', () => ({
  requireJwtAuth: jest.fn((req, res, next) =>
    req.headers['x-test-auth'] === 'accepted'
      ? next()
      : res.status(401).json({ error: 'unauthorized' }),
  ),
}));

describe('Notebook and To-Do route contracts', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use(express.json());
    app.use('/api/notebook', require('../notebook'));
    app.use('/api/todos', require('../todos'));
  });

  beforeEach(() => {
    Object.values(mockNotebookHandlers).forEach((handler) => handler.mockClear());
    Object.values(mockTodoHandlers).forEach((handler) => handler.mockClear());
  });

  it('rejects unauthenticated requests before notebook or todo handlers', async () => {
    const featureCount = mockFeatureKeys.length;
    const notebook = await request(app).get('/api/notebook');
    const todos = await request(app).get('/api/todos');

    expect(notebook.status).toBe(401);
    expect(todos.status).toBe(401);
    expect(mockNotebookHandlers.list).not.toHaveBeenCalled();
    expect(mockTodoHandlers.list).not.toHaveBeenCalled();
    expect(mockFeatureKeys).toHaveLength(featureCount);
  });

  it('mounts the authenticated feature gates with the matching feature keys', async () => {
    await request(app).get('/api/notebook').set('x-test-auth', 'accepted');
    await request(app).get('/api/todos').set('x-test-auth', 'accepted');
    expect(mockFeatureKeys).toEqual(['LEAF_NOTEBOOK', 'LEAF_TODOS']);
    expect(require('@librechat/api').createTodoHandlers).toHaveBeenCalledWith(require('~/models'), {
      bindExecution: require('~/server/controllers/workspace').bindTodoExecution,
      getScope: expect.any(Function),
      runStorage: require('@librechat/data-schemas').runAsSystem,
    });
  });

  it('loads strict user config before forwarding a wake creation and stops on config failure', async () => {
    const input = { title: 'Wake Master', wake: { target: 'master' } };
    await request(app).post('/api/todos').set('x-test-auth', 'accepted').send(input);
    expect(mockTodoHandlers.create).toHaveBeenCalledWith(
      expect.objectContaining({
        body: input,
        config: { config: { workspace: { enabled: true, todoWake: { enabled: true } } } },
      }),
      expect.anything(),
      expect.anything(),
    );
    mockTodoHandlers.create.mockClear();
    const failed = await request(app)
      .post('/api/todos')
      .set('x-test-auth', 'accepted')
      .set('x-test-config', 'failed')
      .send(input);
    expect(failed.status).toBe(503);
    expect(mockTodoHandlers.create).not.toHaveBeenCalled();
  });

  it.each([
    ['GET', '/api/notebook', mockNotebookHandlers.list],
    ['GET', '/api/notebook/categories', mockNotebookHandlers.categories],
    ['POST', '/api/notebook', mockNotebookHandlers.create],
    ['POST', '/api/notebook/daily', mockNotebookHandlers.generate],
    ['PATCH', '/api/notebook/note-1', mockNotebookHandlers.update],
    ['DELETE', '/api/notebook/note-1', mockNotebookHandlers.remove],
    ['GET', '/api/todos', mockTodoHandlers.list],
    ['POST', '/api/todos', mockTodoHandlers.create],
    ['PATCH', '/api/todos/todo-1', mockTodoHandlers.update],
  ])('forwards %s %s to its API handler', async (method, path, handler) => {
    const response = await request(app)[method.toLowerCase()](path).set('x-test-auth', 'accepted');
    expect(response.status).toBeGreaterThanOrEqual(200);
    expect(response.status).toBeLessThan(300);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('forwards the selected record ID and mutation body without route-side reshaping', async () => {
    await request(app)
      .patch('/api/notebook/note-1')
      .set('x-test-auth', 'accepted')
      .send({ revision: 4, title: 'Updated' });
    expect(mockNotebookHandlers.update).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ id: 'note-1' }),
        body: { revision: 4, title: 'Updated' },
      }),
      expect.anything(),
      expect.anything(),
    );

    await request(app)
      .patch('/api/todos/todo-1')
      .set('x-test-auth', 'accepted')
      .send({ revision: 2, status: 'waiting' });
    expect(mockTodoHandlers.update).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({ id: 'todo-1' }),
        body: { revision: 2, status: 'waiting' },
      }),
      expect.anything(),
      expect.anything(),
    );
  });
});
