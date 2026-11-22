import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import mongoose, { Schema } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NOTEBOOK_DAILY_SELECTION, notebookDailyProvenanceSchema } from 'librechat-data-provider';
import type { NativeDataScope } from '~/config/tenantContext';
import { tenantStorage, runAsSystem, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import { applyTenantIsolation, getTenantDomain } from './tenantIsolation';
import { tenantSafeBulkWrite } from '~/utils/tenantBulkWrite';
import { createNotebookMethods } from '~/methods/notebook';
import { resetTenantStrictCache } from '~/tenant/policy';
import { createNotebookModel } from '~/models/notebook';
import { createUserModel } from '~/models/user';

let mongo: MongoMemoryServer;
const db = mongoose;
const nativeSchema = new Schema(
  { user: String, name: String, tenantId: String, value: Number },
  { strict: true },
);
applyTenantIsolation(nativeSchema, 'native');
const Content = db.model('NativeContent', nativeSchema);
const User = createUserModel(db);
const Notebook = createNotebookModel(db);
const notebooks = createNotebookMethods(db);
const owner = 'synthetic-owner';
const other = 'synthetic-other';
const absent: NativeDataScope = { kind: 'absent' };
const scoped = <T>(scope: NativeDataScope | undefined, fn: () => Promise<T>): Promise<T> =>
  tenantStorage.run({ tenantId: 'identity-a', userId: owner, nativeDataScope: scope }, fn);
const labels = async () =>
  (await Content.find({ user: owner }).sort({ name: 1 }).lean()).map((row) => row.name);
let pid: number | undefined;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  pid = mongo.instanceInfo?.instance.mongodProcess?.pid;
  await db.connect(mongo.getUri());
});
beforeEach(async () => {
  delete process.env.TENANT_ISOLATION_STRICT;
  resetTenantStrictCache();
  await runAsSystem(async () => {
    await Content.deleteMany({});
    await User.deleteMany({});
    await Notebook.deleteMany({});
    await Content.collection.insertMany([
      { user: owner, name: 'absent', value: 1 },
      { user: owner, name: 'null', tenantId: null, value: 2 },
      { user: owner, name: 'named-a', tenantId: 'identity-a', value: 3 },
      { user: owner, name: 'named-b', tenantId: 'foreign-b', value: 4 },
      { user: other, name: 'other-absent', value: 5 },
    ]);
  });
});
afterAll(async () => {
  await db.disconnect();
  await mongo.stop();
  delete process.env.TENANT_ISOLATION_STRICT;
  resetTenantStrictCache();
  if (process.env.NATIVE_SCOPE_CLEANUP_RECEIPT)
    writeFileSync(
      process.env.NATIVE_SCOPE_CLEANUP_RECEIPT,
      JSON.stringify({ pid, stopCompleted: true, browserCreated: false, syntheticOnly: true }),
    );
});

test('same owner absent/null/two named scopes never mix on reads, counts, distinct and aggregate', async () => {
  await scoped(absent, async () => {
    expect(await labels()).toEqual(['absent']);
    expect(await Content.countDocuments({ user: owner })).toBe(1);
    expect(await Content.distinct('name', { user: owner })).toEqual(['absent']);
    expect(
      await Content.aggregate([{ $match: { user: owner } }, { $project: { _id: 0, name: 1 } }]),
    ).toEqual([{ name: 'absent' }]);
    expect(await Content.findOne({ user: owner, tenantId: 'foreign-b' })).toBeNull();
    expect(await Content.findOne({ user: owner, name: 'null', tenantId: null })).toBeNull();
  });
});

test('default native model without explicit authority keeps the old named behavior', async () => {
  expect(getTenantDomain(Content.schema)).toBe('native');
  expect(getTenantDomain(User.schema)).toBe('identity');
  await scoped(undefined, async () => expect(await labels()).toEqual(['named-a']));
  await scoped({ kind: 'tenant', tenantId: 'foreign-b' }, async () =>
    expect(await labels()).toEqual(['named-b']),
  );
});

