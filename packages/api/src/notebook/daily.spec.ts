import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, tenantStorage, SYSTEM_TENANT_ID } from '@librechat/data-schemas';
import type { IMessage } from '@librechat/data-schemas';
import type { DailyLogInput, DailyLogModels } from './daily';
import {
  DAILY_LOG_SOURCE_LIMIT,
  DailyLogError,
  filterDailyLogSources,
  generateDailyLog,
} from './daily';

let mongo: MongoMemoryServer;
let models: DailyLogModels;
const ownerId = new mongoose.Types.ObjectId().toString();
const other = new mongoose.Types.ObjectId().toString();
const input: DailyLogInput = { ownerId, day: '2026-10-07', timezone: 'Asia/Singapore' };
const now = new Date('2026-10-08T04:00:00Z');
const recordedAt = new Date('2026-10-07T02:00:00Z');
const generate = (values = input) => generateDailyLog(values, models, now);

it('retains the underlying cause when reporting a daily-log failure', () => {
  const cause = new Error('source read failed');
  const failure = new DailyLogError('DAILY_LOG_SOURCE_READ_FAILED', { cause });

  expect(failure.cause).toBe(cause);
});

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({
    instance: { args: ['--setParameter', 'enableTestCommands=1'] },
  });
  await mongoose.connect(mongo.getUri());
  models = createModels(mongoose);
  await models.Notebook.init();
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([
    models.Notebook.deleteMany({}),
    models.NotebookDailyLogRevocation.deleteMany({}),
    models.Message.deleteMany({}),
    models.Conversation.deleteMany({}),
  ]);
});
afterEach(async () => {
  await mongoose.connection.db!.admin().command({ configureFailPoint: 'failCommand', mode: 'off' });
});

async function note(id = 'source-note', user = ownerId, time = recordedAt, tenantId?: string) {
  return new models.Notebook({
    id,
    user,
    tenantId,
    kind: 'note',
    archived: false,
    title: 'Request a report',
    content: 'Please collect the report. This is a request, not completed work.',
    source: { kind: 'manual', reference: 'notebook:manual-entry' },
    createdAt: time,
    updatedAt: time,
  }).save({ timestamps: false });
}
async function conversation(id = 'owned-chat', user = ownerId, tenantId?: string) {
  return models.Conversation.create({ conversationId: id, user, tenantId, endpoint: 'agents' });
}
async function message(
  id = 'source-message',
  conversationId = 'owned-chat',
  user = ownerId,
  time = recordedAt,
  flags: Partial<
    Pick<
      IMessage,
      'isTemporary' | 'unfinished' | 'error' | 'isCreatedByUser' | 'expiredAt' | 'tenantId' | 'text'
    >
  > = {},
) {
  return new models.Message({
    messageId: id,
    conversationId,
    user,
    text: 'I plan to inspect the pump.',
    isCreatedByUser: true,
    createdAt: time,
    updatedAt: time,
    ...flags,
  }).save({ timestamps: false });
}

it('persists actual quoted sources, hashes, note revision and explicit unverified assistant attribution', async () => {
  const saved = await note();
  saved.content = 'Follow up tomorrow; no completion was reported.';
  await saved.save({ timestamps: false });
  await conversation();
  await message();
  await message('assistant-answer', 'owned-chat', ownerId, recordedAt, {
    isCreatedByUser: false,
    text: 'I claim it is done.',
  });
  const result = await generate();
  expect(result.status).toBe('created');
  if (result.status === 'empty') throw new Error('EXPECTED_JOURNAL');
  expect(result.item.kind).toBe('daily_log');
  expect(result.item.content).toContain('not verified business progress');
  expect(result.item.content).toContain('Recorded assistant message (unverified claims)');
  expect(result.item.content).toContain('    I claim it is done.');
  expect(result.provenance.sources).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: 'note',
        id: saved.id,
        revision: 1,
        source: { kind: saved.source.kind, reference: saved.source.reference },
      }),
      expect.objectContaining({
        kind: 'message',
        conversationId: 'owned-chat',
        messageId: 'source-message',
        role: 'user',
      }),
    ]),
  );
  expect(result.provenance.sources).toHaveLength(3);
  expect(result.provenance.sources.every((source) => /^[a-f0-9]{64}$/.test(source.sha256))).toBe(
    true,
  );
  expect(JSON.parse(result.item.source.reference)).toEqual(result.provenance);
  expect(await models.Notebook.countDocuments({ kind: 'daily_log', user: ownerId })).toBe(1);
});

