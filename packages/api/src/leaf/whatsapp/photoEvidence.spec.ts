import { PassThrough, Readable } from 'node:stream';
import { readWhatsAppActionPhoto } from './photoEvidence';

const input = () => {
  const authorize = jest.fn(async () => {});
  const open = jest.fn(async () => Readable.from([Buffer.from('synthetic-image')]));
  const detect = jest.fn(async () => ({ mime: 'image/png' }));
  return {
    fileId: 'owned-image',
    declaredMimeType: 'image/png',
    maxBytes: 100,
    authorize,
    open,
    detect,
  };
};

test('records exact image bytes and rechecks source authority', async () => {
  const options = input();
  const result = await readWhatsAppActionPhoto(options);
  expect(result.bytes).toEqual(Buffer.from('synthetic-image'));
  expect(result.evidence).toMatchObject({
    fileId: 'owned-image',
    mimeType: 'image/png',
    byteLength: 15,
  });
  expect(result.evidence.sha256).toBe(
    '6f252e1d85c9df6308cbb574aa764fcb8d35d477e9cca0adfa6257617f1fffd7',
  );
  expect(options.authorize).toHaveBeenCalledTimes(2);
});

test('same-length replacement cannot pass approved image evidence', async () => {
  const options = input();
  const { evidence } = await readWhatsAppActionPhoto(options);
  options.open.mockResolvedValue(Readable.from([Buffer.from('synthetic-imagE')]));
  await expect(readWhatsAppActionPhoto({ ...options, expected: evidence })).rejects.toMatchObject({
    code: 'WHATSAPP_PHOTO_CHANGED',
  });
});

test('rejects an image if authorization is revoked while reading', async () => {
  const options = input();
  options.authorize.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('REVOKED'));
  await expect(readWhatsAppActionPhoto(options)).rejects.toThrow('REVOKED');
});

test('rejects oversized, empty and non-image input', async () => {
  const options = input();
  await expect(readWhatsAppActionPhoto({ ...options, maxBytes: 2 })).rejects.toMatchObject({
    code: 'WHATSAPP_PHOTO_TOO_LARGE',
  });
  options.open.mockResolvedValueOnce(Readable.from([]));
  await expect(readWhatsAppActionPhoto(options)).rejects.toMatchObject({
    code: 'WHATSAPP_PHOTO_READ_INVALID',
  });
  options.detect.mockResolvedValueOnce({ mime: 'application/pdf' });
  await expect(readWhatsAppActionPhoto(options)).rejects.toMatchObject({
    code: 'WHATSAPP_PHOTO_TYPE_UNSUPPORTED',
  });
});

test('an aborted operation never opens the source', async () => {
  const options = input();
  const controller = new AbortController();
  controller.abort();
  await expect(
    readWhatsAppActionPhoto({ ...options, signal: controller.signal }),
  ).rejects.toThrow();
  expect(options.open).not.toHaveBeenCalled();
});

test('rejects image metadata which does not match actual detected bytes', async () => {
  const options = input();
  options.detect.mockResolvedValueOnce({ mime: 'image/jpeg' });
  await expect(readWhatsAppActionPhoto(options)).rejects.toMatchObject({
    code: 'WHATSAPP_PHOTO_TYPE_UNSUPPORTED',
  });
});

test('cancelling while reading closes the source stream', async () => {
  const options = input();
  const stream = new PassThrough();
  options.open.mockResolvedValueOnce(stream);
  const controller = new AbortController();
  const result = readWhatsAppActionPhoto({ ...options, signal: controller.signal });
  await Promise.resolve();
  await Promise.resolve();
  controller.abort();
  await expect(result).rejects.toThrow();
  expect(stream.destroyed).toBe(true);
});

test('passes cancellation to storage and image detection adapters', async () => {
  const options = input();
  const controller = new AbortController();
  await readWhatsAppActionPhoto({ ...options, signal: controller.signal });
  expect(options.authorize).toHaveBeenCalledWith(controller.signal);
  expect(options.open).toHaveBeenCalledWith(controller.signal);
  expect(options.detect).toHaveBeenCalledWith(expect.any(Buffer), controller.signal);
});

test('cancellation interrupts a stalled open and disposes a late stream', async () => {
  const options = input();
  let finish!: (stream: Readable) => void;
  options.open.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const controller = new AbortController();
  const result = readWhatsAppActionPhoto({ ...options, signal: controller.signal });
  while (!finish) await Promise.resolve();
  controller.abort();
  await expect(result).rejects.toMatchObject({ code: 'WHATSAPP_PHOTO_READ_CANCELLED' });
  const late = Readable.from([Buffer.from('late')]);
  finish(late);
  await Promise.resolve();
  expect(late.destroyed).toBe(true);
});

test('cancellation interrupts stalled image detection and closes its stream', async () => {
  const options = input();
  const stream = new PassThrough({ autoDestroy: false });
  const streamError = jest.fn();
  stream.on('error', streamError);
  stream.end(Buffer.from('synthetic-image'));
  options.open.mockResolvedValueOnce(stream);
  let started = false;
  options.detect.mockImplementationOnce(() => {
    started = true;
    return new Promise(() => {});
  });
  const controller = new AbortController();
  const result = readWhatsAppActionPhoto({ ...options, signal: controller.signal });
  while (!started) await new Promise<void>((resolve) => setImmediate(resolve));
  controller.abort();
  await expect(result).rejects.toMatchObject({ code: 'WHATSAPP_PHOTO_READ_CANCELLED' });
  expect(stream.destroyed).toBe(true);
  expect(streamError).not.toHaveBeenCalled();
});

test('an oversized stream is destroyed without reading remaining content', async () => {
  const options = input();
  const stream = Readable.from([Buffer.from('synthetic-image')]);
  options.open.mockResolvedValueOnce(stream);
  await expect(readWhatsAppActionPhoto({ ...options, maxBytes: 2 })).rejects.toMatchObject({
    code: 'WHATSAPP_PHOTO_TOO_LARGE',
  });
  expect(stream.destroyed).toBe(true);
  expect(options.detect).not.toHaveBeenCalled();
});

test('storage errors are not converted into missing or successful images', async () => {
  const options = input();
  options.open.mockResolvedValueOnce(
    Readable.from(
      (async function* () {
        yield Buffer.alloc(0);
        throw new Error('STORAGE_FAILED');
      })(),
    ),
  );
  await expect(readWhatsAppActionPhoto(options)).rejects.toThrow('STORAGE_FAILED');
});
