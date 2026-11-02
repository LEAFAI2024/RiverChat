import mongoose, { Schema } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  createOwnedNativeInstructionImageResolver,
  createOwnedNativeInstructionImageMethods,
} from './nativeActionSource';
import { applyTenantIsolation, _resetStrictCache } from '../models/plugins/tenantIsolation';
import { tenantStorage } from '../config/tenantContext';
import { createFileModel } from '../models/file';

interface Message {
  user: string;
  tenantId?: string;
  conversationId: string;
  messageId: string;
  text?: string;
  isCreatedByUser: boolean;
  unfinished: boolean;
  error: boolean;
  isTemporary: boolean;
  createdAt: Date;
  files?: unknown[];
}
interface Conversation {
  user: string;
  tenantId?: string;
  conversationId: string;
}
const db = new mongoose.Mongoose();
const messageSchema = new Schema<Message>({
  user: String,
  tenantId: String,
  conversationId: String,
  messageId: String,
  text: String,
  isCreatedByUser: Boolean,
  unfinished: Boolean,
  error: Boolean,
  isTemporary: Boolean,
  createdAt: Date,
  files: { type: [Schema.Types.Mixed], default: undefined },
});
const conversationSchema = new Schema<Conversation>({
  user: String,
  tenantId: String,
  conversationId: String,
});
applyTenantIsolation(messageSchema, 'native');
applyTenantIsolation(conversationSchema, 'native');
const messages = db.model<Message>('Message', messageSchema);
const conversations = db.model<Conversation>('Conversation', conversationSchema);
const files = createFileModel(db);
const reader = createOwnedNativeInstructionImageResolver({ messages, conversations, files });
const owner = new mongoose.Types.ObjectId();
const other = new mongoose.Types.ObjectId();
const input = {
  userId: owner.toString(),
  conversationId: 'conversation',
  instructionMessageId: 'message',
  fileId: 'photo',
};
const instruction = {
  user: input.userId,
  conversationId: input.conversationId,
  messageId: input.instructionMessageId,
  text: 'Send this image',
  isCreatedByUser: true,
  unfinished: false,
  error: false,
  isTemporary: false,
  createdAt: new Date('2026-10-25T00:00:00.000Z'),
  files: [{ file_id: input.fileId, filepath: '/untrusted', type: 'image/png' }],
};
let mongo: MongoMemoryServer;
const strict = process.env.TENANT_ISOLATION_STRICT;
async function seed(tenantId?: string) {
  const tenant = tenantId === undefined ? {} : { tenantId };
  await conversations.collection.insertOne({
    ...tenant,
    user: input.userId,
    conversationId: input.conversationId,
  });
  await messages.collection.insertOne({ ...tenant, ...instruction });
  await files.collection.insertOne({
    ...tenant,
    user: owner,
    file_id: input.fileId,
    type: 'image/png',
    filename: 'photo.png',
    filepath: '/private',
    source: 'local',
    bytes: 1,
    object: 'file',
  });
}
beforeAll(async () => {
  process.env.TENANT_ISOLATION_STRICT = 'false';
  _resetStrictCache();
  mongo = await MongoMemoryServer.create({ instance: { dbName: 'native_instruction_image_test' } });
  await db.connect(mongo.getUri());
});
afterEach(async () => {
  await Promise.all([
    messages.collection.deleteMany({}),
    conversations.collection.deleteMany({}),
    files.collection.deleteMany({}),
  ]);
});
afterAll(async () => {
  await db.disconnect();
  await mongo.stop();
  if (strict === undefined) delete process.env.TENANT_ISOLATION_STRICT;
  else process.env.TENANT_ISOLATION_STRICT = strict;
  _resetStrictCache();
});
test('returns only server-owned storage metadata from the exact owned file', async () => {
  await seed();
  const expected = {
    ok: true,
    image: { fileId: input.fileId, mimeType: 'image/png' },
    storage: { source: 'local', filepath: '/private' },
    nativeScope: { kind: 'unscoped', tenantId: null },
  };
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual(expected);
  expect(
    await createOwnedNativeInstructionImageMethods(db).resolveOwnedNativeInstructionImage(input),
  ).toEqual(expected);
});
test('returns recorded object metadata', async () => {
  await seed();
  await files.collection.updateOne(
    { file_id: input.fileId },
    { $set: { source: 's3', storageKey: 'private/key', storageRegion: 'region' } },
  );
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toMatchObject({
    ok: true,
    storage: {
      source: 's3',
      filepath: '/private',
      storageKey: 'private/key',
      storageRegion: 'region',
    },
  });
});
test.each([undefined, null])(
  'historical source %p uses the native image local strategy',
  async (source) => {
    await seed();
    await files.collection.updateOne(
      { file_id: input.fileId },
      source === undefined ? { $unset: { source: '' } } : { $set: { source } },
    );
    expect(await reader.resolveOwnedNativeInstructionImage(input)).toMatchObject({
      ok: true,
      storage: { source: 'local', filepath: '/private' },
    });
  },
);
test.each([
  ['unsupported source', { source: 'openai' }],
  ['unknown source', { source: 'unknown' }],
  ['empty source', { source: '' }],
  ['empty path', { filepath: '' }],
  ['empty key', { storageKey: '' }],
  ['null region', { storageRegion: null }],
])('rejects %s independently', async (_label, invalid) => {
  await seed();
  await files.collection.updateOne({ file_id: input.fileId }, { $set: invalid });
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_IMAGE_INVALID' },
  });
});
test('native tenant is distinct from the LEAF business tenant', async () => {
  await seed('native-a');
  const scoped = { ...input, nativeTenantId: 'native-a' };
  expect(
    await tenantStorage.run(
      {
        tenantId: 'business-a',
        userId: input.userId,
        nativeDataScope: { kind: 'tenant', tenantId: 'native-a' },
      },
      () => reader.resolveOwnedNativeInstructionImage(scoped),
    ),
  ).toMatchObject({ ok: true, nativeScope: { kind: 'tenant', tenantId: 'native-a' } });
  expect(
    await tenantStorage.run(
      {
        tenantId: 'business-a',
        userId: input.userId,
        nativeDataScope: { kind: 'tenant', tenantId: 'native-b' },
      },
      () => reader.resolveOwnedNativeInstructionImage(scoped),
    ),
  ).toEqual({ ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } });
});
test('missing native scope does not match a null tenant or another tenant', async () => {
  await seed();
  await files.collection.updateOne({ file_id: input.fileId }, { $set: { tenantId: null } });
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_IMAGE_NOT_FOUND' },
  });
  await files.collection.updateOne({ file_id: input.fileId }, { $set: { tenantId: 'other' } });
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_IMAGE_NOT_FOUND' },
  });
});
test.each(['userId', 'conversationId', 'instructionMessageId'] as const)(
  'refuses different %s',
  async (field) => {
    await seed();
    expect(
      await reader.resolveOwnedNativeInstructionImage({
        ...input,
        [field]: field === 'userId' ? other.toString() : 'other',
      }),
    ).toEqual({ ok: false, error: { code: 'SOURCE_NOT_FOUND' } });
  },
);
test('rejects absent source attachment and foreign file ownership', async () => {
  await seed();
  await messages.collection.updateOne(
    { messageId: input.instructionMessageId },
    { $set: { files: [{ file_id: 'different' }] } },
  );
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_IMAGE_NOT_FOUND' },
  });
  await messages.collection.updateOne(
    { messageId: input.instructionMessageId },
    { $set: { files: [{ file_id: input.fileId }] } },
  );
  await files.collection.updateOne({ file_id: input.fileId }, { $set: { user: other } });
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_IMAGE_NOT_FOUND' },
  });
});
test.each(['', ' photo', 'photo\0'])('rejects invalid file identifier %j', async (fileId) => {
  expect(await reader.resolveOwnedNativeInstructionImage({ ...input, fileId })).toEqual({
    ok: false,
    error: { code: 'SOURCE_CHAIN_INVALID' },
  });
});
test('an absent source attachment list and deleted file both fail', async () => {
  await seed();
  await messages.collection.updateOne(
    { messageId: input.instructionMessageId },
    { $unset: { files: '' } },
  );
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_IMAGE_NOT_FOUND' },
  });
  await messages.collection.updateOne(
    { messageId: input.instructionMessageId },
    { $set: { files: [{ file_id: input.fileId }] } },
  );
  await files.collection.deleteOne({ file_id: input.fileId });
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_IMAGE_NOT_FOUND' },
  });
});
test('a different instruction cannot supply the file reference', async () => {
  await seed();
  await messages.collection.updateOne(
    { messageId: input.instructionMessageId },
    { $set: { files: [] } },
  );
  await messages.collection.insertOne({ ...instruction, messageId: 'other-message' });
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_IMAGE_NOT_FOUND' },
  });
});
test('rejects a file owned by the same user in a different native tenant', async () => {
  await seed('native-a');
  await files.collection.updateOne({ file_id: input.fileId }, { $set: { tenantId: 'native-b' } });
  const result = await tenantStorage.run({ tenantId: 'native-a', userId: input.userId }, () =>
    reader.resolveOwnedNativeInstructionImage({ ...input, nativeTenantId: 'native-a' }),
  );
  expect(result).toEqual({ ok: false, error: { code: 'SOURCE_IMAGE_NOT_FOUND' } });
});
test('rejects duplicate source attachment IDs and duplicate owned file rows', async () => {
  await seed();
  await messages.collection.updateOne(
    { messageId: input.instructionMessageId },
    { $set: { files: [{ file_id: input.fileId }, { file_id: input.fileId }] } },
  );
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_IMAGE_INVALID' },
  });
  await messages.collection.updateOne(
    { messageId: input.instructionMessageId },
    { $set: { files: [{ file_id: input.fileId }] } },
  );
  await files.collection.insertOne({
    user: owner,
    file_id: input.fileId,
    type: 'image/png',
    filename: 'photo2.png',
    filepath: '/private2',
    bytes: 1,
    object: 'file',
  });
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_IMAGE_INVALID' },
  });
});
test('rejects non-image file record even when the message claims image', async () => {
  await seed();
  await files.collection.updateOne(
    { file_id: input.fileId },
    { $set: { type: 'application/pdf' } },
  );
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_IMAGE_INVALID' },
  });
});
test('rejects an expired attachment even while its message and file record remain', async () => {
  await seed();
  await files.collection.updateOne({ file_id: input.fileId }, { $set: { expiredAt: new Date(0) } });
  expect(await reader.resolveOwnedNativeInstructionImage(input)).toEqual({
    ok: false,
    error: { code: 'SOURCE_IMAGE_NOT_FOUND' },
  });
});
