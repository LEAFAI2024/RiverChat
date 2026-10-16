import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, SYSTEM_TENANT_ID, tenantStorage } from '@librechat/data-schemas';
import { createNotebookTools } from './tools';
import type { LeafFeatureAuthorizer } from '../leaf/features/permissions';
const authorize: LeafFeatureAuthorizer = async () => undefined;
let mongo: MongoMemoryServer;
const owner = new mongoose.Types.ObjectId().toString();
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri(), { autoIndex: false });
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
afterEach(() => jest.restoreAllMocks());
it('uses real tool invocation to save and find the owner note', async () => {
  const models = createModels(mongoose);
  await tenantStorage.run({ tenantId: 'tenant-b', userId: owner }, async () =>
    models.Notebook.create({
      id: 'other-tenant-note',
      user: owner,
      tenantId: 'tenant-b',
      kind: 'note',
      title: '[Test] Other tenant note',
      content: 'Request the report tomorrow.',
      archived: false,
      source: { kind: 'manual', reference: 'test:other-tenant' },
    }),
  );
  await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () => {
    const tools = createNotebookTools(owner, 'test-conversation', authorize);
    const saved = JSON.parse(
      await tools[0].invoke({ title: '[Test] Chat note', content: 'Request the report tomorrow.' }),
    );
    expect(saved.success).toBe(true);
    expect(saved.note.source.reference).toBe('conversation:test-conversation');
    expect((await models.Notebook.findOne({ id: saved.note.id }).exec())?.tenantId).toBe(
      'tenant-a',
    );
    expect(await models.Notebook.countDocuments({ user: owner })).toBe(1);
    const found = JSON.parse(await tools[1].invoke({ query: 'report' }));
    expect(found.items.map((item: { id: string }) => item.id)).toEqual([saved.note.id]);
    const other = createNotebookTools(
      new mongoose.Types.ObjectId().toString(),
      'other-chat',
      authorize,
    );
    expect(JSON.parse(await other[1].invoke({ query: 'report' })).items).toHaveLength(0);
  });
});
it('does not install tools without authenticated identity and conversation', () => {
  expect(createNotebookTools('', 'test')).toHaveLength(0);
  expect(createNotebookTools(owner, '')).toHaveLength(0);
});
it('does not claim a saved note when the database write fails', async () => {
  const model = createModels(mongoose).Notebook;
  const before = await model.countDocuments({ user: owner });
  const failure = jest
    .spyOn(model, 'create')
    .mockRejectedValueOnce(new Error('Test database write failure'));
  try {
    const result = await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () =>
      JSON.parse(
        await createNotebookTools(owner, 'failure-test', authorize)[0].invoke({
          title: '[Test] Failed write',
          content: 'This must not be recorded.',
        }),
      ),
    );
    expect(result).toEqual({ success: false, error: 'NOTE_WRITE_FAILED' });
    expect(await model.countDocuments({ user: owner })).toBe(before);
  } finally {
    failure.mockRestore();
  }
});
it('fails closed without a tenant before notebook reads or writes', async () => {
  const model = createModels(mongoose).Notebook;
  const read = jest.spyOn(model, 'find');
  const write = jest.spyOn(model, 'create');
  const before = await model.countDocuments({ user: owner });
  const tools = createNotebookTools(owner, 'tenantless-chat', authorize);
  const saved = JSON.parse(
    await tools[0].invoke({ title: '[Test] Tenantless', content: 'Must not be written.' }),
  );
  const searched = JSON.parse(await tools[1].invoke({ query: 'report' }));
  expect(saved).toMatchObject({
    success: false,
    error: 'NOTEBOOK_TENANT_REQUIRED',
    write_allowed: false,
  });
  expect(searched).toMatchObject({
    success: false,
    error: 'NOTEBOOK_TENANT_REQUIRED',
    write_allowed: false,
  });
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  read.mockRestore();
  write.mockRestore();
  expect(await model.countDocuments({ user: owner })).toBe(before);
});

it('fails closed for the system tenant before notebook reads or writes', async () => {
  const model = createModels(mongoose).Notebook;
  const read = jest.spyOn(model, 'find');
  const write = jest.spyOn(model, 'create');
  const tools = createNotebookTools(owner, 'system-tenant-chat', authorize);
  const results = await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID, userId: owner }, async () =>
    Promise.all([
      tools[0].invoke({ title: '[Test] System tenant', content: 'Must not be written.' }),
      tools[1].invoke({ query: 'report' }),
    ]),
  );
  expect(JSON.parse(results[0])).toMatchObject({
    success: false,
    error: 'NOTEBOOK_TENANT_REQUIRED',
    write_allowed: false,
  });
  expect(JSON.parse(results[1])).toMatchObject({
    success: false,
    error: 'NOTEBOOK_TENANT_REQUIRED',
    write_allowed: false,
  });
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  read.mockRestore();
  write.mockRestore();
});