test('updateMany/findOneAndUpdate/deleteMany touch only exact absent with original owner filters', async () => {
  await scoped(absent, async () => {
    expect((await Content.updateMany({ user: owner }, { $set: { value: 10 } })).modifiedCount).toBe(
      1,
    );
    expect(
      (await Content.findOneAndUpdate({ user: owner }, { $set: { value: 11 } }, { new: true }))
        ?.name,
    ).toBe('absent');
    expect((await Content.deleteMany({ user: owner })).deletedCount).toBe(1);
  });
  expect(
    await runAsSystem(async () => Content.countDocuments({ value: { $in: [2, 3, 4, 5] } })),
  ).toBe(4);
});

test('absent create/insertMany/upsert/replacement never stamp the identity tenant', async () => {
  await scoped(absent, async () => {
    await Content.create({ user: owner, name: 'created' });
    await Content.insertMany([{ user: owner, name: 'inserted' }]);
    await Content.updateOne(
      { user: owner, name: 'upserted' },
      { $set: { value: 9 } },
      { upsert: true },
    );
    await Content.replaceOne(
      { user: owner, name: 'created' },
      { user: owner, name: 'replacement' },
    );
  });
  const rows = await runAsSystem(async () =>
    Content.collection.find({ name: { $in: ['replacement', 'inserted', 'upserted'] } }).toArray(),
  );
  expect(rows).toHaveLength(3);
  for (const row of rows) expect(Object.prototype.hasOwnProperty.call(row, 'tenantId')).toBe(false);
});

test.each([
  { tenantId: 'foreign-b' },
  { tenantId: null },
  { tenantId: { $eq: 'foreign-b' } },
  { $and: [{ tenantId: 'foreign-b' }] },
  { 'tenantId.child': 'foreign-b' },
])(
  'absent query upsert rejects namespace-bearing caller filters %j before insertion',
  async (filter) => {
    await scoped(absent, async () => {
      const predicate = { user: owner, name: 'unsafe-upsert', ...filter };
      for (const query of [
        Content.updateOne(predicate, { $set: { value: 99 } }, { upsert: true }),
        Content.updateMany(predicate, { $set: { value: 99 } }, { upsert: true }),
        Content.findOneAndUpdate(predicate, { $set: { value: 99 } }, { upsert: true }),
      ]) {
        await expect(query).rejects.toThrow('NATIVE_UPSERT_TENANT_FILTER_FORBIDDEN');
      }
    });
    expect(await Content.collection.countDocuments({ name: 'unsafe-upsert' })).toBe(0);
  },
);

test.each(['updateOne', 'updateMany', 'replaceOne'] as const)(
  'absent bulk %s upsert rejects an unsafe tail before dispatching any earlier operation',
  async (operation) => {
    const bulk = jest.spyOn(Content, 'bulkWrite');
    const filter = { user: owner, name: 'unsafe-bulk', $and: [{ tenantId: null }] };
    const tail = (() => {
      if (operation === 'replaceOne') {
        return {
          replaceOne: { filter, replacement: { user: owner, name: 'unsafe-bulk' }, upsert: true },
        };
      }
      if (operation === 'updateOne') {
        return { updateOne: { filter, update: { $set: { value: 99 } }, upsert: true } };
      }
      return { updateMany: { filter, update: { $set: { value: 99 } }, upsert: true } };
    })();
    try {
      await scoped(absent, async () => {
        await expect(
          tenantSafeBulkWrite(
            Content,
            [{ insertOne: { document: { user: owner, name: 'must-not-dispatch' } } }, tail],
            { ordered: false },
          ),
        ).rejects.toThrow('NATIVE_UPSERT_TENANT_FILTER_FORBIDDEN');
      });
      expect(bulk).not.toHaveBeenCalled();
      expect(
        await Content.collection.countDocuments({
          name: { $in: ['must-not-dispatch', 'unsafe-bulk'] },
        }),
      ).toBe(0);
    } finally {
      bulk.mockRestore();
    }
  },
);

