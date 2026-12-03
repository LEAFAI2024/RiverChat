import express from 'express';
import supertest from 'supertest';
import type { CapabilityCatalogMethods } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import { createCapabilityCatalogHttpHandlers } from './catalogHttp';

const userId = '642000000000000000000001';
const store: jest.Mocked<CapabilityCatalogMethods> = {
  initializeIndexes: jest.fn(),
  publish: jest.fn(),
  read: jest.fn(),
  readMany: jest.fn(),
  list: jest.fn(),
  publishModule: jest.fn(),
  readModule: jest.fn(),
  listModules: jest.fn(),
  listManagedKeys: jest.fn(),
};
beforeEach(() => jest.resetAllMocks());
test('HTTP requires authentication and binds list to the trusted selection', async () => {
  store.list.mockResolvedValue({ entries: [], next: null });
  const handlers = createCapabilityCatalogHttpHandlers({
    store,
    withRequestContext: async (_request, _action, execute) => ({
      ok: true,
      value: await execute({ tenantId: 't', actorUserId: userId }),
    }),
    currentScope: () => ({ tenantId: 't', userId }),
    selectAvailable: async () => ({
      ok: true,
      value: [{ sourceKind: 'api', sourceRef: 's', name: 'n' }],
    }),
    authorizeSource: async () => ({ ok: true as const, value: true as const }),
    reportUnavailable: jest.fn(),
  });
  const app = express();
  app.get('/anonymous', handlers.list);
  const authenticate: RequestHandler = (req, _res, next) => {
    Object.assign(req, { user: { id: userId } });
    next();
  };
  app.get('/catalog', authenticate, handlers.list);
  await supertest(app).get('/anonymous?limit=10').expect(401);
  await supertest(app).get('/catalog?limit=10').expect(200, { entries: [], next: null });
  expect(store.list).toHaveBeenCalledWith('t', userId, { limit: 10 }, [
    { sourceKind: 'api', sourceRef: 's', name: 'n' },
  ]);
  await supertest(app).get('/catalog?limit=10&unknown=x').expect(400);
  expect(store.list).toHaveBeenCalledTimes(1);
});
test('source or storage errors never expose internal error text', async () => {
  const reportUnavailable = jest.fn();
  const handlers = createCapabilityCatalogHttpHandlers({
    store,
    withRequestContext: async () => {
      throw new Error('secret upstream payload');
    },
    currentScope: () => ({ tenantId: 't', userId }),
    selectAvailable: async () => ({ ok: true, value: [] }),
    authorizeSource: async () => ({ ok: true as const, value: true as const }),
    reportUnavailable,
  });
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, { user: { id: userId } });
    next();
  });
  app.get('/catalog', handlers.list);
  const response = await supertest(app).get('/catalog?limit=10').expect(503);
  expect(response.body).toEqual({ code: 'CAPABILITY_CATALOG_SOURCE_UNAVAILABLE' });
  expect(reportUnavailable).toHaveBeenCalledTimes(1);
});
test('tenant context changes while resolving selection stop the database read', async () => {
  let tenantId = 't';
  const handlers = createCapabilityCatalogHttpHandlers({
    store,
    withRequestContext: async (_request, _action, execute) => ({
      ok: true,
      value: await execute({ tenantId: 't', actorUserId: userId }),
    }),
    currentScope: () => ({ tenantId, userId }),
    selectAvailable: async () => {
      tenantId = 'other';
      return { ok: true, value: [] };
    },
    authorizeSource: async () => ({ ok: true as const, value: true as const }),
    reportUnavailable: jest.fn(),
  });
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, { user: { id: userId } });
    next();
  });
  app.get('/catalog', handlers.list);
  await supertest(app).get('/catalog?limit=10').expect(503);
  expect(store.list).not.toHaveBeenCalled();
});
test('principal replacement during selection prevents database access', async () => {
  let replacePrincipal = () => {};
  const handlers = createCapabilityCatalogHttpHandlers({
    store,
    withRequestContext: async (request, _action, execute) => {
      replacePrincipal = () => {
        Object.assign(request, { user: { id: userId, tenantId: 'foreign' } });
      };
      return { ok: true, value: await execute({ tenantId: 't', actorUserId: userId }) };
    },
    currentScope: () => ({ tenantId: 't', userId }),
    selectAvailable: async () => {
      replacePrincipal();
      return { ok: true, value: [] };
    },
    authorizeSource: async () => ({ ok: true as const, value: true as const }),
    reportUnavailable: jest.fn(),
  });
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, { user: { id: userId } });
    next();
  });
  app.get('/catalog', handlers.list);
  await supertest(app).get('/catalog?limit=10').expect(503);
  expect(store.list).not.toHaveBeenCalled();
});
test('unexpected authority error codes are not exposed', async () => {
  const handlers = createCapabilityCatalogHttpHandlers({
    store,
    withRequestContext: async () =>
      JSON.parse('{"ok":false,"error":{"code":"sensitive-source-detail"}}'),
    currentScope: () => ({ tenantId: 't', userId }),
    selectAvailable: async () => ({ ok: true, value: [] }),
    authorizeSource: async () => ({ ok: true as const, value: true as const }),
    reportUnavailable: jest.fn(),
  });
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, { user: { id: userId } });
    next();
  });
  app.get('/catalog', handlers.list);
  const response = await supertest(app).get('/catalog?limit=10').expect(503);
  expect(response.body).toEqual({ code: 'CAPABILITY_CATALOG_SOURCE_UNAVAILABLE' });
});
test.each(['idOnTheSource', 'requestTenant'] as const)(
  'principal claim %s changes fail closed',
  async (claim) => {
    let mutate = () => {};
    const handlers = createCapabilityCatalogHttpHandlers({
      store,
      withRequestContext: async (request, _action, execute) => {
        mutate = () => {
          if (claim === 'requestTenant') Object.assign(request, { tenantId: 'foreign' });
          else Object.assign(request.user ?? {}, { idOnTheSource: 'foreign-subject' });
        };
        return { ok: true, value: await execute({ tenantId: 't', actorUserId: userId }) };
      },
      currentScope: () => ({ tenantId: 't', userId }),
      selectAvailable: async () => {
        mutate();
        return { ok: true, value: [] };
      },
      authorizeSource: async () => ({ ok: true as const, value: true as const }),
      reportUnavailable: jest.fn(),
    });
    const app = express();
    app.use((req, _res, next) => {
      Object.assign(req, { user: { id: userId } });
      next();
    });
    app.get('/catalog', handlers.list);
    await supertest(app).get('/catalog?limit=10').expect(503);
    expect(store.list).not.toHaveBeenCalled();
  },
);

