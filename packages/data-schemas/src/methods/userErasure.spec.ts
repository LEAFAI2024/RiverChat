import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { tenantStorage, getTenantId } from '~/config/tenantContext';
import { createUserErasurePrincipalReader } from './userErasure';
import { createUserModel } from '~/models/user';

let server: MongoMemoryServer;
const read = createUserErasurePrincipalReader(mongoose);
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  createUserModel(mongoose);
}, 60000);
afterEach(async () => {
  await mongoose.models.User.collection.deleteMany({});
});
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

it('reads only the exact target proof and restores the caller scope', async () => {
  const id = new mongoose.Types.ObjectId();
  const createdAt = new Date('2026-10-01T00:00:00.000Z');
  await mongoose.models.User.collection.insertMany([
    {
      _id: id,
      provider: 'leaf',
      createdAt,
      tenantId: 'target',
      idOnTheSource: '51',
      email: 'not-returned@example.test',
    },
    { _id: new mongoose.Types.ObjectId(), provider: 'local', createdAt, tenantId: 'other' },
  ]);
  await tenantStorage.run(
    { tenantId: 'admin', nativeDataScope: { kind: 'tenant', tenantId: 'admin-native' } },
    async () => {
      expect(await read(id.toString())).toEqual({
        id: id.toString(),
        provider: 'leaf',
        createdAt: createdAt.toISOString(),
        tenantId: 'target',
        idOnTheSource: '51',
      });
      expect(getTenantId()).toBe('admin');
    },
  );
});

it('returns a true absent principal and rejects invalid IDs', async () => {
  expect(await read(new mongoose.Types.ObjectId().toString())).toBeNull();
  await expect(read('not-an-id')).rejects.toThrow('USER_ERASURE_PRINCIPAL_INVALID');
});

it.each([
  { provider: 'leaf' },
  { createdAt: new Date() },
  { provider: 'local', createdAt: new Date(), tenantId: '__SYSTEM__' },
])('does not invent missing principal evidence %p', async (fields) => {
  const id = new mongoose.Types.ObjectId();
  await mongoose.models.User.collection.insertOne({ _id: id, ...fields });
  await expect(read(id.toString())).rejects.toThrow('USER_ERASURE_PRINCIPAL_INVALID');
});
