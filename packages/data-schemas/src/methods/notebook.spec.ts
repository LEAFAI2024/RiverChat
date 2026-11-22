import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NOTEBOOK_DAILY_SELECTION } from 'librechat-data-provider';
import { createNotebookMethods, NotebookDailyLogSourceVerifierRequiredError } from './notebook';
import { createNotebookDailyLogRevocationModel } from '~/models/notebookDailyLogRevocation';
import { tenantStorage, runAsSystem } from '~/config/tenantContext';
import { createNotebookModel } from '~/models/notebook';

let server: MongoMemoryServer;
const Notebook = mongoose.models.Notebook ?? createNotebookModel(mongoose);
const DailyLogRevocation =
  mongoose.models.NotebookDailyLogRevocation ?? createNotebookDailyLogRevocationModel(mongoose);
const methods = createNotebookMethods(mongoose);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

async function createDailyLog(
  id: string,
  userId: string,
  conversationId?: string,
  tenantId?: string,
) {
  const timestamp = new Date('2020-01-15T03:00:00.000Z');
  const content = `Daily log ${id}`;
  const sourceContent = `Source ${id}`;
  const provenance = {
    version: 1 as const,
    producer: 'notebook:daily' as const,
    day: '2020-01-15',
    timezone: 'UTC',
    capturedAt: timestamp.toISOString(),
    contentSha256: hash(content),
    selection: NOTEBOOK_DAILY_SELECTION,
    sources: conversationId
      ? [
          {
            kind: 'message' as const,
            conversationId,
            messageId: `message-${id}`,
            role: 'user' as const,
            createdAt: timestamp.toISOString(),
            updatedAt: timestamp.toISOString(),
            sha256: hash(sourceContent),
          },
        ]
      : [
          {
            kind: 'note' as const,
            id: `source-${id}`,
            revision: 0,
            createdAt: timestamp.toISOString(),
            updatedAt: timestamp.toISOString(),
            source: { kind: 'manual' as const, reference: `test:${id}` },
            sha256: hash(sourceContent),
          },
        ],
  };
  return new Notebook({
    id,
    user: userId,
    ...(tenantId ? { tenantId } : {}),
    kind: 'daily_log',
    title: `Daily ${id}`,
    content,
    source: { kind: 'activity', reference: JSON.stringify(provenance) },
    archived: false,
    history: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  }).save({ timestamps: false });
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  await Notebook.init();
  await DailyLogRevocation.init();
});

afterEach(async () => {
  await Promise.all([Notebook.deleteMany({}), DailyLogRevocation.deleteMany({})]);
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

it('persists revocation before purging Daily Log content and history', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const record = await createDailyLog('revoked-daily', userId, 'chat-revoked');
  record.history.push({
    title: record.title,
    content: record.content,
    archived: false,
    revision: 0,
    changedAt: new Date(),
  });
  await record.save();

  await expect(
    methods.revokeDailyLogsForConversations(userId, [{ conversationId: 'chat-revoked' }]),
  ).resolves.toEqual({ ok: true, purged: 1 });
  await expect(Notebook.exists({ user: userId, id: 'revoked-daily' })).resolves.toBeNull();
  await expect(
    DailyLogRevocation.findOne({ user: userId, tenantId: null, conversationId: 'chat-revoked' }),
  ).resolves.toMatchObject({ state: 'complete' });
});

it('persists revocations in the exact missing-tenant namespace', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  await createDailyLog('absent-daily', userId, 'absent-chat');

  await expect(
    tenantStorage.run({ userId, nativeDataScope: { kind: 'absent' } }, async () =>
      methods.revokeDailyLogsForConversations(userId, [{ conversationId: 'absent-chat' }]),
    ),
  ).resolves.toEqual({ ok: true, purged: 1 });

  const marker = await runAsSystem(async () =>
    DailyLogRevocation.collection.findOne({
      user: new mongoose.Types.ObjectId(userId),
      conversationId: 'absent-chat',
    }),
  );
  expect(marker?.state).toBe('complete');
  expect(marker && Object.prototype.hasOwnProperty.call(marker, 'tenantId')).toBe(false);
  await expect(Notebook.exists({ user: userId, id: 'absent-daily' })).resolves.toBeNull();
});