test('bulk upsert filter validation runs before a no-op update can be discarded', async () => {
  const bulk = jest.spyOn(Content, 'bulkWrite');
  try {
    await scoped(absent, async () => {
      await expect(
        tenantSafeBulkWrite(
          Content,
          [
            { insertOne: { document: { user: owner, name: 'must-not-dispatch' } } },
            {
              updateOne: {
                filter: { user: owner, tenantId: 'foreign-b' },
                update: { $set: { tenantId: undefined } },
                upsert: true,
              },
            },
          ],
          { ordered: false },
        ),
      ).rejects.toThrow('NATIVE_UPSERT_TENANT_FILTER_FORBIDDEN');
    });
    expect(bulk).not.toHaveBeenCalled();
    expect(await Content.collection.countDocuments({ name: 'must-not-dispatch' })).toBe(0);
  } finally {
    bulk.mockRestore();
  }
});

test('absent upsert allows missing-field predicates and preserves every owner condition', async () => {
  const filter = {
    $and: [{ user: owner }, { name: 'safe-upsert' }, { tenantId: { $exists: false } }],
  };
  const original = structuredClone(filter);
  await scoped(absent, async () => {
    await Content.updateOne(filter, { $set: { value: 33 } }, { upsert: true });
    await tenantSafeBulkWrite(Content, [
      {
        updateOne: {
          filter: {
            $and: [{ user: owner }, { name: 'bulk-safe-upsert' }, { tenantId: { $exists: false } }],
          },
          update: { $set: { value: 34 } },
          upsert: true,
        },
      },
    ]);
  });
  expect(filter).toEqual(original);
  const rows = await Content.collection.find({ value: { $in: [33, 34] } }).toArray();
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.user).toBe(owner);
    expect(Object.prototype.hasOwnProperty.call(row, 'tenantId')).toBe(false);
  }
});

test('an absent non-upsert update keeps existing null-filter matching semantics without changing namespace', async () => {
  await scoped(absent, async () => {
    expect(
      (
        await Content.updateOne(
          { user: owner, name: 'absent', tenantId: null },
          { $set: { value: 35 } },
          { upsert: false },
        )
      ).modifiedCount,
    ).toBe(1);
  });
  const row = await Content.collection.findOne({ name: 'absent' });
  expect(row?.value).toBe(35);
  expect(Object.prototype.hasOwnProperty.call(row, 'tenantId')).toBe(false);
});

test.each([null, '', 'identity-a', 'foreign-b'])(
  'absent create and replacement reject a supplied tenant %s',
  async (tenantId) => {
    await scoped(absent, async () => {
      await expect(Content.create({ user: owner, name: 'forbidden', tenantId })).rejects.toThrow(
        'NATIVE_TENANT_MUTATION_FORBIDDEN',
      );
      await expect(
        Content.replaceOne(
          { user: owner, name: 'absent' },
          { user: owner, name: 'forbidden', tenantId },
        ),
      ).rejects.toThrow('NATIVE_TENANT_MUTATION_FORBIDDEN');
    });
    expect(await runAsSystem(async () => Content.countDocuments({ name: 'forbidden' }))).toBe(0);
  },
);

test.each([
  { $set: { tenantId: 'foreign-b' } },
  { $set: { tenantId: null } },
  { $unset: { tenantId: '' } },
  { $rename: { name: 'tenantId' } },
  { $inc: { tenantId: 1 } },
  { $set: { 'tenantId.nested': 'bad' } },
])('absent query and bulk reject tenant mutation operators %j', async (update) => {
  await scoped(absent, async () => {
    await expect(Content.updateOne({ user: owner }, update)).rejects.toThrow(
      'NATIVE_TENANT_MUTATION_FORBIDDEN',
    );
    await expect(
      tenantSafeBulkWrite(Content, [{ updateOne: { filter: { user: owner }, update } }]),
    ).rejects.toThrow('NATIVE_TENANT_MUTATION_FORBIDDEN');
  });
});

