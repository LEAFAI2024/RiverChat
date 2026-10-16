import { Script } from 'node:vm';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import express from 'express';
import request from 'supertest';
import type { RequestHandler, Router } from 'express';
import type { IRole, IUser } from '@librechat/data-schemas';
import { createLeafFeatureMiddleware } from './permissions';

function mount(
  name: 'todos' | 'notebook',
  permissions: object,
  failedRole = false,
  missingGate = false,
) {
  const business = jest.fn<void, Parameters<RequestHandler>>((_req, res) => {
    res.json({ success: true });
  });
  const handlers = {
    list: business,
    create: business,
    update: business,
    remove: business,
    categories: business,
    generate: business,
  };
  const factory = jest.fn(() => handlers);
  const getRoleByName = jest.fn(async () => {
    if (failedRole) throw new Error('Role database unavailable');
    return { name: 'TEST', permissions } as IRole;
  });
  const requireJwtAuth: RequestHandler = (req, _res, next) => {
    req.user = { id: 'server-user', role: 'TEST' } as IUser;
    next();
  };
  const dependencies: Record<string, object> = {
    express,
    '@librechat/api': {
      createTodoHandlers: factory,
      createNotebookHandlers: factory,
      createLeafFeatureMiddleware: missingGate ? undefined : createLeafFeatureMiddleware,
    },
    '~/models': { getRoleByName },
    '~/server/middleware': { requireJwtAuth },
  };
  const module: { exports: Router | null } = { exports: null };
  const source = readFileSync(
    resolve(__dirname, `../../../../../api/server/routes/${name}.js`),
    'utf8',
  );
  new Script(source, { filename: `${name}.js` }).runInNewContext({
    module,
    require: (key: string) => {
      if (!dependencies[key]) throw new Error(`Unexpected wrapper dependency: ${key}`);
      return dependencies[key];
    },
  });
  if (!module.exports) throw new Error('Wrapper did not export its router');
  const app = express();
  app.use(express.json(), module.exports);
  return { app, business, factory, getRoleByName };
}

it.each(['todos', 'notebook'] as const)(
  'actual %s wrapper denies before handler factory/service calls',
  async (name) => {
    const { app, business, factory } = mount(name, {});
    expect(
      (await request(app).post('/').send({ role: 'ADMIN', USE: true, CREATE: true })).status,
    ).toBe(403);
    expect(factory).not.toHaveBeenCalled();
    expect(business).not.toHaveBeenCalled();
  },
);

it.each(['todos', 'notebook'] as const)(
  'actual %s wrapper returns 503 without business calls on role failure',
  async (name) => {
    const { app, business, factory } = mount(name, {}, true);
    expect((await request(app).get('/')).status).toBe(503);
    expect(factory).not.toHaveBeenCalled();
    expect(business).not.toHaveBeenCalled();
  },
);

it('actual Notebook wrapper permits READ but denies CREATE/UPDATE/DELETE independently', async () => {
  const { app, business } = mount('notebook', { LEAF_NOTEBOOK: { USE: true, READ: true } });
  expect((await request(app).get('/categories')).status).toBe(200);
  expect((await request(app).post('/daily')).status).toBe(403);
  expect((await request(app).patch('/id')).status).toBe(403);
  expect((await request(app).delete('/id')).status).toBe(403);
  expect(business).toHaveBeenCalledTimes(1);
});

it.each(['todos', 'notebook'] as const)(
  'actual %s wrapper fails closed explicitly when a pinned API bundle lacks the gate export',
  async (name) => {
    const { app, business, factory } = mount(name, {}, false, true);
    const result = await request(app).get('/');
    expect(result.status).toBe(503);
    expect(result.body).toMatchObject({
      error_code: 'LEAF_FEATURE_GATE_NOT_DEPLOYED',
      write_allowed: false,
    });
    expect(business).not.toHaveBeenCalled();
    expect(factory).not.toHaveBeenCalled();
  },
);
