import mongoose, { Schema } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createOwnedActionSourceResolver, createOwnedActionSourceMethods } from './actionSource';
import { tenantStorage } from '../config/tenantContext';

interface Message {
  tenantId: string;
  user: string;
  conversationId: string;
  messageId: string;
  parentMessageId?: string;
  text?: string;
  isCreatedByUser: boolean;
  unfinished?: boolean;
  error?: boolean;
  isTemporary?: boolean;
  createdAt?: Date;
  subagentTask?: object;
  subagentTriggerProjection?: object;
  privacyRevision?: string;
}
interface Conversation {
  tenantId: string;
  user: string;
  conversationId: string;
}
const db = new mongoose.Mongoose();
db.set('bufferCommands', false);
const messages = db.model<Message>(
  'SyntheticSourceMessage',
  new Schema<Message>({
    tenantId: String,
    user: String,
    conversationId: String,
    messageId: String,
    parentMessageId: String,
    text: String,
    isCreatedByUser: Boolean,
    unfinished: Boolean,
    error: Boolean,
    isTemporary: Boolean,
    createdAt: Date,
    subagentTask: Object,
    subagentTriggerProjection: Object,
    privacyRevision: String,
  }),
);
const conversations = db.model<Conversation>(
  'SyntheticSourceConversation',
  new Schema<Conversation>({ tenantId: String, user: String, conversationId: String }),
);
const modelMessages = db.model<Message>(
  'Message',
  messages.schema,
  messages.collection.collectionName,
);
const modelConversations = db.model<Conversation>(
  'Conversation',
  conversations.schema,
  conversations.collection.collectionName,
);
const scope = {
  tenantId: 'synthetic-tenant',
  userId: 'synthetic-user',
  conversationId: 'synthetic-conversation',
  assistantMessageId: 'assistant',
  maxChainLength: 10,
};
let mongo: MongoMemoryServer;
const resolver = createOwnedActionSourceResolver({ messages, conversations });
const record = (messageId: string, rest: Partial<Message> = {}) => ({
  tenantId: scope.tenantId,
  user: scope.userId,
  conversationId: scope.conversationId,
  messageId,
  isCreatedByUser: false,
  unfinished: false,
  error: false,
  isTemporary: false,
  createdAt: new Date('2026-10-24T00:00:00.000Z'),
  ...rest,
});
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { dbName: 'synthetic_action_source' } });
  await db.connect(mongo.getUri());
});
afterAll(async () => {
  await db.disconnect();
  await mongo.stop();
});
beforeEach(async () => {
  await Promise.all([messages.deleteMany({}), conversations.deleteMany({})]);
  await conversations.create({
    tenantId: scope.tenantId,
    user: scope.userId,
    conversationId: scope.conversationId,
  });
});

test('follows only the exact owned parent chain and preserves complete original human text', async () => {
  const text = 'Exact original human instruction '.repeat(1000);
  await messages.create([
    record('human', { text, isCreatedByUser: true }),
    record('middle', { parentMessageId: 'human', text: 'Intermediate assistant' }),
    record('assistant', { parentMessageId: 'middle', text: 'Final assistant' }),
    record('newer-human', { isCreatedByUser: true, text: 'Unrelated more recent instruction' }),
  ]);
  expect(await resolver.resolveOwnedActionSource(scope)).toEqual({
    ok: true,
    assistant: {
      messageId: 'assistant',
      text: 'Final assistant',
      parentMessageId: 'middle',
      createdAt: '2026-10-24T00:00:00.000Z',
    },
    instruction: { messageId: 'human', text, createdAt: '2026-10-24T00:00:00.000Z' },
    chainMessageIds: ['assistant', 'middle', 'human'],
  });
  expect(await createOwnedActionSourceMethods(db).resolveOwnedActionSource(scope)).toEqual(
    await resolver.resolveOwnedActionSource(scope),
  );
  expect(modelMessages.collection.collectionName).toBe(messages.collection.collectionName);
  expect(modelConversations.collection.collectionName).toBe(
    conversations.collection.collectionName,
  );
});
test.each(['tenantId', 'userId', 'conversationId'] as const)(
  'refuses another %s scope',
  async (field) => {
    await messages.create([
      record('human', { isCreatedByUser: true, text: 'Human' }),
      record('assistant', { parentMessageId: 'human', text: 'Assistant' }),
    ]);
    expect(await resolver.resolveOwnedActionSource({ ...scope, [field]: 'other' })).toEqual({
      ok: false,
      error: { code: 'SOURCE_NOT_FOUND' },
    });
  },
);
test.each([{ unfinished: true }, { error: true }, { text: '' }, { text: undefined }])(
  'refuses an unfinished or missing-text assistant: %j',
  async (change) => {
    await messages.create(
      record('assistant', { parentMessageId: 'human', text: 'Assistant', ...change }),
    );
    expect(await resolver.resolveOwnedActionSource(scope)).toEqual({
      ok: false,
      error: { code: 'SOURCE_INCOMPLETE' },
    });
  },
);
test('does not substitute AI text when the human ancestor has no original text', async () => {
  await messages.create([
    record('human', { isCreatedByUser: true }),
    record('assistant', { parentMessageId: 'human', text: 'Must not become human instruction' }),
  ]);
  expect(await resolver.resolveOwnedActionSource(scope)).toEqual({
    ok: false,
    error: { code: 'SOURCE_INCOMPLETE' },
  });
});
test('fails a missing or cross-owner parent instead of searching by time', async () => {
  await messages.create([
    record('assistant', { parentMessageId: 'human', text: 'Assistant' }),
    record('human', { user: 'another-user', isCreatedByUser: true, text: 'Someone else' }),
  ]);
  expect(await resolver.resolveOwnedActionSource(scope)).toEqual({
    ok: false,
    error: { code: 'SOURCE_INCOMPLETE' },
  });
});
test('detects cycles and bounded chain exhaustion', async () => {
  await messages.create([
    record('assistant', { parentMessageId: 'middle', text: 'Assistant' }),
    record('middle', { parentMessageId: 'assistant', text: 'Cycle' }),
  ]);
  expect(await resolver.resolveOwnedActionSource(scope)).toEqual({
    ok: false,
    error: { code: 'SOURCE_CHAIN_INVALID' },
  });
  const short = createOwnedActionSourceResolver({ messages, conversations });
  expect(await short.resolveOwnedActionSource({ ...scope, maxChainLength: 1 })).toEqual({
    ok: false,
    error: { code: 'SOURCE_CHAIN_INVALID' },
  });
});
test('does not turn an operational query failure into missing source', async () => {
  const before = messages.collection.collectionName;
  await db.disconnect();
  const query = resolver.resolveOwnedActionSource(scope);
  await expect(query).rejects.toBeDefined();
  await db.connect(mongo.getUri());
  expect(messages.collection.collectionName).toBe(before);
});

