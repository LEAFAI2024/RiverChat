import mongoose from 'mongoose';
import { Readable } from 'node:stream';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createModels, createPrivateDraftFileLookup, tenantStorage } from '@librechat/data-schemas';
import { createDraftStorageReader } from './draftStorage';

const model = createModels(mongoose).File;
const lookup = createPrivateDraftFileLookup(model);
const scope = {
  tenantId: 'tenant',
  userId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
  projectId: 'project',
  conversationId: 'conversation',
};
let mongo: MongoMemoryServer | undefined;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});
afterAll(async () => {
  try {
    await mongoose.disconnect();
  } finally {
    await mongo?.stop();
  }
});

it('rejects another owner and a file that expires during reading', async () => {
  const owner = { tenantId: scope.tenantId, userId: scope.userId };
  await tenantStorage.run(owner, async () => {
    const file = await model.create({
      user: scope.userId,
      conversationId: scope.conversationId,
      file_id: 'file',
      filename: 'test.txt',
      type: 'text/plain',
      filepath: `/uploads/${scope.userId}/test.txt`,
      bytes: 3,
    });
    if (!(file.updatedAt instanceof Date)) throw new Error('File timestamp missing');
    const ref = { fileId: file.file_id, version: file.updatedAt.toISOString() };
    const openStorage = jest
      .fn()
      .mockImplementation(async () => Readable.from([Buffer.from('abc')]));
    const authorizeProject = jest.fn().mockResolvedValue(true);
    const read = createDraftStorageReader({ lookup, authorizeProject, openStorage });
    expect((await read(scope, ref, 3)).content.toString()).toBe('abc');
    const other = { ...scope, userId: 'bbbbbbbbbbbbbbbbbbbbbbbb' };
    await tenantStorage.run({ tenantId: other.tenantId, userId: other.userId }, async () => {
      await expect(read(other, ref, 3)).rejects.toThrow('EMAIL_DRAFT_FILE_DENIED');
    });
    expect(openStorage).toHaveBeenCalledTimes(1);
    openStorage.mockImplementationOnce(async () => {
      await model.collection.updateOne({ _id: file._id }, { $set: { expiredAt: new Date(0) } });
      return Readable.from([Buffer.from('abc')]);
    });
    await expect(read(scope, ref, 3)).rejects.toThrow('EMAIL_DRAFT_FILE_DENIED');
    await expect(read(scope, ref, 3)).rejects.toThrow('EMAIL_DRAFT_FILE_DENIED');
    expect(openStorage).toHaveBeenCalledTimes(2);
  });
});