test('absent pipeline updates fail closed rather than bypassing mutation checks', async () => {
  await scoped(absent, async () => {
    await expect(
      Content.updateOne({ user: owner }, [{ $set: { tenantId: 'foreign-b' } }]),
    ).rejects.toThrow('NATIVE_TENANT_MUTATION_FORBIDDEN');
  });
});

test('save of owned absent content stays absent; hydrated foreign or null content cannot be saved', async () => {
  const rows = await runAsSystem(async () => Content.find({ user: owner }));
  await scoped(absent, async () => {
    const own = await Content.findOne({ user: owner, name: 'absent' });
    if (!own) throw new Error('SYNTHETIC_MISSING');
    own.value = 12;
    await own.save();
    for (const row of rows.filter((row) => row.name !== 'absent')) {
      row.value = 99;
      await expect(row.save()).rejects.toThrow('NATIVE_TENANT_MUTATION_FORBIDDEN');
    }
  });
  expect(await runAsSystem(async () => Content.countDocuments({ value: 99 }))).toBe(0);
});

test('clearing a hydrated foreign tenant cannot claim its existing row by save', async () => {
  const row = await runAsSystem(async () => Content.findOne({ name: 'named-b' }));
  if (!row) throw new Error('SYNTHETIC_MISSING');
  row.tenantId = undefined;
  row.value = 99;
  await scoped(absent, async () => expect(row.save()).rejects.toThrow());
  expect((await runAsSystem(async () => Content.findOne({ name: 'named-b' })))?.tenantId).toBe(
    'foreign-b',
  );
});

test('all supported bulk operations use the same schema domain and exact absent predicate', async () => {
  await scoped(absent, async () => {
    await tenantSafeBulkWrite(Content, [
      { insertOne: { document: { user: owner, name: 'bulk-insert' } } },
      { updateOne: { filter: { user: owner, name: 'absent' }, update: { $set: { value: 20 } } } },
      { updateMany: { filter: { user: owner }, update: { $set: { value: 21 } } } },
      {
        replaceOne: {
          filter: { user: owner, name: 'bulk-insert' },
          replacement: { user: owner, name: 'bulk-replaced' },
        },
      },
      { deleteOne: { filter: { user: other } } },
    ]);
    expect(await labels()).toEqual(['absent', 'bulk-replaced']);
    expect(
      (await tenantSafeBulkWrite(Content, [{ deleteMany: { filter: { user: owner } } }]))
        .deletedCount,
    ).toBe(2);
  });
  expect(
    await runAsSystem(async () => Content.countDocuments({ tenantId: { $exists: true } })),
  ).toBe(3);
});

test.each([null, 'identity-a'])(
  'bulk validates the complete batch before insert when a tenant %s is supplied',
  async (tenantId) => {
    await scoped(absent, async () => {
      await expect(
        tenantSafeBulkWrite(Content, [
          { insertOne: { document: { user: owner, name: 'not-written' } } },
          { insertOne: { document: { user: owner, name: 'bad', tenantId } } },
        ]),
      ).rejects.toThrow('NATIVE_TENANT_MUTATION_FORBIDDEN');
    });
    expect(
      await runAsSystem(async () =>
        Content.countDocuments({ name: { $in: ['not-written', 'bad'] } }),
      ),
    ).toBe(0);
  },
);

