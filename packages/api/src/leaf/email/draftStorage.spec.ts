import { Readable } from 'node:stream';
import { createDraftStorageReader } from './draftStorage';

const scope = {
  tenantId: 'tenant',
  userId: 'owner',
  projectId: 'project',
  conversationId: 'conversation',
};
const ref = { fileId: 'file', version: 'v1' };
const source = {
  ...ref,
  filename: 'x.txt',
  contentType: 'text/plain',
  bytes: 3,
  storage: { source: 'local', filepath: '/synthetic/private' },
};

it('returns only bytes after scoped lookup, bounded storage read and authorization recheck', async () => {
  const lookup = jest.fn().mockResolvedValue(source);
  const authorizeProject = jest.fn().mockResolvedValue(true);
  const openStorage = jest.fn().mockResolvedValue(Readable.from([Buffer.from('abc')]));
  const read = createDraftStorageReader({ lookup, authorizeProject, openStorage });
  const snapshot = await read(scope, ref, 3);
  expect(snapshot).toEqual({
    ...ref,
    filename: 'x.txt',
    contentType: 'text/plain',
    content: Buffer.from('abc'),
  });
  expect(snapshot).not.toHaveProperty('storage');
  expect(openStorage).toHaveBeenCalledWith(scope, source.storage, undefined);
  expect(lookup).toHaveBeenCalledTimes(2);
  expect(authorizeProject).toHaveBeenCalledTimes(2);
});

it('rejects missing access, changed file metadata and a truncated storage object', async () => {
  const lookup = jest.fn().mockResolvedValue(source);
  const authorizeProject = jest.fn().mockResolvedValue(true);
  const openStorage = jest.fn().mockImplementation(async () => Readable.from([Buffer.from('abc')]));
  const read = createDraftStorageReader({ lookup, authorizeProject, openStorage });
  authorizeProject.mockResolvedValueOnce(false);
  await expect(read(scope, ref, 3)).rejects.toThrow('EMAIL_DRAFT_FILE_DENIED');
  expect(openStorage).not.toHaveBeenCalled();
  lookup
    .mockResolvedValueOnce(source)
    .mockResolvedValueOnce({ ...source, storage: { ...source.storage, filepath: '/changed' } });
  await expect(read(scope, ref, 3)).rejects.toThrow('EMAIL_DRAFT_FILE_DENIED');
  openStorage.mockResolvedValueOnce(Readable.from([Buffer.from('a')]));
  await expect(read(scope, ref, 3)).rejects.toThrow('EMAIL_DRAFT_FILE_DENIED');
  authorizeProject.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(read(scope, ref, 3)).rejects.toThrow('EMAIL_DRAFT_FILE_DENIED');
});

it('stops after a metadata lookup is cancelled without opening storage or reauthorizing', async () => {
  const controller = new AbortController();
  const lookup = jest.fn(async () => {
    controller.abort();
    return null;
  });
  const authorizeProject = jest.fn().mockResolvedValue(true);
  const openStorage = jest.fn();
  const read = createDraftStorageReader({ lookup, authorizeProject, openStorage });

  await expect(read(scope, ref, 3, controller.signal)).rejects.toThrow('EMAIL_DRAFT_CANCELLED');
  expect(openStorage).not.toHaveBeenCalled();
  expect(authorizeProject).toHaveBeenCalledTimes(1);
});

it('does not return bytes if cancelled during the final metadata lookup', async () => {
  const controller = new AbortController();
  const lookup = jest
    .fn()
    .mockResolvedValueOnce(source)
    .mockImplementationOnce(async () => {
      controller.abort();
      return source;
    });
  const authorizeProject = jest.fn().mockResolvedValue(true);
  const openStorage = jest.fn().mockResolvedValue(Readable.from([Buffer.from('abc')]));
  const read = createDraftStorageReader({ lookup, authorizeProject, openStorage });

  await expect(read(scope, ref, 3, controller.signal)).rejects.toThrow('EMAIL_DRAFT_CANCELLED');
  expect(authorizeProject).toHaveBeenCalledTimes(1);
});
