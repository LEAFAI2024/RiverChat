import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { tenantStorage, runAsSystem } from '../config/tenantContext';
import { createNotebookDailyOwnerMethods } from './notebookOwners';
import { createUserModel } from '../models/user';

let server: MongoMemoryServer;
const User = createUserModel(mongoose);
const methods = createNotebookDailyOwnerMethods(mongoose);
const date = new Date('2020-01-01T00:00:00.000Z');
const ids = Array.from({ length: 7 }, () => new mongoose.Types.ObjectId()).sort((a, b) =>
  a.toString().localeCompare(b.toString()),
);
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri(), { autoIndex: false });
});
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});
beforeEach(async () => {
  await runAsSystem(async () => {
    await User.deleteMany({});
    await User.collection.insertMany([
      {
        _id: ids[0],
        role: 'EDITOR',
        tenantId: 'identity-a',
        provider: 'leaf',
        idOnTheSource: 'synthetic-a',
        createdAt: date,
      },
      {
        _id: ids[1],
        role: 'EDITOR',
        provider: 'leaf',
        idOnTheSource: 'synthetic-absent',
        createdAt: date,
      },
      {
        _id: ids[2],
        role: 'EDITOR',
        tenantId: null,
        provider: 'leaf',
        idOnTheSource: 'synthetic-null',
        createdAt: date,
      },
      { _id: ids[3], role: 'EDITOR', tenantId: '__SYSTEM__' },
      { _id: ids[4], role: 'EDITOR', expiresAt: new Date(0) },
      { _id: ids[5], role: 'EDITOR', agentTriggerDeletionStartedAt: date },
      { _id: ids[6], role: '' },
    ]);
  });
});

test('projects the already-loaded principal fields and preserves raw tenant presence including null', async () => {
  const owners = await runAsSystem(async () => methods.listNotebookDailyOwners(undefined, 10));
  expect(owners).toHaveLength(3);
  expect(owners[0]).toEqual({
    id: ids[0].toString(),
    role: 'EDITOR',
    tenantId: 'identity-a',
    provider: 'leaf',
    idOnTheSource: 'synthetic-a',
    createdAt: date,
  });
  expect(Object.prototype.hasOwnProperty.call(owners[1], 'tenantId')).toBe(false);
  expect(owners[1]).toMatchObject({
    provider: 'leaf',
    idOnTheSource: 'synthetic-absent',
    createdAt: date,
  });
  expect(Object.prototype.hasOwnProperty.call(owners[2], 'tenantId')).toBe(true);
  expect(owners[2].tenantId).toBeNull();
});

test('pagination uses the exact persisted id and excludes inactive/system/deleting users', async () => {
  const first = await runAsSystem(async () => methods.listNotebookDailyOwners(undefined, 2));
  const second = await runAsSystem(async () => methods.listNotebookDailyOwners(first[1].id, 2));
  expect(first.map((row) => row.id)).toEqual([ids[0].toString(), ids[1].toString()]);
  expect(second.map((row) => row.id)).toEqual([ids[2].toString()]);
});

test('owner enumeration requires an explicit system operation and validates the paging inputs', async () => {
  await expect(methods.listNotebookDailyOwners(undefined, 10)).rejects.toThrow(
    'NOTEBOOK_DAILY_OWNERS_SYSTEM_REQUIRED',
  );
  await tenantStorage.run({ tenantId: 'identity-a' }, async () =>
    expect(methods.listNotebookDailyOwners(undefined, 10)).rejects.toThrow(
      'NOTEBOOK_DAILY_OWNERS_SYSTEM_REQUIRED',
    ),
  );
  for (const limit of [0, -1, 1.5, NaN])
    await runAsSystem(async () =>
      expect(methods.listNotebookDailyOwners(undefined, limit)).rejects.toThrow(
        'NOTEBOOK_DAILY_OWNERS_QUERY_INVALID',
      ),
    );
  await runAsSystem(async () =>
    expect(methods.listNotebookDailyOwners('not-an-id', 1)).rejects.toThrow(
      'NOTEBOOK_DAILY_OWNERS_QUERY_INVALID',
    ),
  );
});

test('database failures propagate instead of fabricating an empty owner page', async () => {
  const spy = jest.spyOn(User, 'find').mockImplementationOnce(() => {
    throw new Error('synthetic database unavailable');
  });
  try {
    await runAsSystem(async () =>
      expect(methods.listNotebookDailyOwners(undefined, 10)).rejects.toThrow(
        'synthetic database unavailable',
      ),
    );
  } finally {
    spy.mockRestore();
  }
});