it('rejects a saved snapshot and removes its stored copy after source revocation', async () => {
  await conversation();
  await message();
  const result = await generate();
  if (result.status === 'empty') throw new Error('EXPECTED_DAILY_LOG');
  await models.NotebookDailyLogRevocation.create({
    user: ownerId,
    tenantId: null,
    conversationId: 'owned-chat',
    state: 'pending',
  });
  const saved = await models.Notebook.findOne({ user: ownerId, id: result.item.id }).exec();
  if (!saved) throw new Error('EXPECTED_SAVED_DAILY_LOG');
  await expect(filterDailyLogSources([saved], models, ownerId, undefined)).resolves.toEqual([]);

  await expect(generate()).rejects.toMatchObject({ code: 'DAILY_LOG_SOURCE_REVOKED' });
  await expect(models.Notebook.exists({ user: ownerId, id: result.item.id })).resolves.toBeNull();
});

it('checks the revocation fence after a concurrent source read completes', async () => {
  await conversation();
  await message();
  const result = await generate();
  if (result.status === 'empty') throw new Error('EXPECTED_DAILY_LOG');
  const saved = await models.Notebook.findOne({ user: ownerId, id: result.item.id }).exec();
  if (!saved) throw new Error('EXPECTED_SAVED_DAILY_LOG');

  let releaseMessageRead!: () => void;
  let markMessageReadStarted!: () => void;
  let messageReadFinished = false;
  const messageReadGate = new Promise<void>((resolve) => {
    releaseMessageRead = resolve;
  });
  const messageReadStarted = new Promise<void>((resolve) => {
    markMessageReadStarted = resolve;
  });
  const revocationReadOrder: boolean[] = [];
  const originalMessageFind = models.Message.find.bind(models.Message);
  const originalRevocationFind = models.NotebookDailyLogRevocation.find.bind(
    models.NotebookDailyLogRevocation,
  );
  const messageFind = jest.spyOn(models.Message, 'find').mockImplementation((...args) => {
    const query = originalMessageFind(...args);
    const execute = query.exec.bind(query);
    Object.defineProperty(query, 'exec', {
      configurable: true,
      value: async () => {
        markMessageReadStarted();
        await messageReadGate;
        const rows = await execute();
        messageReadFinished = true;
        return rows;
      },
    });
    return query;
  });
  const revocationFind = jest
    .spyOn(models.NotebookDailyLogRevocation, 'find')
    .mockImplementation((...args) => {
      const query = originalRevocationFind(...args);
      const execute = query.exec.bind(query);
      Object.defineProperty(query, 'exec', {
        configurable: true,
        value: async () => {
          revocationReadOrder.push(messageReadFinished);
          return execute();
        },
      });
      return query;
    });

  try {
    const reading = filterDailyLogSources([saved], models, ownerId, undefined);
    await messageReadStarted;
    await models.NotebookDailyLogRevocation.create({
      user: ownerId,
      tenantId: null,
      conversationId: 'owned-chat',
      state: 'pending',
    });
    releaseMessageRead();

    await expect(reading).resolves.toEqual([]);
    expect(revocationReadOrder).toEqual([true]);
  } finally {
    releaseMessageRead();
    messageFind.mockRestore();
    revocationFind.mockRestore();
  }
});

it('returns empty without fabricating or writing an entry', async () => {
  expect(await generate()).toEqual({
    status: 'empty',
    day: input.day,
    timezone: input.timezone,
    capturedAt: now.toISOString(),
  });
  expect(await models.Notebook.countDocuments()).toBe(0);
});

it('excludes other owners, orphan/foreign/temporary/expired conversations and ineligible messages', async () => {
  await note('foreign-note', other);
  const archived = await note('archived');
  archived.archived = true;
  await archived.save({ timestamps: false });
  await conversation();
  await conversation('foreign-chat', other);
  const temporary = await conversation('temporary-chat');
  temporary.isTemporary = true;
  await temporary.save();
  const expired = await conversation('expired-chat');
  expired.expiredAt = new Date('2026-10-07T03:00:00Z');
  await expired.save();
  for (const id of ['foreign-chat', 'orphan-chat', 'temporary-chat', 'expired-chat'])
    await message(id, id);
  await message('foreign-message', 'owned-chat', other);
  await message('temporary', 'owned-chat', ownerId, recordedAt, { isTemporary: true });
  await message('unfinished', 'owned-chat', ownerId, recordedAt, { unfinished: true });
  await message('error', 'owned-chat', ownerId, recordedAt, { error: true });
  await message('expired', 'owned-chat', ownerId, recordedAt, { expiredAt: recordedAt });
  await message('blank', 'owned-chat', ownerId, recordedAt, { text: '   ' });
  await models.Message.create({
    user: ownerId,
    conversationId: 'owned-chat',
    messageId: 'structured-only',
    content: [{ type: 'text', text: 'Excluded structured-only content' }],
  });
  expect((await generate()).status).toBe('empty');
  expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(0);
});