it('preserves unverifiable legacy Daily Logs while purging only a verified matching source', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  await createDailyLog('revocation-target', userId, 'deleted-chat');
  const legacy = await createDailyLog('unverifiable-legacy', userId, 'unrelated-chat');
  legacy.content = 'Legacy content no longer matches its stored provenance hash';
  await legacy.save();
  await createDailyLog('verified-unrelated', userId, 'other-chat');

  await expect(
    methods.revokeDailyLogsForConversations(userId, [{ conversationId: 'deleted-chat' }]),
  ).resolves.toEqual({ ok: true, purged: 1 });

  await expect(Notebook.exists({ user: userId, id: 'revocation-target' })).resolves.toBeNull();
  await expect(
    Notebook.exists({ user: userId, id: 'unverifiable-legacy' }),
  ).resolves.not.toBeNull();
  await expect(Notebook.exists({ user: userId, id: 'verified-unrelated' })).resolves.not.toBeNull();
});

it('normalizes a legacy null-tenant marker before an absent-scope retry', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  await createDailyLog('legacy-null-daily', userId, 'legacy-null-chat');
  await runAsSystem(async () =>
    DailyLogRevocation.create({
      user: new mongoose.Types.ObjectId(userId),
      tenantId: null,
      conversationId: 'legacy-null-chat',
      state: 'complete',
    }),
  );

  await expect(
    tenantStorage.run({ userId, nativeDataScope: { kind: 'absent' } }, async () =>
      methods.revokeDailyLogsForConversations(userId, [{ conversationId: 'legacy-null-chat' }]),
    ),
  ).resolves.toEqual({ ok: true, purged: 1 });

  const marker = await runAsSystem(async () =>
    DailyLogRevocation.collection.findOne({
      user: new mongoose.Types.ObjectId(userId),
      conversationId: 'legacy-null-chat',
    }),
  );
  expect(marker?.state).toBe('complete');
  expect(marker && Object.prototype.hasOwnProperty.call(marker, 'tenantId')).toBe(false);
  await expect(Notebook.exists({ user: userId, id: 'legacy-null-daily' })).resolves.toBeNull();
});

it('keeps revocation and purge isolated to the conversation owner and tenant', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  await createDailyLog('tenant-a-log', userId, 'shared-chat-id', 'tenant-a');
  await createDailyLog('tenant-b-log', userId, 'shared-chat-id', 'tenant-b');
  await createDailyLog('unscoped-log', userId, 'shared-chat-id');

  await expect(
    methods.revokeDailyLogsForConversations(userId, [
      { conversationId: 'shared-chat-id', tenantId: 'tenant-a' },
    ]),
  ).resolves.toEqual({ ok: true, purged: 1 });

  await expect(Notebook.exists({ user: userId, id: 'tenant-a-log' })).resolves.toBeNull();
  await expect(Notebook.exists({ user: userId, id: 'tenant-b-log' })).resolves.not.toBeNull();
  await expect(Notebook.exists({ user: userId, id: 'unscoped-log' })).resolves.not.toBeNull();
});

it('leaves failed purges pending and retries them through the durable outbox', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  await createDailyLog('retry-daily', userId, 'chat-retry');
  const deleteMany = jest.spyOn(Notebook, 'deleteMany').mockRejectedValueOnce(new Error('db down'));

  try {
    await expect(
      methods.revokeDailyLogsForConversations(userId, [{ conversationId: 'chat-retry' }]),
    ).resolves.toEqual({ ok: false, code: 'DAILY_LOG_REVOCATION_PURGE_FAILED' });
    await expect(
      DailyLogRevocation.findOne({ user: userId, tenantId: null, conversationId: 'chat-retry' }),
    ).resolves.toMatchObject({ state: 'pending' });
  } finally {
    deleteMany.mockRestore();
  }

  await expect(methods.processPendingDailyLogRevocations()).resolves.toEqual({
    complete: true,
    processed: 1,
  });
  await expect(Notebook.exists({ user: userId, id: 'retry-daily' })).resolves.toBeNull();
});