test('real User schema CRUD stays in identity namespace during native absent operations', async () => {
  process.env.TENANT_ISOLATION_STRICT = 'true';
  resetTenantStrictCache();
  await scoped(absent, async () => {
    const user = await User.create({
      email: 'synthetic-scope@example.invalid',
      provider: 'leaf',
      idOnTheSource: 'synthetic-leaf',
      name: 'Before',
    });
    expect(user.tenantId).toBe('identity-a');
    const foreign = await runAsSystem(async () =>
      User.collection.insertOne({
        email: 'synthetic-foreign@example.invalid',
        tenantId: 'foreign-b',
        provider: 'leaf',
        idOnTheSource: 'foreign-leaf',
      }),
    );
    const updated = await User.findOneAndUpdate(
      { _id: user._id },
      { $set: { name: 'After' } },
      { new: true },
    );
    expect(updated?.name).toBe('After');
    expect((await User.findById(user._id))?.tenantId).toBe('identity-a');
    expect(await User.findById(foreign.insertedId)).toBeNull();
    expect(
      await User.findOneAndUpdate({ _id: foreign.insertedId }, { $set: { name: 'not allowed' } }),
    ).toBeNull();
    expect(await User.find({ tenantId: 'foreign-b' })).toHaveLength(1); // legacy identity policy pins request tenant, unchanged
  });
});

test('explicit native named scope rejects foreign/null insertion even when strict mode is false', async () => {
  await scoped({ kind: 'tenant', tenantId: 'foreign-b' }, async () => {
    expect((await Content.create({ user: owner, name: 'named-created' })).tenantId).toBe(
      'foreign-b',
    );
    for (const tenantId of ['identity-a', null])
      await expect(Content.create({ user: owner, name: 'wrong', tenantId })).rejects.toThrow();
    await expect(
      Content.updateOne({ user: owner }, { $set: { tenantId: 'identity-a' } }),
    ).rejects.toThrow();
  });
});

test('strict explicit absence is valid, generic missing scope remains refused; SYSTEM remains explicit', async () => {
  process.env.TENANT_ISOLATION_STRICT = 'true';
  resetTenantStrictCache();
  await scoped(absent, async () => expect(await labels()).toEqual(['absent']));
  await tenantStorage.run({ userId: owner }, async () =>
    expect(Content.find({ user: owner })).rejects.toThrow('without tenant context'),
  );
  await tenantStorage.run({ tenantId: SYSTEM_TENANT_ID, nativeDataScope: absent }, async () =>
    expect(await Content.countDocuments({})).toBe(5),
  );
});

test('schema domain cannot silently change after the middleware has been installed', () => {
  expect(() => applyTenantIsolation(nativeSchema, 'identity')).toThrow('TENANT_DOMAIN_CONFLICT');
  expect(() => applyTenantIsolation(nativeSchema, 'native')).not.toThrow();
});

test('native absent bulk upsert stays absent; insertMany and bulk replacements reject before any write', async () => {
  await scoped(absent, async () => {
    await tenantSafeBulkWrite(Content, [
      {
        updateOne: {
          filter: { user: owner, name: 'bulk-upsert' },
          update: { $set: { value: 42 } },
          upsert: true,
        },
      },
    ]);
    await expect(
      Content.insertMany([
        { user: owner, name: 'not-inserted' },
        { user: owner, name: 'bad-null', tenantId: null },
      ]),
    ).rejects.toThrow('NATIVE_TENANT_MUTATION_FORBIDDEN');
    await expect(
      tenantSafeBulkWrite(Content, [
        { insertOne: { document: { user: owner, name: 'not-bulk-inserted' } } },
        {
          replaceOne: {
            filter: { user: owner, name: 'absent' },
            replacement: { user: owner, name: 'bad-replacement', tenantId: null },
          },
        },
      ]),
    ).rejects.toThrow('NATIVE_TENANT_MUTATION_FORBIDDEN');
  });
  const row = await runAsSystem(async () => Content.collection.findOne({ name: 'bulk-upsert' }));
  if (!row) throw new Error('SYNTHETIC_MISSING');
  expect(Object.prototype.hasOwnProperty.call(row, 'tenantId')).toBe(false);
  expect(
    await runAsSystem(async () =>
      Content.countDocuments({
        name: { $in: ['not-inserted', 'bad-null', 'not-bulk-inserted', 'bad-replacement'] },
      }),
    ),
  ).toBe(0);
});