test('a user ID followed by a newline is not a valid authenticated identity', async () => {
  const withRequestContext = jest.fn();
  const handlers = createCapabilityCatalogHttpHandlers({
    store,
    withRequestContext,
    currentScope: () => ({ tenantId: 't', userId }),
    selectAvailable: async () => ({ ok: true, value: [] }),
    authorizeSource: async () => ({ ok: true, value: true }),
    reportUnavailable: jest.fn(),
  });
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, { user: { id: `${userId}\n` } });
    next();
  });
  app.get('/catalog', handlers.list);
  await supertest(app).get('/catalog?limit=10').expect(401, { code: 'AUTHENTICATION_REQUIRED' });
  expect(withRequestContext).not.toHaveBeenCalled();
  expect(store.list).not.toHaveBeenCalled();
});

test('a verified local identity without an identity tenant remains distinct from a missing context', async () => {
  store.list.mockResolvedValue({ entries: [], next: null });
  const options = {
    store,
    withRequestContext: async <T>(
      _request: unknown,
      _action: 'read' | 'manage',
      execute: (context: { actorUserId: string }) => Promise<T>,
    ) => ({ ok: true as const, value: await execute({ actorUserId: userId }) }),
    currentScope: () => ({ userId }),
    selectAvailable: async () => ({ ok: true as const, value: [] }),
    authorizeSource: async () => ({ ok: true as const, value: true as const }),
    reportUnavailable: jest.fn(),
  };
  const handlers = createCapabilityCatalogHttpHandlers(options);
  const missingContext = createCapabilityCatalogHttpHandlers({
    ...options,
    currentScope: () => undefined,
  });
  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, { user: { id: userId } });
    next();
  });
  app.get('/catalog', handlers.list);
  app.get('/missing', missingContext.list);
  await supertest(app).get('/catalog?limit=10').expect(200, { entries: [], next: null });
  expect(store.list).toHaveBeenCalledWith(undefined, userId, { limit: 10 }, []);
  await supertest(app)
    .get('/missing?limit=10')
    .expect(503, { code: 'CAPABILITY_CATALOG_SOURCE_UNAVAILABLE' });
  expect(store.list).toHaveBeenCalledTimes(1);
});
