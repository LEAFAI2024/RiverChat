import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createPrivateDraftFileLookup } from './privateDraftFile';
import { tenantStorage } from '../config/tenantContext';
import { createFileModel } from '../models/file';

const db = mongoose;
const model = createFileModel(mongoose);
const lookup = createPrivateDraftFileLookup(model);
const scope = {
  tenantId: 'tenant',
  userId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  conversationId: 'private-conversation',
};
const ref = { fileId: 'file', version: '2026-11-01T00:00:00.000Z' };
let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await db.connect(mongo.getUri());
});
afterEach(async () => {
  await model.collection.deleteMany({});
});
afterAll(async () => {
  await db.disconnect();
  await mongo.stop();
});

it('returns only the exact owned, current, unexpired conversation file', async () => {
  await model.collection.insertOne({
    tenantId: scope.tenantId,
    user: new mongoose.Types.ObjectId(scope.userId),
    conversationId: scope.conversationId,
    file_id: ref.fileId,
    updatedAt: new Date(ref.version),
    filename: 'test.txt',
    type: 'text/plain',
    source: 'local',
    filepath: `/uploads/${scope.userId}/test.txt`,
    bytes: 2,
  });
  const otherUser = 'bbbbbbbbbbbbbbbbbbbbbbbb';
  await tenantStorage.run({ ...scope, userId: otherUser }, async () => {
    expect(await lookup({ ...scope, userId: otherUser }, ref)).toBeNull();
  });
  await tenantStorage.run(scope, async () => {
    expect(await lookup(scope, ref)).toMatchObject({
      fileId: ref.fileId,
      version: ref.version,
      filename: 'test.txt',
    });
    expect(await lookup({ ...scope, conversationId: 'other' }, ref)).toBeNull();
    expect(await lookup(scope, { ...ref, version: '2026-11-02T00:00:00.000Z' })).toBeNull();
    await expect(lookup({ ...scope, userId: 'bbbbbbbbbbbbbbbbbbbbbbbb' }, ref)).rejects.toThrow(
      'EMAIL_DRAFT_FILE_DENIED',
    );
    await expect(lookup({ ...scope, tenantId: 'other' }, ref)).rejects.toThrow(
      'EMAIL_DRAFT_FILE_DENIED',
    );
    await model.collection.updateOne({ file_id: ref.fileId }, { $set: { expiredAt: new Date(0) } });
    expect(await lookup(scope, ref)).toBeNull();
  });
});

it('refuses ambiguous records and malformed versions', async () => {
  const record = {
    tenantId: scope.tenantId,
    user: new mongoose.Types.ObjectId(scope.userId),
    conversationId: scope.conversationId,
    file_id: ref.fileId,
    updatedAt: new Date(ref.version),
    filename: 'test.txt',
    type: 'text/plain',
    source: 'local',
    filepath: `/uploads/${scope.userId}/test.txt`,
    bytes: 2,
  };
  await model.collection.insertMany([{ ...record }, { ...record }]);
  await tenantStorage.run(scope, async () => {
    expect(await lookup(scope, ref)).toBeNull();
    await expect(lookup(scope, { ...ref, version: 'not-a-date' })).rejects.toThrow(
      'EMAIL_DRAFT_FILE_DENIED',
    );
  });
});

it('can read a file created through the real model with its generated timestamp', async () => {
  await tenantStorage.run(scope, async () => {
    const file = await model.create({
      user: scope.userId,
      conversationId: scope.conversationId,
      file_id: 'model-created',
      filename: 'real-model.txt',
      type: 'text/plain',
      filepath: `/uploads/${scope.userId}/real-model.txt`,
      bytes: 2,
    });
    if (!(file.updatedAt instanceof Date)) throw new Error('File timestamp missing');
    const result = await lookup(scope, {
      fileId: file.file_id,
      version: file.updatedAt.toISOString(),
    });
    expect(result).toMatchObject({ fileId: 'model-created', filename: 'real-model.txt' });
  });
});

it.each([
  '/etc/passwd',
  '/uploads/bbbbbbbbbbbbbbbbbbbbbbbb/test.txt',
  `/uploads/${scope.userId}/../other.txt`,
  `/uploads/${scope.userId}/nested/other.txt`,
  `/uploads/${scope.userId}/..\\other.txt`,
  `/uploads/${scope.userId}/file.txt?x=1`,
  `/uploads/${scope.userId}/file.txt?v=1&other=2`,
  `/uploads/${scope.userId}/file.txt?v=1\n`,
  `/uploads/${scope.userId}/../other.txt?v=123`,
])('rejects local metadata pointing outside the owner file layout: %s', async (filepath) => {
  await tenantStorage.run(scope, async () => {
    const file = await model.create({
      user: scope.userId,
      conversationId: scope.conversationId,
      file_id: 'file',
      filename: 'test.txt',
      type: 'text/plain',
      source: 'local',
      filepath,
      bytes: 2,
    });
    if (!(file.updatedAt instanceof Date)) throw new Error('File timestamp missing');
    expect(
      await lookup(scope, { fileId: file.file_id, version: file.updatedAt.toISOString() }),
    ).toBeNull();
  });
});

it('accepts the existing numeric cache-busting suffix for an owned local file', async () => {
  await tenantStorage.run(scope, async () => {
    const file = await model.create({
      user: scope.userId,
      conversationId: scope.conversationId,
      file_id: 'image',
      filename: 'image.png',
      type: 'image/png',
      source: 'local',
      filepath: `/images/${scope.userId}/image.png?v=1794069742000`,
      bytes: 2,
    });
    if (!(file.updatedAt instanceof Date)) throw new Error('File timestamp missing');
    const result = await lookup(scope, {
      fileId: file.file_id,
      version: file.updatedAt.toISOString(),
    });
    expect(result?.storage.filepath).toBe(`/images/${scope.userId}/image.png?v=1794069742000`);
  });
});

it.each(['local', 'text'])(
  'rejects a %s storage key that overrides an owned filepath',
  async (source) => {
    await tenantStorage.run(scope, async () => {
      const file = await model.create({
        user: scope.userId,
        conversationId: scope.conversationId,
        file_id: 'file',
        filename: 'test.txt',
        type: 'text/plain',
        source,
        filepath: `/uploads/${scope.userId}/test.txt`,
        storageKey: '/other/private-file',
        bytes: 2,
      });
      if (!(file.updatedAt instanceof Date)) throw new Error('File timestamp missing');
      expect(
        await lookup(scope, { fileId: file.file_id, version: file.updatedAt.toISOString() }),
      ).toBeNull();
    });
  },
);
