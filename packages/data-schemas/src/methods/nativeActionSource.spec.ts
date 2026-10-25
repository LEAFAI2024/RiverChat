import { writeFileSync } from 'node:fs';
import mongoose, { Schema } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { OwnedNativeUserInstructionInput } from 'librechat-data-provider';
import {
  createOwnedNativeUserInstructionResolver,
  createOwnedNativeUserInstructionMethods,
} from './nativeActionSource';
import { applyTenantIsolation, _resetStrictCache } from '../models/plugins/tenantIsolation';
import { tenantStorage, SYSTEM_TENANT_ID } from '../config/tenantContext';

interface Conversation {
  tenantId?: string;
  user: string;
  conversationId: string;
}
interface Message extends Conversation {
  messageId: string;
  text?: string;
  isCreatedByUser?: boolean;
  unfinished?: boolean;
  error?: boolean;
  isTemporary?: boolean;
  createdAt?: Date;
  subagentTask?: object;
  subagentTriggerProjection?: object;
  privacyRevision?: string;
}
const db = new mongoose.Mongoose();
db.set('bufferCommands', false);
const conversationSchema = new Schema<Conversation>({
  tenantId: String,
  user: String,
  conversationId: String,
});
const messageSchema = new Schema<Message>({
  tenantId: String,
  user: String,
  conversationId: String,
  messageId: String,
  text: String,
  isCreatedByUser: Boolean,
  unfinished: Boolean,
  error: Boolean,
  isTemporary: Boolean,
  createdAt: Date,
  subagentTask: Object,
  subagentTriggerProjection: Object,
  privacyRevision: String,
});
applyTenantIsolation(conversationSchema, 'native');
applyTenantIsolation(messageSchema, 'native');
const conversations = db.model<Conversation>('Conversation', conversationSchema);
const messages = db.model<Message>('Message', messageSchema);
const reader = createOwnedNativeUserInstructionResolver({ messages, conversations });
const input: OwnedNativeUserInstructionInput = {
  userId: 'synthetic-native-owner',
  conversationId: 'synthetic-conversation',
  instructionMessageId: 'human-exact',
};
const time = '2026-10-25T00:00:00.000Z';
const filters: Record<string, unknown>[] = [];
let mongo: MongoMemoryServer;
const strict = process.env.TENANT_ISOLATION_STRICT;
const record = (tenantId?: string): Record<string, unknown> => ({
  ...(tenantId === undefined ? {} : { tenantId }),
  user: input.userId,
  conversationId: input.conversationId,
  messageId: input.instructionMessageId,
  text: '  Exact original human text\nNo fabricated replacement.  ',
  isCreatedByUser: true,
  unfinished: false,
  error: false,
  isTemporary: false,
  createdAt: new Date(time),
});
async function seed(tenantId?: string, changes: Record<string, unknown> = {}) {
  await conversations.collection.insertOne({
    ...(tenantId === undefined ? {} : { tenantId }),
    user: input.userId,
    conversationId: input.conversationId,
  });
  await messages.collection.insertOne({ ...record(tenantId), ...changes });
}
beforeAll(async () => {
  process.env.TENANT_ISOLATION_STRICT = 'false';
  _resetStrictCache();
  mongo = await MongoMemoryServer.create({ instance: { dbName: 'synthetic_native_instruction' } });
  await db.connect(mongo.getUri(), { monitorCommands: true });
  db.connection.getClient().on('commandStarted', (event) => {
    if (
      event.commandName === 'find' &&
      [messages.collection.collectionName, conversations.collection.collectionName].includes(
        event.command.find,
      )
    )
      filters.push(event.command.filter);
  });
});
beforeEach(async () => {
  filters.length = 0;
});
afterEach(async () => {
  process.env.TENANT_ISOLATION_STRICT = 'false';
  _resetStrictCache();
  if (db.connection.readyState === 1)
    await Promise.all([
      messages.collection.deleteMany({}),
      conversations.collection.deleteMany({}),
    ]);
});
afterAll(async () => {
  const mongodPid = mongo.instanceInfo?.instance.mongodProcess?.pid;
  await db.disconnect();
  const stopped = await mongo.stop();
  let processGone = false;
  if (mongodPid) {
    try {
      process.kill(mongodPid, 0);
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH')
        processGone = true;
      else throw error;
    }
  }
  expect(stopped).toBe(true);
  expect(processGone).toBe(true);
  if (process.env.NATIVE_SCOPE_TEST_RECEIPT)
    writeFileSync(
      process.env.NATIVE_SCOPE_TEST_RECEIPT,
      JSON.stringify({ mongodPid, stopped, processGone, noBrowserCreated: true }),
    );
  if (strict === undefined) delete process.env.TENANT_ISOLATION_STRICT;
  else process.env.TENANT_ISOLATION_STRICT = strict;
  _resetStrictCache();
});

