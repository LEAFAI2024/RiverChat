import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createNotebookModels,
  SYSTEM_TENANT_ID,
  tenantStorage,
  getTenantId,
  getNativeDataScope,
  runAsSystem,
} from '@librechat/data-schemas';
import type { LeafFeatureAuthorizer } from '../leaf/features/permissions';
import { createNotebookTools } from './tools';
import { generateDailyLog } from './daily';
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
  const models = createNotebookModels(mongoose);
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
  const model = createNotebookModels(mongoose).Notebook;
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
  const model = createNotebookModels(mongoose).Notebook;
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
  const model = createNotebookModels(mongoose).Notebook;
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
  const model = createNotebookModels(mongoose).Notebook;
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
    createNotebookModels(mongoose).Notebook.findOne({ id: saved.note.id }).exec(),
  );
  expect(stored?.tenantId).toBe('tenant-a');
});

it('rejects a deferred tool invoked under another tenant before database access', async () => {
  const model = createNotebookModels(mongoose).Notebook;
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
  const model = createNotebookModels(mongoose).Notebook;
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

it('searches only verified owned Daily Logs and stops using a revoked source', async () => {
  const models = createNotebookModels(mongoose);
  await models.Notebook.createIndexes();
  const recordedAt = new Date('2020-01-15T03:00:00Z');
  const note = await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () =>
    new models.Notebook({
      id: 'daily-search-source',
      user: owner,
      tenantId: 'tenant-a',
      kind: 'note',
      title: 'Verified daily source',
      content: 'The lobby report needs a review.',
      archived: false,
      source: { kind: 'manual', reference: 'test:daily-search-source' },
      createdAt: recordedAt,
      updatedAt: recordedAt,
    }).save({ timestamps: false }),
  );
  const generated = await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () =>
    generateDailyLog(
      { ownerId: owner, day: '2020-01-15', timezone: 'UTC' },
      models,
      new Date('2020-01-16T00:00:00Z'),
    ),
  );
  expect(generated.status).toBe('created');
  const currentNoteAt = new Date('2020-01-16T03:00:00Z');
  await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () =>
    new models.Notebook({
      id: 'daily-search-current-source',
      user: owner,
      tenantId: 'tenant-a',
      kind: 'note',
      title: 'Current daily source',
      content: 'The lobby report remains pending.',
      archived: false,
      source: { kind: 'manual', reference: 'test:daily-search-current-source' },
      createdAt: currentNoteAt,
      updatedAt: currentNoteAt,
    }).save({ timestamps: false }),
  );
  const current = await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () =>
    generateDailyLog(
      { ownerId: owner, day: '2020-01-16', timezone: 'UTC' },
      models,
      new Date('2020-01-17T00:00:00Z'),
    ),
  );
  expect(current.status).toBe('created');
  await models.Notebook.updateOne(
    { id: generated.status === 'created' ? generated.item.id : '' },
    {
      $push: {
        history: {
          title: 'Old content',
          content: 'x'.repeat(50_000),
          archived: false,
          revision: 0,
          changedAt: new Date(),
        },
      },
    },
  );
  const find = jest.spyOn(models.Notebook, 'find');
  const tools = createNotebookTools(owner, 'daily-search-chat', authorize, 'tenant-a', models);
  const found = await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () =>
    JSON.parse(await tools[2].invoke({ query: 'lobby report' })),
  );
  expect(found.success).toBe(true);
  expect(found.items).toHaveLength(2);
  expect(found.items[0].kind).toBe('daily_log');
  expect(found.items[0].excerpt).toContain('lobby report remains pending');
  expect(found.items.map((item: { id: string }) => item.id)).toContain(
    current.status === 'created' ? current.item.id : '',
  );
  expect(found.items[0].source).toBeUndefined();
  const projection = find.mock.results[0].value.projection();
  expect(projection).toMatchObject({
    id: 1,
    kind: 1,
    title: 1,
    content: 1,
    source: 1,
    createdAt: 1,
  });
  expect(projection.history).toBeUndefined();
  const otherTenant = createNotebookTools(
    owner,
    'other-tenant-daily',
    authorize,
    'tenant-b',
    models,
  );
  const tenantResult = await tenantStorage.run({ tenantId: 'tenant-b', userId: owner }, async () =>
    JSON.parse(await otherTenant[2].invoke({ query: 'lobby report' })),
  );
  expect(tenantResult).toMatchObject({ success: true, items: [] });
  const otherOwner = new mongoose.Types.ObjectId().toString();
  const other = createNotebookTools(otherOwner, 'other-daily-chat', authorize, 'tenant-a', models);
  const otherResult = await tenantStorage.run(
    { tenantId: 'tenant-a', userId: otherOwner },
    async () => JSON.parse(await other[2].invoke({ query: 'lobby report' })),
  );
  expect(otherResult).toMatchObject({ success: true, items: [] });
  await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () => {
    note.archived = true;
    await note.save();
  });
  const revoked = await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () =>
    JSON.parse(await tools[2].invoke({ query: 'lobby report' })),
  );
  expect(revoked).toMatchObject({
    success: true,
    items: [expect.objectContaining({ id: current.status === 'created' ? current.item.id : '' })],
  });
  expect(JSON.stringify(revoked)).not.toContain('lobby report needs a review');
});