test('an old absent document cannot save over a row concurrently moved into a named namespace', async () => {
  const stale = await scoped(absent, async () => Content.findOne({ user: owner, name: 'absent' }));
  if (!stale) throw new Error('SYNTHETIC_MISSING');
  await runAsSystem(async () =>
    Content.updateOne({ _id: stale._id }, { $set: { tenantId: 'foreign-b' } }),
  );
  stale.value = 100;
  await scoped(absent, async () => expect(stale.save()).rejects.toThrow());
  expect((await runAsSystem(async () => Content.findById(stale._id)))?.value).toBe(1);
});

test('Mongoose schema clones preserve the same query and bulk domain without duplicate hooks', async () => {
  const clone = nativeSchema.clone();
  expect(getTenantDomain(clone)).toBe('native');
  applyTenantIsolation(clone, 'native');
  const Cloned = db.model('ClonedNativeContent', clone, Content.collection.name);
  await scoped(absent, async () => {
    expect((await Cloned.find({ user: owner })).map((row) => row.name)).toEqual(['absent']);
    await tenantSafeBulkWrite(Cloned, [
      { updateMany: { filter: { user: owner }, update: { $set: { value: 123 } } } },
    ]);
    expect((await Content.findOne({ user: owner, name: 'absent' }))?.value).toBe(123);
  });
  expect((await runAsSystem(async () => Content.findOne({ name: 'named-a' })))?.value).toBe(3);
});

test('an omitted optional tenant assignment is normalized without storing a tenant or widening scope', async () => {
  await scoped(absent, async () => {
    await Content.updateOne({ user: owner }, { $set: { value: 64, tenantId: undefined } });
  });
  const row = await runAsSystem(async () =>
    Content.collection.findOne({ user: owner, name: 'absent' }),
  );
  if (!row) throw new Error('SYNTHETIC_MISSING');
  expect(row.value).toBe(64);
  expect(Object.prototype.hasOwnProperty.call(row, 'tenantId')).toBe(false);
  expect((await runAsSystem(async () => Content.findOne({ name: 'named-a' })))?.value).toBe(3);
});

async function seedNotebookHistory() {
  const user = new mongoose.Types.ObjectId();
  const foreignUser = new mongoose.Types.ObjectId();
  const at = new Date('2026-10-24T08:00:00.000Z');
  const categoryPath = ['Operations', 'Lift checks'];
  const history = [
    {
      title: 'Earlier title',
      content: 'Earlier synthetic content',
      archived: false,
      categoryPath: ['Operations', 'Earlier'],
      revision: 1,
      changedAt: at,
    },
  ];
  const note = {
    id: 'synthetic-absent-note',
    user,
    kind: 'note',
    title: 'Historical note',
    content: 'Synthetic historical note body',
    source: { kind: 'manual', reference: 'synthetic:history' },
    archived: false,
    categoryPath,
    history,
    __v: 2,
    createdAt: at,
    updatedAt: at,
  };
  const content = 'Synthetic daily log body';
  const provenance = notebookDailyProvenanceSchema.parse({
    version: 1,
    producer: 'notebook:daily',
    day: '2026-10-24',
    timezone: 'Asia/Singapore',
    capturedAt: at.toISOString(),
    contentSha256: createHash('sha256').update(content).digest('hex'),
    selection: NOTEBOOK_DAILY_SELECTION,
    sources: [
      {
        kind: 'note',
        id: note.id,
        revision: 2,
        createdAt: at.toISOString(),
        updatedAt: at.toISOString(),
        source: note.source,
        sha256: createHash('sha256').update(note.content).digest('hex'),
      },
    ],
  });
  const daily = {
    ...note,
    id: 'synthetic-absent-daily',
    kind: 'daily_log',
    title: 'Historical daily log',
    content,
    source: { kind: 'activity', reference: JSON.stringify(provenance) },
    categoryPath: ['Operations', 'Daily'],
    history: [],
  };
  const rows = [
    note,
    daily,
    { ...note, id: 'synthetic-null-note', tenantId: null },
    { ...note, id: 'synthetic-named-a-note', tenantId: 'identity-a' },
    { ...note, id: 'synthetic-named-b-note', tenantId: 'foreign-b' },
    { ...note, id: 'synthetic-other-owner-note', user: foreignUser },
  ];
  for (const row of rows) await new Notebook(row).validate();
  await runAsSystem(async () => Notebook.collection.insertMany(rows));
  return { user, note, daily, at };
}