it('does not return an archived Daily Log after its source is revoked', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const record = await createDailyLog('archived-revoked', userId, 'chat-archive');
  await DailyLogRevocation.create({
    user: userId,
    tenantId: null,
    conversationId: 'chat-archive',
    state: 'pending',
  });

  await expect(
    methods.updateNotebookRecord({
      scope: { userId },
      id: record.id,
      input: { revision: 0, archived: true },
      verifyDailyLogs: async (rows) => new Set(rows.map((row) => row.id)),
    }),
  ).resolves.toEqual({ status: 'not_found' });
});

it('requires current-source verification before archiving a Daily Log', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const record = await createDailyLog('archive-needs-verifier', userId);

  await expect(
    methods.updateNotebookRecord({
      scope: { userId },
      id: record.id,
      input: { revision: record.__v, archived: true },
    }),
  ).rejects.toBeInstanceOf(NotebookDailyLogSourceVerifierRequiredError);
  await expect(Notebook.findOne({ id: record.id }).lean()).resolves.toMatchObject({
    archived: false,
  });
});

it('does not return or archive a Daily Log when its source verifier reports stale content', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const record = await createDailyLog('stale-source-update', userId, 'chat-stale');
  const verifyDailyLogs = jest.fn(async () => new Set<string>());

  await expect(
    methods.updateNotebookRecord({
      scope: { userId },
      id: record.id,
      input: { revision: record.__v, archived: true },
      verifyDailyLogs,
    }),
  ).resolves.toEqual({ status: 'not_found' });
  expect(verifyDailyLogs).toHaveBeenCalledWith([
    expect.objectContaining({
      id: record.id,
      kind: 'daily_log',
      content: `Daily log ${record.id}`,
      source: { kind: 'activity', reference: record.source.reference },
    }),
  ]);
  await expect(Notebook.findOne({ id: record.id }).lean()).resolves.toMatchObject({
    archived: false,
  });
});

it('removes a Daily Log if its source becomes stale during the archive update', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const record = await createDailyLog('source-stales-during-update', userId, 'chat-race');
  const verifyDailyLogs = jest
    .fn(async () => new Set<string>())
    .mockResolvedValueOnce(new Set([record.id]))
    .mockResolvedValueOnce(new Set());

  await expect(
    methods.updateNotebookRecord({
      scope: { userId },
      id: record.id,
      input: { revision: record.__v, archived: true },
      verifyDailyLogs,
    }),
  ).resolves.toEqual({ status: 'not_found' });
  await expect(Notebook.exists({ id: record.id })).resolves.toBeNull();
});

it('does not return unverifiable Daily Log history from an archive update', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const record = await createDailyLog('legacy-history-update', userId);
  const oldContent = 'Previously captured source text';
  record.history.push({
    title: 'Older snapshot',
    content: oldContent,
    archived: false,
    revision: 0,
    changedAt: new Date('2020-01-16T03:00:00.000Z'),
  });
  await record.save({ timestamps: false });

  const result = await methods.updateNotebookRecord({
    scope: { userId },
    id: record.id,
    input: { revision: record.__v, archived: true },
  });

  expect(result).toEqual({ status: 'not_found' });
  expect(JSON.stringify(result)).not.toContain(oldContent);
  await expect(Notebook.findOne({ id: record.id }).lean()).resolves.toMatchObject({
    archived: false,
    history: [expect.objectContaining({ content: oldContent })],
  });
});

