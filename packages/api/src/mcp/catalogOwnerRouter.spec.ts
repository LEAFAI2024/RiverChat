import express from 'express';
import supertest from 'supertest';
import type { CapabilityCatalogMethods } from '@librechat/data-schemas';
import { tenantStorage } from '@librechat/data-schemas';
import { createOwnerCatalogRouter } from './catalogOwnerRouter';

const userId = '642000000000000000000001';
const store: jest.Mocked<CapabilityCatalogMethods> = {
  initializeIndexes: jest.fn(),
  publish: jest.fn(),
  read: jest.fn(),
  publishModule: jest.fn(),
  readModule: jest.fn(),
  listModules: jest.fn(),
  readMany: jest.fn(),
  list: jest.fn(),
  listManagedKeys: jest.fn(),
};
beforeEach(() => {
  jest.resetAllMocks();
  store.initializeIndexes.mockResolvedValue(undefined);
});

function appFor(
  readAdministrationAccess: (
    id: string,
  ) => Promise<{ userId: string; ownerUserId: string; isOwner: boolean }>,
) {
  const app = express();
  app.use(express.json());
  app.use(
    '/catalog',
    createOwnerCatalogRouter({
      store,
      requireJwtAuth: (req, _res, next) => {
        Object.assign(req, { user: { id: userId } });
        tenantStorage.run({ userId }, next);
      },
      currentScope: () => tenantStorage.getStore(),
      readAdministrationAccess,
      reportUnavailable: jest.fn(),
    }),
  );
  return app;
}

test('a non-Owner cannot read or create catalog metadata', async () => {
  const app = appFor(async () => ({ userId, ownerUserId: 'other', isOwner: false }));
  await supertest(app).get('/catalog?limit=10').expect(403);
  await supertest(app).post('/catalog').send({}).expect(403);
  expect(store.initializeIndexes).not.toHaveBeenCalled();
  expect(store.publish).not.toHaveBeenCalled();
});

test('the actual Owner may list same-scope metadata and indexes initialize once', async () => {
  store.listManagedKeys.mockResolvedValue([]);
  store.list.mockResolvedValue({ entries: [], next: null });
  const app = appFor(async () => ({ userId, ownerUserId: userId, isOwner: true }));
  await supertest(app).get('/catalog?limit=10').expect(200, { entries: [], next: null });
  await supertest(app).get('/catalog?limit=10').expect(200, { entries: [], next: null });
  expect(store.initializeIndexes).toHaveBeenCalledTimes(1);
  expect(store.listManagedKeys).toHaveBeenCalledWith(undefined, userId);
});

test('an uninitialized Owner authority returns unavailable rather than granting access', async () => {
  const app = appFor(async () => {
    throw new Error('ADMINISTRATION_NOT_INITIALIZED');
  });
  await supertest(app)
    .get('/catalog?limit=10')
    .expect(503, { code: 'CAPABILITY_CATALOG_SOURCE_UNAVAILABLE' });
  expect(store.initializeIndexes).not.toHaveBeenCalled();
});