it('isolates explicit tenants and untenanted data even without strict tenant mode', async () => {
  await note('legacy');
  await note('tenant-a-note', ownerId, recordedAt, 'tenant-a');
  await note('tenant-b-note', ownerId, recordedAt, 'tenant-b');
  await conversation('tenant-a-chat', ownerId, 'tenant-a');
  await message('tenant-b-message', 'tenant-a-chat', ownerId, recordedAt, { tenantId: 'tenant-b' });
  const results = await Promise.all([
    generate(),
    tenantStorage.run({ tenantId: 'tenant-a', userId: ownerId }, async () => generate()),
    tenantStorage.run({ tenantId: 'tenant-b', userId: ownerId }, async () => generate()),
  ]);
  expect(new Set(results.map((result) => result.status !== 'empty' && result.item.id)).size).toBe(
    3,
  );
  for (const [index, expected] of ['legacy', 'tenant-a-note', 'tenant-b-note'].entries()) {
    const result = results[index];
    if (result.status === 'empty') throw new Error('EXPECTED_TENANT_JOURNAL');
    expect(result.provenance.sources).toEqual([
      expect.objectContaining({ kind: 'note', id: expected }),
    ]);
  }
});

it.each([
  ['2026-03-08', 'America/New_York', '2026-03-08T05:00:00Z', '2026-03-09T04:00:00Z'],
  ['2026-11-01', 'America/New_York', '2026-11-01T04:00:00Z', '2026-11-02T05:00:00Z'],
  ['2026-10-07', 'Asia/Singapore', '2026-10-06T16:00:00Z', '2026-10-07T16:00:00Z'],
])('uses exact local calendar day boundaries for %s in %s', async (day, timezone, start, end) => {
  const first = new Date(start);
  const last = new Date(end);
  await conversation();
  await note('before', ownerId, new Date(first.getTime() - 1));
  await note('first', ownerId, first);
  await note('last', ownerId, new Date(last.getTime() - 1));
  await note('after', ownerId, last);
  await message('before-message', 'owned-chat', ownerId, new Date(first.getTime() - 1));
  await message('first-message', 'owned-chat', ownerId, first);
  await message('last-message', 'owned-chat', ownerId, new Date(last.getTime() - 1));
  await message('after-message', 'owned-chat', ownerId, last);
  const result = await generateDailyLog(
    { ownerId, day, timezone },
    models,
    new Date(last.getTime() + 1),
  );
  if (result.status === 'empty') throw new Error('EXPECTED_DAY_JOURNAL');
  expect(
    result.provenance.sources.filter((source) => source.kind === 'note').map((source) => source.id),
  ).toEqual(['first', 'last']);
  expect(
    result.provenance.sources
      .filter((source) => source.kind === 'message')
      .map((source) => source.messageId),
  ).toEqual(['first-message', 'last-message']);
});

it('concurrent calls create exactly one immutable journal and retries return its original provenance', async () => {
  await note();
  const results = await Promise.all(Array.from({ length: 8 }, () => generate()));
  expect(results.filter((result) => result.status === 'created')).toHaveLength(1);
  expect(results.filter((result) => result.status === 'existing')).toHaveLength(7);
  await note('later-source');
  const retry = await generate();
  const first = results.find((result) => result.status === 'created')!;
  expect(retry.status).toBe('existing');
  if (retry.status === 'empty' || first.status === 'empty') throw new Error('EXPECTED_JOURNAL');
  expect(retry.item).toEqual(first.item);
  expect(retry.provenance).toEqual(first.provenance);
  expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(1);
});

it.each(['edited', 'deleted', 'archived'])(
  'rejects replay of a journal after its source note is %s',
  async (change) => {
    const source = await note();
    expect((await generate()).status).toBe('created');
    if (change === 'deleted') await source.deleteOne();
    else {
      if (change === 'edited') source.content = 'Corrected source';
      else source.archived = true;
      await source.save();
    }
    await expect(generate()).rejects.toMatchObject({ code: 'DAILY_LOG_SOURCE_REVOKED' });
  },
);

it.each(['edited', 'deleted', 'conversation deleted'])(
  'rejects replay of a journal after its source message is %s',
  async (change) => {
    await conversation();
    const source = await message();
    expect((await generate()).status).toBe('created');
    if (change === 'deleted') await source.deleteOne();
    else if (change === 'conversation deleted')
      await models.Conversation.deleteOne({ conversationId: 'owned-chat' });
    else {
      source.text = 'Corrected message';
      await source.save();
    }
    await expect(generate()).rejects.toMatchObject({ code: 'DAILY_LOG_SOURCE_REVOKED' });
  },
);

it('does not replace or unarchive an existing journal', async () => {
  await note();
  const first = await generate();
  if (first.status === 'empty') throw new Error('EXPECTED_JOURNAL');
  await models.Notebook.updateOne({ id: first.item.id }, { $set: { archived: true } });
  const retry = await generate();
  expect(retry.status).toBe('existing');
  if (retry.status === 'empty') throw new Error('EXPECTED_JOURNAL');
  expect(retry.item.archived).toBe(true);
});