it('keeps Daily Log archive updates history-free and listable', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  const record = await createDailyLog('archive-history-free', userId);

  const archived = await methods.updateNotebookRecord({
    scope: { userId },
    id: record.id,
    input: { revision: record.__v, archived: true },
    verifyDailyLogs: async (rows) => new Set(rows.map((row) => row.id)),
  });
  expect(archived).toMatchObject({ status: 'updated', record: { archived: true, history: [] } });
  if (archived.status !== 'updated')
    throw new Error(`Expected archive update, got ${archived.status}`);

  const restored = await methods.updateNotebookRecord({
    scope: { userId },
    id: record.id,
    input: { revision: archived.record.revision, archived: false },
    verifyDailyLogs: async (rows) => new Set(rows.map((row) => row.id)),
  });
  expect(restored).toMatchObject({ status: 'updated', record: { archived: false, history: [] } });

  await expect(
    methods.listNotebookRecords({
      userId,
      kind: 'daily_log',
      verifyDailyLogs: async (rows) => new Set(rows.map((row) => row.id)),
    }),
  ).resolves.toMatchObject({ records: [expect.objectContaining({ id: record.id, history: [] })] });
});

it('removes revocation markers as part of owner and tenant erasure', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  await DailyLogRevocation.create({
    user: userId,
    tenantId: null,
    conversationId: 'erased-chat',
    state: 'complete',
  });
  await DailyLogRevocation.create({
    user: userId,
    tenantId: 'tenant-a',
    conversationId: 'tenant-chat',
    state: 'complete',
  });

  await methods.deleteAllNotebookRecordsForUser({ userId });

  await expect(DailyLogRevocation.exists({ user: userId, tenantId: null })).resolves.toBeNull();
  await expect(
    DailyLogRevocation.exists({ user: userId, tenantId: 'tenant-a' }),
  ).resolves.not.toBeNull();
  await methods.deleteAllNotebookRecordsForUser({ userId, tenantId: 'tenant-a' });
  await expect(DailyLogRevocation.exists({ user: userId })).resolves.toBeNull();
});

it('requires a source verifier before any direct Daily Log listing', async () => {
  const scope = { userId: new mongoose.Types.ObjectId().toString() };
  const find = jest.spyOn(Notebook, 'find');
  try {
    await expect(
      methods.listNotebookRecords({ ...scope, kind: 'daily_log' }),
    ).rejects.toBeInstanceOf(NotebookDailyLogSourceVerifierRequiredError);
    expect(find).not.toHaveBeenCalled();
  } finally {
    find.mockRestore();
  }
});

it('filters stale daily logs and unverifiable history while preserving the raw page cursor', async () => {
  const userId = new mongoose.Types.ObjectId().toString();
  await Promise.all(
    Array.from({ length: 51 }, (_, index) => createDailyLog(`daily-${index}`, userId)),
  );
  let rawRows = await Notebook.find({ user: userId, kind: 'daily_log' })
    .sort({ _id: -1 })
    .limit(51)
    .exec();
  const timestamp = new Date('2020-01-15T03:00:00.000Z');
  await Notebook.updateOne(
    { _id: rawRows[0]._id },
    {
      $push: {
        history: {
          title: 'Old source text',
          content: `Revoked ${rawRows[0].id}`,
          archived: false,
          revision: 0,
          changedAt: timestamp,
        },
      },
    },
  );
  rawRows = await Notebook.find({ user: userId, kind: 'daily_log' })
    .sort({ _id: -1 })
    .limit(51)
    .exec();
  const result = await methods.listNotebookRecords({
    userId,
    kind: 'daily_log',
    verifyDailyLogs: async (rows) => new Set(rows.slice(0, 2).map((row) => row.id)),
  });

  expect(result.records.map((record) => record.id)).toEqual([rawRows[1].id]);
  expect(result.records[0].history).toEqual([]);
  expect(JSON.stringify(result.records)).not.toContain(`Revoked ${rawRows[0].id}`);
  expect(result.nextCursor).toBe(rawRows[49]._id.toString());
});