it('does not search Daily Logs without injected source models or the captured owner scope', async () => {
  const unavailable = createNotebookTools(owner, 'daily-unavailable', authorize, 'tenant-a');
  const absent = await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () =>
    JSON.parse(await unavailable[2].invoke({ query: 'report' })),
  );
  expect(absent).toEqual({ success: false, error: 'DAILY_LOG_SEARCH_UNAVAILABLE' });

  const models = createNotebookModels(mongoose);
  const read = jest.spyOn(models.Notebook, 'find');
  const otherOwner = new mongoose.Types.ObjectId().toString();
  const tools = createNotebookTools(owner, 'daily-owner-mismatch', authorize, 'tenant-a', models);
  const denied = await tenantStorage.run({ tenantId: 'tenant-a', userId: otherOwner }, async () =>
    JSON.parse(await tools[2].invoke({ query: 'report' })),
  );
  expect(denied).toMatchObject({ success: false, error: 'NOTEBOOK_OWNER_MISMATCH' });
  expect(read).not.toHaveBeenCalled();
});

it('rejects system tenants and denied Notebook reads before Daily Log database access', async () => {
  const models = createNotebookModels(mongoose);
  const read = jest.spyOn(models.Notebook, 'find');
  const tools = createNotebookTools(owner, 'daily-denied', authorize, SYSTEM_TENANT_ID, models);
  const system = await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID, userId: owner }, async () =>
    JSON.parse(await tools[2].invoke({ query: 'report' })),
  );
  expect(system).toMatchObject({ success: false });
  const deny: LeafFeatureAuthorizer = async () => {
    throw new Error('denied by test');
  };
  const denied = createNotebookTools(owner, 'daily-no-read', deny, 'tenant-a', models);
  const result = await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () =>
    JSON.parse(await denied[2].invoke({ query: 'report' })),
  );
  expect(result).toEqual({ success: false, error: 'DAILY_LOG_READ_FAILED' });
  expect(read).not.toHaveBeenCalled();
});

it('does not reveal database diagnostics on Daily Log search failure', async () => {
  const models = createNotebookModels(mongoose);
  jest.spyOn(models.Notebook, 'find').mockImplementationOnce(() => {
    throw new Error('secret database payload');
  });
  const tools = createNotebookTools(owner, 'daily-db-failure', authorize, 'tenant-a', models);
  const result = await tenantStorage.run({ tenantId: 'tenant-a', userId: owner }, async () =>
    JSON.parse(await tools[2].invoke({ query: 'report' })),
  );
  expect(result).toEqual({ success: false, error: 'DAILY_LOG_READ_FAILED' });
  expect(JSON.stringify(result)).not.toContain('secret');
});

it('searches bounded Daily Log pages without missing matches after a cursor', async () => {
  const models = createNotebookModels(mongoose);
  await models.Notebook.createIndexes();
  const pagingOwner = new mongoose.Types.ObjectId().toString();
  for (let index = 1; index <= 12; index++) {
    const day = `2020-02-${String(index).padStart(2, '0')}`;
    const recordedAt = new Date(`${day}T03:00:00Z`);
    await tenantStorage.run({ tenantId: 'tenant-a', userId: pagingOwner }, async () => {
      await new models.Notebook({
        id: `daily-page-source-${index}`,
        user: pagingOwner,
        tenantId: 'tenant-a',
        kind: 'note',
        title: 'Paging source',
        content: `Paging marker ${index}`,
        archived: false,
        source: { kind: 'manual', reference: `test:paging-${index}` },
        createdAt: recordedAt,
        updatedAt: recordedAt,
      }).save({ timestamps: false });
      await generateDailyLog(
        { ownerId: pagingOwner, day, timezone: 'UTC' },
        models,
        new Date(`${day}T23:00:00Z`),
      );
    });
  }
  const tool = createNotebookTools(
    pagingOwner,
    'daily-paged-search',
    authorize,
    'tenant-a',
    models,
    10,
  )[2];
  const first = await tenantStorage.run({ tenantId: 'tenant-a', userId: pagingOwner }, async () =>
    JSON.parse(await tool.invoke({ query: 'Paging marker' })),
  );
  expect(first.items).toHaveLength(10);
  expect(first.nextCursor).toMatch(/^[a-f0-9]{24}$/);
  const second = await tenantStorage.run({ tenantId: 'tenant-a', userId: pagingOwner }, async () =>
    JSON.parse(await tool.invoke({ query: 'Paging marker', cursor: first.nextCursor })),
  );
  expect(second.items).toHaveLength(2);
  expect(second.nextCursor).toBeUndefined();
  expect(
    new Set([...first.items, ...second.items].map((item: { id: string }) => item.id)).size,
  ).toBe(12);
});

