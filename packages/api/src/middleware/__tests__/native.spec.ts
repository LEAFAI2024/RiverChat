import express from 'express';
import { createHash } from 'node:crypto';
import mongoose, { Schema } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { getTenantId, getNativeTenantId, tenantStorage } from '@librechat/data-schemas';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { ServerRequest } from '~/types/http';
import {
  buildTenantContext,
  bindNativeDataScope,
  resolveNativeRequestTenantId,
  restoreTenantContextFromReq,
  isNativeGenerationJobOwnedByRequest,
  nativePrincipalGuard,
  resolveNativeOwnerTenantId,
} from '../tenant';
import { applyTenantIsolation } from '../../../../data-schemas/src/models/plugins/tenantIsolation';
import { createNotebookModel } from '../../../../data-schemas/src/models/notebook';
import { createNativeNamespaceTenantMiddleware } from '../native';
import { createNotebookHandlers } from '../../notebook/handlers';

const business = 'synthetic-business';
const owner = 'a'.repeat(24);
const other = 'd'.repeat(24);
const principal = {
  id: owner,
  provider: 'leaf',
  idOnTheSource: 'synthetic-subject',
  tenantId: business,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
};
const digest = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const authorityBytes = Buffer.from(
  JSON.stringify({
    version: 1,
    kind: 'leaf-native-namespace-authority',
    businessTenantId: business,
    entries: [
      {
        nativeUserId: owner,
        expectedIdentityTenantId: business,
        bindingDigest: digest(
          Buffer.from(JSON.stringify([owner, 'leaf', principal.idOnTheSource])),
        ),
        originalUserCreatedAt: principal.createdAt.toISOString(),
        dataScope: { kind: 'absent' },
        sourceProofPins: { receiptSha256: 'b'.repeat(64), sourceUserProofSha256: 'c'.repeat(64) },
      },
    ],
  }),
);
const authorityFile = '/app/data/.native-namespace/synthetic.json';
let configUnavailable = false;
const loadConfig = async () => {
  if (configUnavailable) throw new Error('synthetic-private-config-path');
  return {
    config: {
      leafNativeNamespaces: {
        authorityFile,
        authoritySha256: digest(authorityBytes),
      },
    },
  };
};
const identitySchema = new Schema({ tenantId: String, label: String });
applyTenantIsolation(identitySchema);
const Identity = mongoose.model('NativeHttpIdentity', identitySchema);
const Notebook = createNotebookModel(mongoose);
let mongo: MongoMemoryServer;
let server: Server;
let base: string;
let currentPrincipal = { ...principal };
let readAuthority: () => Promise<Uint8Array> = async () => authorityBytes;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const app = express();
  app.use(express.json());
  // This fixture represents the authenticated, server-loaded principal, never request JSON.
  app.use((req, _res, next) => {
    req.user = { ...currentPrincipal };
    next();
  });
  app.use(
    createNativeNamespaceTenantMiddleware({
      businessTenantId: business,
      loadConfig,
      readAuthority: () => readAuthority(),
    }),
  );
  app.use((req, res, next) => {
    // Simulate a multipart transport losing its ALS frame before the owning request restores it.
    tenantStorage.run({}, () => restoreTenantContextFromReq(req as ServerRequest, res, next));
  });
  app.get('/notebook', async (req, res, next) => {
    try {
      const rows = await Notebook.find({ user: (req as ServerRequest).user?.id })
        .sort({ title: 1 })
        .lean();
      const identities = await Identity.find().lean();
      res.json({
        identityTenant: getTenantId(),
        nativeTenant: getNativeTenantId(),
        rows,
        identities,
      });
    } catch (error) {
      next(error);
    }
  });
  app.post('/notebook', async (req, res, next) => {
    try {
      const note = await Notebook.create({
        id: 'synthetic-new',
        user: (req as ServerRequest).user?.id,
        kind: 'note',
        title: 'New',
        content: 'New note',
        source: { kind: 'manual', reference: 'synthetic' },
        archived: false,
      });
      res.json(note);
    } catch (error) {
      next(error);
    }
  });
  const handlers = createNotebookHandlers(Notebook);
  app.get('/notes', handlers.list);
  app.get('/categories', handlers.categories);
  app.post('/notes', handlers.create);
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(async () => {
  currentPrincipal = { ...principal };
  readAuthority = async () => authorityBytes;
  configUnavailable = false;
  await Notebook.collection.deleteMany({});
  await Identity.collection.deleteMany({});
  const note = {
    user: new mongoose.Types.ObjectId(owner),
    kind: 'note',
    content: 'Original text',
    source: { kind: 'manual', reference: 'synthetic' },
    archived: false,
    categoryPath: ['Quality'],
    history: [],
    __v: 2,
    createdAt: principal.createdAt,
    updatedAt: principal.createdAt,
  };
  await Notebook.collection.insertMany([
    { ...note, id: 'old', title: 'Absent' },
    { ...note, id: 'null', title: 'Null', tenantId: null },
    { ...note, id: 'named', title: 'Named', tenantId: business },
    { ...note, id: 'foreign', title: 'Foreign', tenantId: 'other-business' },
    { ...note, id: 'other', title: 'Other owner', user: new mongoose.Types.ObjectId(other) },
    {
      ...note,
      id: 'other-named',
      title: 'Other named',
      user: new mongoose.Types.ObjectId(other),
      tenantId: business,
    },
  ]);
  await Identity.collection.insertMany([
    { label: 'business identity', tenantId: business },
    { label: 'foreign', tenantId: 'other-business' },
  ]);
});
afterAll(async () => {
  if (server)
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

test('pinned authority restores original Notebook text/category while identity stays named after ALS restoration', async () => {
  const response = await fetch(`${base}/notebook`);
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.identityTenant).toBe(business);
  expect(result.nativeTenant).toBeUndefined();
  expect(result.rows.map((row: { title: string }) => row.title)).toEqual(['Absent']);
  expect(result.rows[0]).toMatchObject({
    content: 'Original text',
    categoryPath: ['Quality'],
    __v: 2,
  });
  expect(result.identities.map((row: { label: string }) => row.label)).toEqual([
    'business identity',
  ]);
});
test('actual Notebook HTTP handlers list original content/categories and create in its original namespace', async () => {
  const response = await fetch(`${base}/notes?kind=note`);
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.items).toHaveLength(1);
  expect(result.items[0]).toMatchObject({
    title: 'Absent',
    categoryPath: ['Quality'],
    content: 'Original text',
  });
  const categories = await fetch(`${base}/categories`);
  expect(categories.status).toBe(200);
  expect(await categories.json()).toEqual({ paths: [['Quality']] });
  const saved = await fetch(`${base}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'New through handler', content: 'Saved original scope' }),
  });
  expect(saved.status).toBe(201);
  const stored = await Notebook.collection.findOne({ title: 'New through handler' });
  expect(stored).not.toBeNull();
  expect(Object.prototype.hasOwnProperty.call(stored, 'tenantId')).toBe(false);
});
test('new content remains tenant-absent; caller body cannot select another scope', async () => {
  const response = await fetch(`${base}/notebook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      tenantId: 'other-business',
      nativeDataScope: { kind: 'tenant', tenantId: business },
    }),
  });
  expect(response.status).toBe(200);
  const stored = await Notebook.collection.findOne({ id: 'synthetic-new' });
  expect(stored).not.toBeNull();
  expect(Object.prototype.hasOwnProperty.call(stored, 'tenantId')).toBe(false);
  expect(stored?.user.toString()).toBe(owner);
});
test('ordinary named principal without recovery entry only reads its named namespace', async () => {
  currentPrincipal = { ...principal, id: other };
  const response = await fetch(`${base}/notebook`);
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result.nativeTenant).toBe(business);
  expect(result.rows.map((row: { title: string }) => row.title)).toEqual(['Other named']);
});
test('invalid pinned binding returns safe 403 without falling back to either content scope', async () => {
  currentPrincipal = { ...principal, idOnTheSource: 'changed-subject' };
  const response = await fetch(`${base}/notebook`);
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({ error: 'NATIVE_NAMESPACE_AUTHORITY_INVALID' });
});
test('configuration outage returns safe 503 even after a previous successful authority resolution', async () => {
  expect((await fetch(`${base}/notebook`)).status).toBe(200);
  configUnavailable = true;
  const response = await fetch(`${base}/notebook`);
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 'NATIVE_NAMESPACE_AUTHORITY_UNAVAILABLE' });
});
test('request binding cannot survive an owner mutation and never matches a named job accidentally', () => {
  const req = { headers: {}, user: { id: owner, tenantId: business } };
  bindNativeDataScope(req, { kind: 'absent' });
  expect(buildTenantContext(req)).toMatchObject({
    tenantId: business,
    nativeDataScope: { kind: 'absent' },
  });
  expect(isNativeGenerationJobOwnedByRequest({ metadata: { userId: owner } }, req)).toBe(true);
  expect(
    isNativeGenerationJobOwnedByRequest({ metadata: { userId: owner, tenantId: business } }, req),
  ).toBe(false);
  expect(
    isNativeGenerationJobOwnedByRequest({ metadata: { userId: owner, tenantId: null } }, req),
  ).toBe(false);
  req.user.id = other;
  expect(() => resolveNativeRequestTenantId(req)).toThrow('NATIVE_NAMESPACE_PRINCIPAL_CHANGED');
});
test('raw tenant mutations cannot be masked by a server tenant override', () => {
  const user: { id: string; tenantId?: string | null } = { id: owner };
  const req = { headers: {}, user, tenantId: business };
  bindNativeDataScope(req, { kind: 'absent' });
  user.tenantId = undefined;
  expect(() => resolveNativeRequestTenantId(req)).toThrow('NATIVE_NAMESPACE_PRINCIPAL_CHANGED');
  user.tenantId = null;
  expect(() => buildTenantContext(req)).toThrow('NATIVE_NAMESPACE_PRINCIPAL_CHANGED');
});
test('file-owner projections use native authority while retaining identity and rejecting another owner', async () => {
  const user = { id: owner, tenantId: business };
  expect(resolveNativeOwnerTenantId(user)).toBe(business);
  await tenantStorage.run(
    { userId: owner, tenantId: business, nativeDataScope: { kind: 'absent' } },
    async () => {
      expect(resolveNativeOwnerTenantId(user)).toBeUndefined();
      expect(getTenantId()).toBe(business);
      expect(() => resolveNativeOwnerTenantId({ ...user, id: other })).toThrow(
        'NATIVE_NAMESPACE_PRINCIPAL_CHANGED',
      );
      expect(() => resolveNativeOwnerTenantId({ ...user, tenantId: 'foreign' })).toThrow(
        'NATIVE_NAMESPACE_PRINCIPAL_CHANGED',
      );
    },
  );
});
test.each(['provider', 'idOnTheSource', 'createdAt'] as const)(
  'principal guard rejects changed %s',
  (field) => {
    const req = { user: { ...principal, createdAt: new Date(principal.createdAt) } };
    const unchanged = nativePrincipalGuard(req);
    if (field === 'createdAt') req.user.createdAt.setTime(0);
    else req.user[field] = 'changed';
    expect(unchanged()).toBe(false);
  },
);
