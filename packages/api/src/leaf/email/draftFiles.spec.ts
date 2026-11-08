import { Readable } from 'node:stream';
import { createDraftFileResolver, createDraftFileStreamReader } from './draftFiles';
import { PRIVATE_DRAFT_MIME_MAX_BYTES } from './draftMime';

const scope = {
  tenantId: 'tenant',
  userId: 'owner',
  projectId: 'project',
  conversationId: 'conversation',
};
const ref = { fileId: 'file', version: 'v1' };

it('reads an authorized file stream within the limit and closes it', async () => {
  const stream = Readable.from([Buffer.from('ab'), Buffer.from('cd')]);
  const openAuthorized = jest
    .fn()
    .mockResolvedValue({ ...ref, filename: 'x.txt', contentType: 'text/plain', stream });
  const read = createDraftFileStreamReader({ openAuthorized });
  expect((await read(scope, ref, 4))?.content.toString()).toBe('abcd');
  expect(openAuthorized).toHaveBeenCalledWith(scope, ref, undefined);
  expect(stream.destroyed).toBe(true);
});

it('closes streams for oversized files, changed versions and cancellation', async () => {
  const stream = Readable.from([Buffer.from('abc'), Buffer.from('def')]);
  const openAuthorized = jest
    .fn()
    .mockResolvedValue({ ...ref, filename: 'x', contentType: 'text/plain', stream });
  const read = createDraftFileStreamReader({ openAuthorized });
  await expect(read(scope, ref, 4)).rejects.toThrow('EMAIL_DRAFT_INVALID');
  expect(stream.destroyed).toBe(true);
  const changed = Readable.from([Buffer.from('x')]);
  openAuthorized.mockResolvedValueOnce({
    ...ref,
    version: 'v2',
    filename: 'x',
    contentType: 'text/plain',
    stream: changed,
  });
  await expect(read(scope, ref, 4)).rejects.toThrow('EMAIL_DRAFT_FILE_DENIED');
  expect(changed.destroyed).toBe(true);
  const controller = new AbortController();
  controller.abort();
  await expect(read(scope, ref, 4, controller.signal)).rejects.toThrow('EMAIL_DRAFT_CANCELLED');
});

it('interrupts an in-progress file read when cancelled', async () => {
  const stream = new Readable({ read() {} });
  const read = createDraftFileStreamReader({
    openAuthorized: async () => ({ ...ref, filename: 'x', contentType: 'text/plain', stream }),
  });
  const controller = new AbortController();
  const pending = read(scope, ref, 4, controller.signal);
  await Promise.resolve();
  controller.abort();
  await expect(pending).rejects.toThrow('EMAIL_DRAFT_CANCELLED');
  expect(stream.destroyed).toBe(true);
});

it('reports cancellation when an opener returns no file after cancellation', async () => {
  const controller = new AbortController();
  const read = createDraftFileStreamReader({
    openAuthorized: async () => {
      controller.abort();
      return null;
    },
  });
  await expect(read(scope, ref, 4, controller.signal)).rejects.toThrow('EMAIL_DRAFT_CANCELLED');
});

it('binds file bytes and metadata to a verified owner and immutable content digest', async () => {
  const source = Buffer.from('synthetic attachment');
  const readAuthorized = jest.fn().mockResolvedValue({
    ...ref,
    filename: 'file.txt',
    contentType: 'text/plain',
    content: source,
    internalPath: '/synthetic/private/path',
  });
  const isAuthorized = jest.fn().mockResolvedValue(true);
  const resolve = createDraftFileResolver({ readAuthorized, isAuthorized });
  const result = await resolve(scope, [ref]);
  expect(readAuthorized).toHaveBeenCalledWith(scope, ref, expect.any(Number), undefined);
  expect(isAuthorized).toHaveBeenCalledWith(scope, result.manifest, undefined);
  expect(result.files[0]).not.toHaveProperty('internalPath');
  expect(result.manifest[0]).toMatchObject({
    ...ref,
    size: source.length,
    sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  source.fill(0);
  expect(result.files[0].content.toString()).toBe('synthetic attachment');
});

it('rejects a provider response above the permitted byte limit before returning it', async () => {
  const readAuthorized = jest.fn().mockResolvedValue({
    ...ref,
    filename: 'x',
    contentType: 'text/plain',
    content: Buffer.alloc(PRIVATE_DRAFT_MIME_MAX_BYTES + 1),
  });
  const isAuthorized = jest.fn().mockResolvedValue(true);
  await expect(
    createDraftFileResolver({ readAuthorized, isAuthorized })(scope, [ref]),
  ).rejects.toThrow('EMAIL_DRAFT_INVALID');
  expect(isAuthorized).not.toHaveBeenCalled();
});

it('does not process a file or start final authorization when reading was cancelled', async () => {
  const controller = new AbortController();
  const readAuthorized = jest.fn(async () => {
    controller.abort();
    return null;
  });
  const isAuthorized = jest.fn();
  const resolve = createDraftFileResolver({ readAuthorized, isAuthorized });
  await expect(resolve(scope, [ref], controller.signal)).rejects.toThrow('EMAIL_DRAFT_CANCELLED');
  expect(isAuthorized).not.toHaveBeenCalled();
});

it('rejects foreign or changed versions, duplicate references and revoked access', async () => {
  const readAuthorized = jest.fn().mockResolvedValue(null);
  const isAuthorized = jest.fn().mockResolvedValue(true);
  const resolve = createDraftFileResolver({ readAuthorized, isAuthorized });
  await expect(resolve(scope, [ref])).rejects.toThrow('EMAIL_DRAFT_FILE_DENIED');
  readAuthorized.mockResolvedValue({
    ...ref,
    version: 'v2',
    filename: 'x',
    contentType: 'text/plain',
    content: Buffer.from('x'),
  });
  await expect(resolve(scope, [ref])).rejects.toThrow('EMAIL_DRAFT_FILE_DENIED');
  await expect(resolve(scope, [ref, ref])).rejects.toThrow();
  readAuthorized.mockResolvedValue({
    ...ref,
    filename: 'x',
    contentType: 'text/plain',
    content: Buffer.from('x'),
  });
  isAuthorized.mockResolvedValue(false);
  await expect(resolve(scope, [ref])).rejects.toThrow('EMAIL_DRAFT_FILE_DENIED');
});