test('undefined native ALS is a legal exact-absent namespace, preserving actual text/time/evidence', async () => {
  await seed();
  expect(await reader.resolveOwnedNativeUserInstruction(input)).toEqual({
    ok: true,
    instruction: { messageId: input.instructionMessageId, text: record().text, createdAt: time },
    nativeScope: { kind: 'unscoped', tenantId: null },
  });
  expect(filters).toHaveLength(2);
  for (const filter of filters)
    expect(filter).toMatchObject({
      tenantId: { $exists: false },
      user: input.userId,
      conversationId: input.conversationId,
    });
  expect(filters.some((filter) => '$or' in filter)).toBe(false);
});
test('an explicit native tenant requires matching ALS and returns that actual Mongo scope', async () => {
  await seed('native-a');
  const result = await tenantStorage.run({ tenantId: 'native-a', userId: input.userId }, async () =>
    reader.resolveOwnedNativeUserInstruction({ ...input, nativeTenantId: 'native-a' }),
  );
  expect(result).toMatchObject({ ok: true, nativeScope: { kind: 'tenant', tenantId: 'native-a' } });
  for (const filter of filters) expect(filter.tenantId).toBe('native-a');
});

test('a named business identity reads only its explicitly absent native namespace', async () => {
  await seed(undefined, { text: 'Original absent instruction' });
  await seed('business-a', { text: 'Different named instruction' });
  const result = await tenantStorage.run(
    { tenantId: 'business-a', userId: input.userId, nativeDataScope: { kind: 'absent' } },
    () => reader.resolveOwnedNativeUserInstruction(input),
  );
  expect(result).toMatchObject({ ok: true, instruction: { text: 'Original absent instruction' } });
  expect(filters).toHaveLength(2);
  for (const filter of filters)
    expect(filter).toMatchObject({
      $and: [
        { tenantId: { $exists: false }, user: input.userId, conversationId: input.conversationId },
        { tenantId: { $exists: false } },
      ],
    });
});

test('a distinct named native scope does not use the business identity namespace', async () => {
  await seed('native-a', { text: 'Native instruction' });
  await seed('business-a', { text: 'Business namespace instruction' });
  const result = await tenantStorage.run(
    {
      tenantId: 'business-a',
      userId: input.userId,
      nativeDataScope: { kind: 'tenant', tenantId: 'native-a' },
    },
    () => reader.resolveOwnedNativeUserInstruction({ ...input, nativeTenantId: 'native-a' }),
  );
  expect(result).toMatchObject({ ok: true, instruction: { text: 'Native instruction' } });
  for (const filter of filters) expect(filter.tenantId).toBe('native-a');
});