test.each([0, -1, 1.5, 10001])(
  'rejects invalid traversal bound %s before lookup',
  async (maxChainLength) => {
    expect(await resolver.resolveOwnedActionSource({ ...scope, maxChainLength })).toEqual({
      ok: false,
      error: { code: 'SOURCE_CHAIN_INVALID' },
    });
  },
);

test('resolves an executing turn directly from its exact durable user instruction with stable source time', async () => {
  await messages.create(
    record('human', { isCreatedByUser: true, text: 'Executing-turn original' }),
  );
  const input = {
    tenantId: scope.tenantId,
    userId: scope.userId,
    conversationId: scope.conversationId,
    instructionMessageId: 'human',
  };
  const first = await resolver.resolveOwnedUserInstruction(input),
    second = await resolver.resolveOwnedUserInstruction(input);
  expect(first).toEqual({
    ok: true,
    instruction: {
      messageId: 'human',
      text: 'Executing-turn original',
      createdAt: '2026-10-24T00:00:00.000Z',
    },
  });
  expect(second).toEqual(first);
});
test.each([
  { isTemporary: true },
  { unfinished: true },
  { error: true },
  { createdAt: undefined },
  { subagentTask: { attemptKey: 'control', status: 'cancelled' } },
  { subagentTriggerProjection: { sourceType: 'control' } },
  { privacyRevision: 'private-row' },
])('refuses every nondurable/control human source in both readers: %j', async (change) => {
  await messages.create([
    record('human', { isCreatedByUser: true, text: 'Human', ...change }),
    record('assistant', { text: 'Assistant', parentMessageId: 'human' }),
  ]);
  expect(await resolver.resolveOwnedActionSource(scope)).toEqual({
    ok: false,
    error: { code: 'SOURCE_INCOMPLETE' },
  });
  expect(
    await resolver.resolveOwnedUserInstruction({
      tenantId: scope.tenantId,
      userId: scope.userId,
      conversationId: scope.conversationId,
      instructionMessageId: 'human',
    }),
  ).toEqual({ ok: false, error: { code: 'SOURCE_INCOMPLETE' } });
});
test('direct human reader cannot accept an assistant, another owner, or another tenant', async () => {
  await messages.create(record('assistant', { text: 'AI text' }));
  const input = {
    tenantId: scope.tenantId,
    userId: scope.userId,
    conversationId: scope.conversationId,
    instructionMessageId: 'assistant',
  };
  expect(await resolver.resolveOwnedUserInstruction(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_CHAIN_INVALID' },
  });
  expect(await resolver.resolveOwnedUserInstruction({ ...input, userId: 'other-owner' })).toEqual({
    ok: false,
    error: { code: 'SOURCE_NOT_FOUND' },
  });
  expect(
    await resolver.resolveOwnedUserInstruction({ ...input, tenantId: 'other-tenant' }),
  ).toEqual({ ok: false, error: { code: 'SOURCE_NOT_FOUND' } });
});

test('a caller cannot override an active tenant context in either source reader', async () => {
  const mismatch = { ...scope, tenantId: 'other-tenant' };
  expect(
    await tenantStorage.run({ tenantId: scope.tenantId }, () =>
      resolver.resolveOwnedActionSource(mismatch),
    ),
  ).toEqual({ ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } });
  expect(
    await tenantStorage.run({ tenantId: scope.tenantId }, () =>
      resolver.resolveOwnedUserInstruction({
        tenantId: 'other-tenant',
        userId: scope.userId,
        conversationId: scope.conversationId,
        instructionMessageId: 'human',
      }),
    ),
  ).toEqual({ ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } });
});
