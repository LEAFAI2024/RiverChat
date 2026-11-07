import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createNotebookModel } from '~/models/notebook';
import { createNotebookMethods } from './notebook';

let server: MongoMemoryServer;
const Notebook = mongoose.models.Notebook ?? createNotebookModel(mongoose);
const methods = createNotebookMethods(mongoose);

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  await Notebook.init();
});

afterEach(async () => {
  await Notebook.deleteMany({});
});

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

it('creates, lists, updates, and deletes notes within the requested user scope', async () => {
  const scope = { userId: new mongoose.Types.ObjectId().toString() };
  const created = await methods.createNotebookNote({
    ...scope,
    input: { title: 'Maintenance', content: 'Check the lift schedule', categoryPath: ['Building'] },
    source: { kind: 'manual', reference: 'test:notebook-method' },
  });

  expect(created).toMatchObject({
    kind: 'note',
    title: 'Maintenance',
    categoryPath: ['Building'],
    revision: 0,
  });
  await expect(
    methods.listNotebookRecords({ ...scope, kind: 'note', state: 'active' }),
  ).resolves.toMatchObject({ records: [expect.objectContaining({ id: created.id })] });
  await expect(
    methods.listNotebookRecords({ userId: new mongoose.Types.ObjectId().toString(), kind: 'note' }),
  ).resolves.toMatchObject({ records: [] });

  const update = await methods.updateNotebookRecord({
    scope,
    id: created.id,
    input: { revision: created.revision, title: 'Maintenance schedule' },
  });
  expect(update).toMatchObject({ status: 'updated', record: { title: 'Maintenance schedule' } });
  if (update.status !== 'updated') {
    throw new Error(`Expected notebook update, received ${update.status}`);
  }

  await expect(
    methods.deleteNotebookRecord({ scope, id: created.id, revision: update.record.revision }),
  ).resolves.toEqual({ status: 'deleted', id: created.id });
});

it('deletes only the selected user and tenant notebook records', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  await Notebook.insertMany([
    {
      id: 'erase-a',
      user: userId,
      kind: 'note',
      title: 'A',
      content: 'A',
      source: { kind: 'manual', reference: 'a' },
      archived: false,
    },
    {
      id: 'erase-b',
      user: userId,
      tenantId: 'tenant-b',
      kind: 'note',
      title: 'B',
      content: 'B',
      source: { kind: 'manual', reference: 'b' },
      archived: false,
    },
    {
      id: 'erase-other-user',
      user: new mongoose.Types.ObjectId(),
      kind: 'note',
      title: 'Other',
      content: 'Other',
      source: { kind: 'manual', reference: 'other' },
      archived: false,
    },
  ]);

  await methods.deleteAllNotebookRecordsForUser({ userId });

  await expect(Notebook.countDocuments({ user: userId })).resolves.toBe(1);
  await expect(Notebook.exists({ id: 'erase-b', tenantId: 'tenant-b' })).resolves.not.toBeNull();
  await expect(Notebook.exists({ id: 'erase-other-user' })).resolves.not.toBeNull();
});
