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