test('Notebook opt-in restores only owned exact-absent notes/daily logs and preserves category/history/provenance', async () => {
  const { user, note, daily, at } = await seedNotebookHistory();
  expect(getTenantDomain(Notebook.schema)).toBe('native');
  const before = await runAsSystem(async () => Notebook.collection.findOne({ id: note.id }));
  await scoped(absent, async () => {
    const scope = { userId: user.toString() };
    const notes = await notebooks.listNotebookRecords({ ...scope, kind: 'note' });
    expect(notes.records).toHaveLength(1);
    expect(notes.records[0]).toMatchObject({
      id: note.id,
      kind: 'note',
      title: note.title,
      content: note.content,
      categoryPath: note.categoryPath,
      history: note.history,
      createdAt: at,
      updatedAt: at,
      revision: 2,
    });
    const logs = await notebooks.listNotebookRecords({
      ...scope,
      kind: 'daily_log',
      verifyDailyLogs: async (rows) => new Set(rows.map((row) => row.id)),
    });
    expect(logs.records).toHaveLength(1);
    expect(logs.records[0]).toMatchObject({
      id: daily.id,
      kind: 'daily_log',
      content: daily.content,
      source: daily.source,
      categoryPath: daily.categoryPath,
    });
    const paths = await notebooks.listNotebookCategoryPaths(scope);
    expect(paths).toEqual([note.categoryPath]); // Existing category listing is note-only; daily category stays on its record.
    expect(await Notebook.findOne({ user, id: 'synthetic-null-note' })).toBeNull();
    expect(await Notebook.findOne({ user, id: 'synthetic-named-b-note' })).toBeNull();
    expect(await Notebook.findOne({ user, id: 'synthetic-other-owner-note' })).toBeNull();
  });
  expect(await runAsSystem(async () => Notebook.collection.findOne({ id: note.id }))).toEqual(
    before,
  );
  await scoped(undefined, async () => {
    const named = await notebooks.listNotebookRecords({
      userId: user.toString(),
      tenantId: 'identity-a',
      kind: 'note',
    });
    expect(named.records.map((row) => row.id)).toEqual(['synthetic-named-a-note']);
  });
});

test('Notebook native note edits append existing history while daily logs remain immutable', async () => {
  const { user, note, daily } = await seedNotebookHistory();
  await scoped(absent, async () => {
    const scope = { userId: user.toString() };
    const result = await notebooks.updateNotebookRecord({
      scope,
      id: note.id,
      input: { revision: 2, content: 'Human revised synthetic note' },
    });
    expect(result.status).toBe('updated');
    if (result.status !== 'updated') throw new Error('SYNTHETIC_UPDATE_FAILED');
    expect(result.record.content).toBe('Human revised synthetic note');
    expect(result.record.categoryPath).toEqual(note.categoryPath);
    expect(result.record.history).toHaveLength(2);
    expect(result.record.history[0]).toMatchObject(note.history[0]);
    expect(result.record.history[1]).toMatchObject({
      title: note.title,
      content: note.content,
      revision: 2,
      categoryPath: note.categoryPath,
    });
    expect(
      await notebooks.updateNotebookRecord({
        scope,
        id: daily.id,
        input: { revision: 2, content: 'Must not replace a daily log' },
      }),
    ).toEqual({ status: 'immutable' });
  });
  const stored = await runAsSystem(async () => Notebook.collection.findOne({ id: note.id }));
  if (!stored) throw new Error('SYNTHETIC_MISSING');
  expect(Object.prototype.hasOwnProperty.call(stored, 'tenantId')).toBe(false);
  expect(
    (await runAsSystem(async () => Notebook.collection.findOne({ id: daily.id })))?.content,
  ).toBe(daily.content);
});