it.each([
  [{ ownerId: '' }, 'AUTH_REQUIRED'],
  [{ day: '2026-02-30' }, 'INVALID_DAILY_LOG_DAY'],
  [{ day: '2026-1-07' }, 'INVALID_DAILY_LOG_DAY'],
  [{ day: '2026-10-09' }, 'DAILY_LOG_FUTURE_DAY'],
  [{ timezone: '' }, 'INVALID_DAILY_LOG_TIMEZONE'],
  [{ timezone: 'Mars/Base' }, 'INVALID_DAILY_LOG_TIMEZONE'],
])('fails closed for invalid input %j', async (changes, code) => {
  await expect(generate({ ...input, ...changes })).rejects.toMatchObject({ code });
  expect(await models.Notebook.countDocuments()).toBe(0);
});

it('rejects owner-context mismatch and cross-tenant system invocation', async () => {
  await expect(tenantStorage.run({ userId: other }, async () => generate())).rejects.toMatchObject({
    code: 'DAILY_LOG_OWNER_MISMATCH',
  });
  await expect(
    tenantStorage.run({ tenantId: SYSTEM_TENANT_ID }, async () => generate()),
  ).rejects.toMatchObject({ code: 'DAILY_LOG_TENANT_REQUIRED' });
});

it('fails rather than silently truncating excessive sources', async () => {
  await Promise.all(
    Array.from({ length: DAILY_LOG_SOURCE_LIMIT + 1 }, (_, index) => note(`note-${index}`)),
  );
  await expect(generate()).rejects.toMatchObject({ code: 'DAILY_LOG_SOURCE_LIMIT_EXCEEDED' });
  expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(0);
});

it('fails rather than silently truncating excessive content', async () => {
  const source = await note();
  source.content = 'x'.repeat(49_999);
  await source.save({ timestamps: false });
  await expect(generate()).rejects.toMatchObject({ code: 'DAILY_LOG_CONTENT_LIMIT_EXCEEDED' });
  expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(0);
});

it.each([
  ['find', { times: 1 }, 'DAILY_LOG_READ_FAILED'],
  ['find', { skip: 1 }, 'DAILY_LOG_SOURCE_READ_FAILED'],
  ['insert', { times: 1 }, 'DAILY_LOG_WRITE_FAILED'],
])('preserves real MongoDB %s failures with stage %s', async (command, mode, code) => {
  await note();
  await mongoose.connection.db!.admin().command({
    configureFailPoint: 'failCommand',
    mode,
    data: { failCommands: [command], errorCode: 2 },
  });
  await expect(generate()).rejects.toMatchObject({ code, cause: expect.any(Error) });
  await mongoose.connection.db!.admin().command({ configureFailPoint: 'failCommand', mode: 'off' });
  expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(0);
});

it('rejects damaged persisted provenance instead of claiming successful replay', async () => {
  await note();
  const result = await generate();
  if (result.status === 'empty') throw new Error('EXPECTED_JOURNAL');
  await models.Notebook.updateOne(
    { id: result.item.id },
    { $set: { content: 'Invented replacement' } },
  );
  await expect(generate()).rejects.toMatchObject({ code: 'DAILY_LOG_ID_CONFLICT' });
});

it('canonical timezone aliases replay the same journal', async () => {
  await note();
  const first = await generate({ ...input, timezone: 'UTC' });
  const second = await generate({ ...input, timezone: 'Etc/UTC' });
  expect(first.status).toBe('created');
  expect(second.status).toBe('existing');
  if (first.status === 'empty' || second.status === 'empty') throw new Error('EXPECTED_JOURNAL');
  expect(first.item.id).toBe(second.item.id);
});

it('requires the actual unique index rather than assuming concurrent idempotency', async () => {
  await note();
  await models.Notebook.collection.dropIndex('user_1_id_1');
  try {
    await expect(generate()).rejects.toMatchObject({ code: 'DAILY_LOG_INDEX_REQUIRED' });
    expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(0);
  } finally {
    await models.Notebook.syncIndexes();
  }
});

it('excludes source changes newer than the captured-at cutoff', async () => {
  await conversation();
  const future = await message();
  future.updatedAt = new Date(now.getTime() + 1);
  await future.save({ timestamps: false });
  expect((await generate()).status).toBe('empty');
});

it('rejects missing source revisions without manufacturing a version', async () => {
  await note();
  await models.Notebook.collection.updateOne({ id: 'source-note' }, { $unset: { __v: '' } });
  await expect(generate()).rejects.toMatchObject({ code: 'DAILY_LOG_SOURCE_INVALID' });
  expect(await models.Notebook.countDocuments({ kind: 'daily_log' })).toBe(0);
});
