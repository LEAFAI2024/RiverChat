import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, SYSTEM_TENANT_ID, tenantStorage } from '@librechat/data-schemas';
import type { LeafFeatureAuthorizer } from '../leaf/features/permissions';
import { createNotebookTools } from './tools';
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
    const tools = createNotebookTools(owner, 'test-conversation', authorize, 'tenant-a');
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
    const otherOwner = new mongoose.Types.ObjectId().toString();
    const other = createNotebookTools(otherOwner, 'other-chat', authorize, 'tenant-a');
    const otherResult = await tenantStorage.run(
      { tenantId: 'tenant-a', userId: otherOwner },
      async () => JSON.parse(await other[1].invoke({ query: 'report' })),
    );
    expect(otherResult.items).toHaveLength(0);
  });
});
it('does not install tools without authenticated identity and conversation', () => {
  expect(createNotebookTools('', 'test', authorize, 'tenant-a')).toHaveLength(0);
  expect(createNotebookTools(owner, '', authorize, 'tenant-a')).toHaveLength(0);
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
        await createNotebookTools(owner, 'failure-test', authorize, 'tenant-a')[0].invoke({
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
it('saves and searches only the authenticated owner tenantless notes', async () => {
  const model = createModels(mongoose).Notebook;
  const otherOwner = new mongoose.Types.ObjectId().toString();
  await tenantStorage.run({ tenantId: 'tenant-other', userId: owner }, async () => {
    await model.create({
      id: 'tenant-other-note',
      user: owner,
      tenantId: 'tenant-other',
      kind: 'note',
      title: '[Test] Other tenant hidden',
      content: 'Tenantless isolation probe',
      archived: false,
      source: { kind: 'manual', reference: 'test:other-tenant' },
    });
  });
  await tenantStorage.run({ userId: otherOwner }, async () => {
    await model.create({
      id: 'other-owner-note',
      user: otherOwner,
      kind: 'note',
      title: '[Test] Other owner hidden',
      content: 'Tenantless isolation probe',
      archived: false,
      source: { kind: 'manual', reference: 'test:other-owner' },
    });
  });
  const tools = createNotebookTools(owner, 'tenantless-chat', authorize, undefined);
  const { saved, searched } = await tenantStorage.run({ userId: owner }, async () => ({
    saved: JSON.parse(
      await tools[0].invoke({ title: '[Test] Tenantless', content: 'Tenantless isolation probe' }),
    ),
    searched: JSON.parse(await tools[1].invoke({ query: 'Tenantless isolation probe' })),
  }));
  expect(saved.success).toBe(true);
  expect(saved.note.source.reference).toBe('conversation:tenantless-chat');
  expect(searched.items.map((item: { id: string }) => item.id)).toEqual([saved.note.id]);
  const stored = await tenantStorage.run({ userId: owner }, async () =>
    model.findOne({ id: saved.note.id }).exec(),
  );
  expect(stored?.tenantId).toBeUndefined();
});

it('does not search when the authenticated owner differs from the captured chat owner', async () => {
  const model = createModels(mongoose).Notebook;
  const read = jest.spyOn(model, 'find');
  const otherOwner = new mongoose.Types.ObjectId().toString();
  const tools = createNotebookTools(owner, 'owner-mismatch-chat', authorize, 'tenant-a');
  const result = await tenantStorage.run({ tenantId: 'tenant-a', userId: otherOwner }, async () =>
    JSON.parse(await tools[1].invoke({ query: 'report' })),
  );

  expect(result).toMatchObject({
    success: false,
    error: 'NOTEBOOK_OWNER_MISMATCH',
    write_allowed: false,
  });
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
});

it('does not save a note under a different ambient authenticated owner', async () => {
  const model = createModels(mongoose).Notebook;
  const write = jest.spyOn(model, 'create');
  const tools = createNotebookTools(owner, 'owner-bound-write', authorize, 'tenant-a');
  const result = await tenantStorage.run(
    { tenantId: 'tenant-a', userId: new mongoose.Types.ObjectId().toString() },
    async () =>
      JSON.parse(
        await tools[0].invoke({ title: '[Test] Owner bound', content: 'Must not be written.' }),
      ),
  );

  expect(result).toMatchObject({ success: false, write_allowed: false });
  expect(['AUTH_REQUIRED', 'NOTEBOOK_OWNER_MISMATCH']).toContain(result.error);
  expect(write).not.toHaveBeenCalled();
});

it('restores the authenticated request scope for deferred note save and search', async () => {
  const tools = await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () =>
    createNotebookTools(owner, 'deferred-chat', authorize, 'tenant-a'),
  );
  const saved = JSON.parse(
    await tools[0].invoke({ title: '[Test] Deferred note', content: 'Deferred notebook probe' }),
  );
  const found = JSON.parse(await tools[1].invoke({ query: 'Deferred notebook probe' }));

  expect(saved.success).toBe(true);
  expect(found.items.map((item: { id: string }) => item.id)).toContain(saved.note.id);
  const stored = await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () =>
    createModels(mongoose).Notebook.findOne({ id: saved.note.id }).exec(),
  );
  expect(stored?.tenantId).toBe('tenant-a');
});

it('rejects a deferred tool invoked under another tenant before database access', async () => {
  const model = createModels(mongoose).Notebook;
  const read = jest.spyOn(model, 'find');
  const tools = createNotebookTools(owner, 'tenant-mismatch-chat', authorize, 'tenant-a');
  const result = await tenantStorage.run({ tenantId: 'tenant-b', userId: owner }, async () =>
    JSON.parse(await tools[1].invoke({ query: 'report' })),
  );

  expect(result).toMatchObject({
    success: false,
    error: 'NOTEBOOK_TENANT_MISMATCH',
    write_allowed: false,
  });
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
});

it('fails closed for the system tenant before notebook reads or writes', async () => {
  const model = createModels(mongoose).Notebook;
  const read = jest.spyOn(model, 'find');
  const write = jest.spyOn(model, 'create');
  const tools = createNotebookTools(owner, 'system-tenant-chat', authorize, SYSTEM_TENANT_ID);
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
