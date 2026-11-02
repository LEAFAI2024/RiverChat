import { Readable } from 'node:stream';
import { readOwnedWhatsAppPhoto } from './photoSource';

const setup = () => {
  const source = {
    ok: true as const,
    image: { fileId: 'photo', mimeType: 'image/png' },
    nativeScope: { kind: 'tenant' as const, tenantId: 'tenant' },
    storage: { source: 'local', filepath: '/private/file' },
  };
  const reader = { resolveOwnedNativeInstructionImage: jest.fn(async () => source) };
  const input = {
    userId: 'user',
    conversationId: 'conversation',
    instructionMessageId: 'message',
    nativeTenantId: 'tenant',
    fileId: 'photo',
  };
  const authorize = jest.fn(async () => {});
  const open = jest.fn(async () => Readable.from([Buffer.from('image')]));
  const detect = jest.fn(async () => ({ mime: 'image/png' }));
  return { source, reader, input, authorize, open, detect, maxBytes: 100 };
};

test('reads only the verified native message image and rechecks authority', async () => {
  const options = setup();
  const result = await readOwnedWhatsAppPhoto(options);
  expect(result.bytes.toString()).toBe('image');
  expect(result.evidence.fileId).toBe('photo');
  expect(options.reader.resolveOwnedNativeInstructionImage).toHaveBeenCalledTimes(3);
  expect(options.open).toHaveBeenCalledWith(options.source.storage, undefined);
});

test('rejects a storage change before opening the file', async () => {
  const options = setup();
  options.reader.resolveOwnedNativeInstructionImage
    .mockResolvedValueOnce(options.source)
    .mockResolvedValueOnce({ ...options.source, storage: { source: 'local', filepath: '/other' } });
  await expect(readOwnedWhatsAppPhoto(options)).rejects.toMatchObject({
    code: 'WHATSAPP_PHOTO_SOURCE_CHANGED',
  });
  expect(options.open).not.toHaveBeenCalled();
});

test('rejects image replacement after approval', async () => {
  const options = setup();
  const { evidence } = await readOwnedWhatsAppPhoto(options);
  options.open.mockResolvedValue(Readable.from([Buffer.from('Image')]));
  await expect(readOwnedWhatsAppPhoto({ ...options, expected: evidence })).rejects.toMatchObject({
    code: 'WHATSAPP_PHOTO_CHANGED',
  });
});

test('rejects source scope outside the instruction tenant', async () => {
  const options = setup();
  options.reader.resolveOwnedNativeInstructionImage.mockResolvedValue({
    ...options.source,
    nativeScope: { kind: 'tenant', tenantId: 'other' },
  });
  await expect(readOwnedWhatsAppPhoto(options)).rejects.toMatchObject({
    code: 'WHATSAPP_PHOTO_SOURCE_CHANGED',
  });
  expect(options.open).not.toHaveBeenCalled();
});

test('cancels while the initial source lookup is pending without opening the image', async () => {
  const options = setup();
  let started!: () => void;
  const lookupStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  options.reader.resolveOwnedNativeInstructionImage.mockImplementationOnce(() => {
    started();
    return new Promise(() => {});
  });
  const controller = new AbortController();
  const result = readOwnedWhatsAppPhoto({ ...options, signal: controller.signal });
  await lookupStarted;
  controller.abort();
  await expect(result).rejects.toMatchObject({ code: 'WHATSAPP_PHOTO_READ_CANCELLED' });
  expect(options.reader.resolveOwnedNativeInstructionImage).toHaveBeenCalledTimes(1);
  expect(options.open).not.toHaveBeenCalled();
});

test('cancels while initial authorization is pending without looking up the source', async () => {
  const options = setup();
  let started!: () => void;
  let rejectLater!: (error: Error) => void;
  const authStarted = new Promise<void>((resolve) => {
    started = resolve;
  });
  options.authorize.mockImplementationOnce(() => {
    started();
    return new Promise((_resolve, reject) => {
      rejectLater = reject;
    });
  });
  const controller = new AbortController();
  const result = readOwnedWhatsAppPhoto({ ...options, signal: controller.signal });
  await authStarted;
  controller.abort();
  await expect(result).rejects.toMatchObject({ code: 'WHATSAPP_PHOTO_READ_CANCELLED' });
  rejectLater(new Error('late failure'));
  await Promise.resolve();
  expect(options.reader.resolveOwnedNativeInstructionImage).not.toHaveBeenCalled();
});
