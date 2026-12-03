import express from 'express';
import supertest from 'supertest';
import type { CapabilityCatalogDescriptor } from 'librechat-data-provider';
import type { CapabilityCatalogMethods } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { CapabilityCatalogHttpOptions } from './catalogHttp';
import { createCapabilityCatalogRouter } from './catalogRouter';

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

function authenticatedApp(options: Partial<CapabilityCatalogHttpOptions> = {}) {
  const jwt: RequestHandler = (req, res, next) => {
    if (req.headers.authorization !== 'test-user') {
      res.status(401).end();
      return;
    }
    Object.assign(req, { user: { id: userId } });
    next();
  };
  const defaults: CapabilityCatalogHttpOptions = {
    store,
    withRequestContext: async (_request, _action, execute) => ({
      ok: true,
      value: await execute({ tenantId: 't', actorUserId: userId }),
    }),
    currentScope: () => ({ tenantId: 't', userId }),
    selectAvailable: async () => ({ ok: true, value: [] }),
    authorizeSource: async () => ({ ok: true, value: true }),
    reportUnavailable: jest.fn(),
    ...options,
  };
  const app = express();
  app.use(express.json());
  app.use('/catalog', createCapabilityCatalogRouter({ ...defaults, requireJwtAuth: jwt }));
  return app;
}

function definition(sourceKind: 'api' | 'mcp'): CapabilityCatalogDescriptor {
  return {
    moduleId: 'test-documents',
    sourceKind,
    sourceRef: 'test-documents',
    name: 'lookup_document',
    callRef: 'test-documents.lookup_document',
    category: 'files',
    keywords: ['document', 'lookup'],
    description: 'Read a document by its identifier without changing it.',
    inputSchema: {
      type: 'object',
      properties: { documentId: { type: 'string' } },
      required: ['documentId'],
      additionalProperties: false,
    },
    enabled: true,
    revision: 'test-v1',
  };
}
test('router requires real dependency ports and calls JWT before the catalog', async () => {
  store.list.mockResolvedValue({ entries: [], next: null });
  const jwt: RequestHandler = (req, res, next) => {
    if (!req.headers.authorization) {
      res.status(401).end();
      return;
    }
    Object.assign(req, { user: { id: userId } });
    next();
  };
  const options = {
    store,
    requireJwtAuth: jwt,
    withRequestContext: async <T>(
      _req: unknown,
      _action: 'read' | 'manage',
      execute: (context: { tenantId: string; actorUserId: string }) => Promise<T>,
    ) => ({ ok: true as const, value: await execute({ tenantId: 't', actorUserId: userId }) }),
    currentScope: () => ({ tenantId: 't', userId }),
    selectAvailable: async () => ({ ok: true as const, value: [] }),
    authorizeSource: async () => ({ ok: true as const, value: true as const }),
    reportUnavailable: jest.fn(),
  };
  expect(() =>
    createCapabilityCatalogRouter({
      ...options,
      requireJwtAuth: undefined as unknown as RequestHandler,
    }),
  ).toThrow('CAPABILITY_CATALOG_AUTHORITY_UNAVAILABLE');
  const app = express();
  app.use('/catalog', createCapabilityCatalogRouter(options));
  await supertest(app).get('/catalog?limit=10').expect(401);
  expect(store.list).not.toHaveBeenCalled();
  await supertest(app).get('/catalog?limit=10').set('Authorization', 'fixture').expect(200);
  expect(store.list).toHaveBeenCalledTimes(1);
});

test.each(['api', 'mcp'] as const)(
  'a module can submit and read back its own %s definition',
  async (kind) => {
    const descriptor = definition(kind);
    const entry = { descriptor, version: 1 };
    const module = {
      moduleId: descriptor.moduleId,
      name: 'Test documents',
      description: 'Read document metadata.',
      enabled: true,
      revision: 'test-v1',
    };
    const key = { sourceKind: kind, sourceRef: descriptor.sourceRef, name: descriptor.name };
    const authorizeSource = jest.fn(async () => ({ ok: true as const, value: true as const }));
    store.publish.mockResolvedValue({ ok: true, value: entry });
    store.publishModule.mockResolvedValue({ ok: true, value: { module, version: 1 } });
    store.read.mockResolvedValue(entry);
    store.readMany.mockResolvedValue([entry]);
    const app = authenticatedApp({
      authorizeSource,
      selectAvailable: async () => ({ ok: true, value: [key] }),
    });

    await supertest(app)
      .post('/catalog/modules')
      .set('Authorization', 'test-user')
      .send({ descriptor: module, expectedVersion: null })
      .expect(200, { module, version: 1 });
    await supertest(app)
      .post('/catalog')
      .set('Authorization', 'test-user')
      .send({ descriptor, expectedVersion: null })
      .expect(200, entry);
    expect(authorizeSource).toHaveBeenCalledWith(
      { tenantId: 't', actorUserId: userId },
      descriptor,
    );
    expect(store.publish).toHaveBeenCalledWith('t', userId, descriptor, null);
    await supertest(app)
      .get('/catalog/entry')
      .query(key)
      .set('Authorization', 'test-user')
      .expect(200, entry);
    await supertest(app)
      .post('/catalog/lookup')
      .set('Authorization', 'test-user')
      .send({ keys: [key] })
      .expect(200, [entry]);
    expect(store.readMany).toHaveBeenCalledTimes(1);
    expect(store.readMany).toHaveBeenCalledWith('t', userId, [key]);
    expect(store.list).not.toHaveBeenCalled();
  },
);