test('a system identity cannot use an absent native scope to read human instructions', async () => {
  const result = await tenantStorage.run(
    { tenantId: SYSTEM_TENANT_ID, userId: input.userId, nativeDataScope: { kind: 'absent' } },
    () => reader.resolveOwnedNativeUserInstruction(input),
  );
  expect(result).toEqual({ ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } });
  expect(filters).toHaveLength(0);
});
test('absence never falls back to a named tenant, even for identical IDs', async () => {
  await seed('native-a');
  expect(await reader.resolveOwnedNativeUserInstruction(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_NOT_FOUND' },
  });
});
test('named tenant never falls back to absence, even for identical IDs', async () => {
  await seed();
  expect(
    await tenantStorage.run({ tenantId: 'native-a' }, async () =>
      reader.resolveOwnedNativeUserInstruction({ ...input, nativeTenantId: 'native-a' }),
    ),
  ).toEqual({ ok: false, error: { code: 'SOURCE_NOT_FOUND' } });
});
test('identical owner/message IDs in absent and named namespaces never mix their actual text', async () => {
  await seed(undefined, { text: 'Exact absent original' });
  await seed('native-a', { text: 'Exact tenant original' });
  expect(await reader.resolveOwnedNativeUserInstruction(input)).toMatchObject({
    ok: true,
    instruction: { text: 'Exact absent original' },
  });
  expect(
    await tenantStorage.run({ tenantId: 'native-a' }, async () =>
      reader.resolveOwnedNativeUserInstruction({ ...input, nativeTenantId: 'native-a' }),
    ),
  ).toMatchObject({ ok: true, instruction: { text: 'Exact tenant original' } });
});
test.each([null, ''])('tenant field %j is not an absent field', async (tenantId) => {
  await seed(undefined, { tenantId });
  expect(await reader.resolveOwnedNativeUserInstruction(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_NOT_FOUND' },
  });
});
test.each([
  { userId: 'foreign-owner' },
  { conversationId: 'foreign-conversation' },
  { instructionMessageId: 'nearby-human' },
])('requires exact owner/conversation/human ID: %j', async (change) => {
  await seed();
  expect(await reader.resolveOwnedNativeUserInstruction({ ...input, ...change })).toEqual({
    ok: false,
    error: { code: 'SOURCE_NOT_FOUND' },
  });
});
test('a conversation and message in different native namespaces cannot be joined', async () => {
  await seed(undefined, { tenantId: 'native-a' });
  expect(await reader.resolveOwnedNativeUserInstruction(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_NOT_FOUND' },
  });
});
test('assistant or control content cannot be represented as an original human instruction', async () => {
  await seed(undefined, { isCreatedByUser: false });
  expect(await reader.resolveOwnedNativeUserInstruction(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_CHAIN_INVALID' },
  });
});
test.each([
  { text: '' },
  { text: '   ' },
  { unfinished: true },
  { unfinished: undefined },
  { error: true },
  { error: undefined },
  { isTemporary: true },
  { isTemporary: undefined },
  { createdAt: undefined },
  { subagentTask: {} },
  { subagentTriggerProjection: {} },
  { privacyRevision: 'private-control' },
])('rejects incomplete/temporary/error/private originals: %j', async (change) => {
  await seed(undefined, change);
  expect(await reader.resolveOwnedNativeUserInstruction(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_INCOMPLETE' },
  });
});
test.each([
  { active: 'native-a', requested: undefined },
  { active: undefined, requested: 'native-a' },
  { active: 'native-a', requested: 'native-b' },
  { active: SYSTEM_TENANT_ID, requested: undefined },
  { active: SYSTEM_TENANT_ID, requested: SYSTEM_TENANT_ID },
  { active: undefined, requested: '' },
])(
  'rejects native context/parameter mismatch before any query: %j',
  async ({ active, requested }) => {
    await seed();
    filters.length = 0;
    expect(
      await tenantStorage.run({ tenantId: active }, async () =>
        reader.resolveOwnedNativeUserInstruction({ ...input, nativeTenantId: requested }),
      ),
    ).toEqual({ ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } });
    expect(filters).toHaveLength(0);
  },
);
test('a foreign active user cannot supply another owner ID', async () => {
  await seed();
  filters.length = 0;
  expect(
    await tenantStorage.run({ userId: 'foreign-user' }, async () =>
      reader.resolveOwnedNativeUserInstruction(input),
    ),
  ).toEqual({ ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } });
  expect(filters).toHaveLength(0);
});
test('duplicate exact native message or conversation identities fail instead of selecting an arbitrary original', async () => {
  await seed();
  await messages.collection.insertOne({ ...record(), text: 'Conflicting duplicate' });
  expect(await reader.resolveOwnedNativeUserInstruction(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_CHAIN_INVALID' },
  });
  await messages.collection.deleteMany({});
  await messages.collection.insertOne(record());
  await conversations.collection.insertOne({
    user: input.userId,
    conversationId: input.conversationId,
  });
  expect(await reader.resolveOwnedNativeUserInstruction(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_CHAIN_INVALID' },
  });
});
test('factory uses explicitly injected registered models with no singleton or data writes', async () => {
  await seed();
  const factory = createOwnedNativeUserInstructionMethods(db);
  const before = await messages.collection.findOne({ messageId: input.instructionMessageId });
  expect(await factory.resolveOwnedNativeUserInstruction(input)).toMatchObject({
    ok: true,
    nativeScope: { kind: 'unscoped', tenantId: null },
  });
  expect(await messages.collection.findOne({ messageId: input.instructionMessageId })).toEqual(
    before,
  );
});
test('strict-mode operational isolation failure propagates and is never converted to missing data', async () => {
  await seed();
  process.env.TENANT_ISOLATION_STRICT = 'true';
  _resetStrictCache();
  await expect(reader.resolveOwnedNativeUserInstruction(input)).rejects.toThrow();
});
test('database failure propagates instead of returning a source absence', async () => {
  await seed();
  await db.disconnect();
  await expect(reader.resolveOwnedNativeUserInstruction(input)).rejects.toThrow();
});