it('captures trusted native absence for deferred SDK save/search while retaining named identity authorization', async () => {
  const models = createNotebookModels(mongoose);
  const user = new mongoose.Types.ObjectId().toString();
  const checkIdentity: LeafFeatureAuthorizer = async () => {
    expect(getTenantId()).toBe('identity-a');
    expect(getNativeDataScope()).toEqual({ kind: 'absent' });
  };
  await runAsSystem(async () =>
    models.Notebook.create({
      id: 'synthetic-hidden-named',
      user,
      tenantId: 'identity-a',
      kind: 'note',
      title: 'Named hidden',
      content: 'Native deferred fixture',
      archived: false,
      source: { kind: 'manual', reference: 'synthetic:named' },
    }),
  );
  const tools = await tenantStorage.run(
    { userId: user, tenantId: 'identity-a', nativeDataScope: { kind: 'absent' } },
    async () => createNotebookTools(user, 'native-deferred', checkIdentity, 'identity-a', models),
  );
  const saved = JSON.parse(
    await tools[0].invoke({ title: 'Original native text', content: 'Native deferred fixture' }),
  );
  expect(saved.success).toBe(true);
  const found = JSON.parse(await tools[1].invoke({ query: 'Native deferred fixture' }));
  expect(found.items.map((row: { id: string }) => row.id)).toEqual([saved.note.id]);
  const stored = await runAsSystem(async () =>
    models.Notebook.collection.findOne({ id: saved.note.id }),
  );
  if (!stored) throw new Error('SYNTHETIC_MISSING');
  expect(Object.prototype.hasOwnProperty.call(stored, 'tenantId')).toBe(false);
});

it('does not confuse explicit native absence with a missing identity tenant or another ambient native namespace', async () => {
  const user = new mongoose.Types.ObjectId().toString();
  const models = createNotebookModels(mongoose);
  const check = jest.fn(async () => undefined);
  const tools = await tenantStorage.run(
    { userId: user, tenantId: 'identity-a', nativeDataScope: { kind: 'absent' } },
    async () => createNotebookTools(user, 'scope-conflict', check, 'identity-a', models),
  );
  for (const context of [
    { userId: user, nativeDataScope: { kind: 'absent' as const } },
    {
      userId: user,
      tenantId: 'identity-a',
      nativeDataScope: { kind: 'tenant' as const, tenantId: 'foreign-b' },
    },
  ]) {
    const result = await tenantStorage.run(context, async () =>
      JSON.parse(await tools[1].invoke({ query: 'must not read' })),
    );
    expect(result).toMatchObject({ success: false, error: 'NOTEBOOK_TENANT_MISMATCH' });
  }
  expect(check).not.toHaveBeenCalled();
});

it('a different captured owner cannot lend its native authority to a later matching invocation', async () => {
  const user = new mongoose.Types.ObjectId().toString();
  const models = createNotebookModels(mongoose);
  const originalContext = {
    userId: new mongoose.Types.ObjectId().toString(),
    tenantId: 'identity-a',
    nativeDataScope: { kind: 'absent' as const },
  };
  const tools = await tenantStorage.run(originalContext, async () =>
    createNotebookTools(user, 'bad-capture', authorize, 'identity-a', models),
  );
  originalContext.userId = user;
  const result = await tenantStorage.run(
    { userId: user, tenantId: 'identity-a', nativeDataScope: { kind: 'absent' } },
    async () =>
      JSON.parse(
        await tools[0].invoke({ title: 'Never written', content: 'Synthetic denied write' }),
      ),
  );
  expect(result).toMatchObject({ success: false, error: 'NOTEBOOK_OWNER_MISMATCH' });
  expect(await runAsSystem(async () => models.Notebook.countDocuments({ user }))).toBe(0);
});

it('deferred native Daily Log search verifies real original sources without switching identity namespace', async () => {
  const models = createNotebookModels(mongoose);
  await models.Notebook.createIndexes();
  const user = new mongoose.Types.ObjectId().toString();
  const context = {
    userId: user,
    tenantId: 'identity-a',
    nativeDataScope: { kind: 'absent' as const },
  };
  await tenantStorage.run(context, async () =>
    new models.Notebook({
      id: 'synthetic-native-daily-source',
      user,
      kind: 'note',
      title: 'Original source',
      content: 'Native daily search marker',
      archived: false,
      source: { kind: 'manual', reference: 'synthetic:native-daily' },
      createdAt: new Date('2020-01-15T03:00:00Z'),
      updatedAt: new Date('2020-01-15T03:00:00Z'),
    }).save({ timestamps: false }),
  );
  const generated = await tenantStorage.run(context, async () =>
    generateDailyLog(
      { ownerId: user, day: '2020-01-15', timezone: 'UTC' },
      models,
      new Date('2020-01-16T00:00:00Z'),
    ),
  );
  expect(generated.status).toBe('created');
  const tools = await tenantStorage.run(context, async () =>
    createNotebookTools(user, 'native-daily', authorize, 'identity-a', models),
  );
  const found = JSON.parse(await tools[2].invoke({ query: 'Native daily search marker' }));
  expect(found.success).toBe(true);
  expect(found.items).toHaveLength(1);
  expect(found.items[0].kind).toBe('daily_log');
});