test('module registration, readback and listing use the same catalog context', async () => {
  const module = {
    moduleId: 'test-documents',
    name: 'Test documents',
    description: 'Read document metadata.',
    enabled: true,
    revision: 'test-v1',
  };
  const entry = { module, version: 1 };
  store.publishModule.mockResolvedValue({ ok: true, value: entry });
  store.readModule.mockResolvedValue(entry);
  store.listModules.mockResolvedValue([entry]);
  const app = authenticatedApp();
  await supertest(app)
    .post('/catalog/modules')
    .set('Authorization', 'test-user')
    .send({ descriptor: module, expectedVersion: null })
    .expect(200, entry);
  expect(store.publishModule).toHaveBeenCalledWith('t', userId, module, null);
  await supertest(app)
    .get('/catalog/modules/entry')
    .query({ moduleId: module.moduleId })
    .set('Authorization', 'test-user')
    .expect(200, entry);
  expect(store.readModule).toHaveBeenCalledWith('t', userId, module.moduleId);
  await supertest(app)
    .get('/catalog/modules')
    .set('Authorization', 'test-user')
    .expect(200, [entry]);
  expect(store.listModules).toHaveBeenCalledWith('t', userId);
  await supertest(app)
    .get('/catalog/modules?tenantId=other')
    .set('Authorization', 'test-user')
    .expect(400, { code: 'CAPABILITY_CATALOG_INPUT_INVALID' });
  expect(store.listModules).toHaveBeenCalledTimes(1);
});

test('tools can be queried by their module without a tool search round trip', async () => {
  const descriptor = definition('api');
  const key = {
    sourceKind: descriptor.sourceKind,
    sourceRef: descriptor.sourceRef,
    name: descriptor.name,
  };
  const page = { entries: [{ descriptor, version: 1 }], next: null };
  store.list.mockResolvedValue(page);
  const app = authenticatedApp({ selectAvailable: async () => ({ ok: true, value: [key] }) });
  await supertest(app)
    .get('/catalog')
    .query({ moduleId: descriptor.moduleId, limit: 10 })
    .set('Authorization', 'test-user')
    .expect(200, page);
  expect(store.list).toHaveBeenCalledWith(
    't',
    userId,
    { moduleId: descriptor.moduleId, limit: 10 },
    [key],
  );
});

test('a tool whose parent module is missing reports the registration error', async () => {
  store.publish.mockResolvedValue({
    ok: false,
    error: { code: 'CAPABILITY_CATALOG_MODULE_NOT_FOUND' },
  });
  await supertest(authenticatedApp())
    .post('/catalog')
    .set('Authorization', 'test-user')
    .send({ descriptor: definition('api'), expectedVersion: null })
    .expect(404, { code: 'CAPABILITY_CATALOG_MODULE_NOT_FOUND' });
  expect(store.publish).toHaveBeenCalledTimes(1);
});

test('a module cannot publish to a source it cannot manage', async () => {
  const app = authenticatedApp({
    authorizeSource: async () => ({ ok: false, error: { code: 'CAPABILITY_CATALOG_FORBIDDEN' } }),
  });
  await supertest(app)
    .post('/catalog')
    .set('Authorization', 'test-user')
    .send({ descriptor: definition('api'), expectedVersion: null })
    .expect(403, { code: 'CAPABILITY_CATALOG_FORBIDDEN' });
  expect(store.publish).not.toHaveBeenCalled();
});

test('publication validation rejects missing definitions and caller-supplied tenant claims', async () => {
  const app = authenticatedApp();
  for (const body of [
    {
      sourceKind: 'api',
      sourceRef: 'test-documents',
      name: 'lookup_document',
      expectedVersion: null,
    },
    { descriptor: definition('api'), expectedVersion: null, tenantId: 'other' },
  ]) {
    await supertest(app)
      .post('/catalog')
      .set('Authorization', 'test-user')
      .send(body)
      .expect(400, { code: 'CAPABILITY_CATALOG_INPUT_INVALID' });
  }
  expect(store.publish).not.toHaveBeenCalled();
});

test('an invalid parameter schema is rejected before publishing a tool', async () => {
  const descriptor = {
    ...definition('api'),
    inputSchema: { type: 'object', properties: { documentId: { type: 'not-a-json-schema-type' } } },
  };
  await supertest(authenticatedApp())
    .post('/catalog')
    .set('Authorization', 'test-user')
    .send({ descriptor, expectedVersion: null })
    .expect(400, { code: 'CAPABILITY_CATALOG_INPUT_INVALID' });
  expect(store.publish).not.toHaveBeenCalled();
});

test('version conflicts are visible and do not silently overwrite a definition', async () => {
  store.publish.mockResolvedValue({
    ok: false,
    error: { code: 'CAPABILITY_CATALOG_VERSION_CONFLICT' },
  });
  await supertest(authenticatedApp())
    .post('/catalog')
    .set('Authorization', 'test-user')
    .send({ descriptor: definition('api'), expectedVersion: 2 })
    .expect(409, { code: 'CAPABILITY_CATALOG_VERSION_CONFLICT' });
  expect(store.publish).toHaveBeenCalledTimes(1);
});

test('batch lookup reads only available keys and never falls back to directory search', async () => {
  store.readMany.mockResolvedValue([]);
  const app = authenticatedApp();
  await supertest(app)
    .post('/catalog/lookup')
    .set('Authorization', 'test-user')
    .send({ keys: [{ sourceKind: 'api', sourceRef: 'other-source', name: 'secret_tool' }] })
    .expect(200, []);
  expect(store.readMany).toHaveBeenCalledWith('t', userId, []);
  expect(store.list).not.toHaveBeenCalled();
});
