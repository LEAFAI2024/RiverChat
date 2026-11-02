import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, realpath, rm, truncate, writeFile, readFile } from 'node:fs/promises';
import type { WhatsAppUploadTypeDetector } from './uploadSecurity';
import {
  inspectWhatsAppUpload,
  validateWhatsAppUploadFilename,
  WHATSAPP_DWG_MIME,
  WHATSAPP_UPLOAD_MAX_BYTES,
} from './uploadSecurity';

describe('WhatsApp DWG upload evidence', () => {
  let root: string;
  let id: string;
  let payload: string;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'whatsapp-dwg-upload-')));
    id = randomUUID();
    const directory = join(root, id);
    await mkdir(directory);
    payload = join(directory, 'payload');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test('recognizes supported DWG signatures as documents without trusting the multipart MIME', async () => {
    const bytes = Buffer.from('AC1032\0signature test bytes');
    await writeFile(payload, bytes);
    const detectFileType: WhatsAppUploadTypeDetector = jest.fn(async () => undefined);

    const evidence = await inspectWhatsAppUpload(root, id, detectFileType);

    expect(evidence).toMatchObject({
      mimeType: WHATSAPP_DWG_MIME,
      mediaType: 'document',
      byteLength: bytes.length,
    });
    expect(detectFileType).not.toHaveBeenCalled();
  });

  test('recognizes the valid DWG fixture and hashes its original bytes', async () => {
    const bytes = await readFile(join(__dirname, '__fixtures__', 'innerscene-flange-drawing.dwg'));
    await writeFile(payload, bytes);
    const detectFileType: WhatsAppUploadTypeDetector = jest.fn(async () => undefined);

    const evidence = await inspectWhatsAppUpload(root, id, detectFileType);

    expect(evidence).toMatchObject({
      mimeType: WHATSAPP_DWG_MIME,
      mediaType: 'document',
      byteLength: 27579,
      sha256: '68be6d5bad0ccc41ee454834d9118b8f8d18489c2c800c338d2202ff0770a3ee',
    });
    expect(detectFileType).not.toHaveBeenCalled();
    expect(() =>
      validateWhatsAppUploadFilename('innerscene-flange-drawing.dwg', evidence.mimeType),
    ).not.toThrow();
  });

  test.each([
    'AC1032\0signature test bytes',
    'AC1009\0signature test bytes',
    'AC1004\0signature test bytes',
    'AC1003\0signature test bytes',
    'AC1002\0signature test bytes',
  ])('recognizes supported DWG header %s', async (contents) => {
    await writeFile(payload, Buffer.from(contents));

    await expect(inspectWhatsAppUpload(root, id, async () => undefined)).resolves.toMatchObject({
      mimeType: WHATSAPP_DWG_MIME,
      mediaType: 'document',
    });
  });

  test.each([
    ['drawing.dwg', 'application/pdf'],
    ['drawing.pdf', WHATSAPP_DWG_MIME],
    ['drawing.DWG.exe', WHATSAPP_DWG_MIME],
  ])('rejects a DWG extension/MIME mismatch for %s', (filename, mimeType) => {
    expect(() => validateWhatsAppUploadFilename(filename, mimeType)).toThrow(
      'WHATSAPP_UPLOAD_TYPE_UNSUPPORTED',
    );
  });

  test.each([Buffer.alloc(0), Buffer.from('AC1099\0unsupported signature')])(
    'rejects empty or unsupported DWG bytes before upload acceptance',
    async (bytes) => {
      await writeFile(payload, bytes);
      await expect(inspectWhatsAppUpload(root, id, async () => undefined)).rejects.toThrow(
        bytes.length === 0 ? 'WHATSAPP_UPLOAD_BYTES_INVALID' : 'WHATSAPP_UPLOAD_TYPE_UNSUPPORTED',
      );
    },
  );

  test('rejects uploads above the shared size limit before signature detection', async () => {
    await writeFile(payload, Buffer.from('AC1032'));
    await truncate(payload, WHATSAPP_UPLOAD_MAX_BYTES + 1);
    const detectFileType = jest.fn(async () => undefined);

    await expect(inspectWhatsAppUpload(root, id, detectFileType)).rejects.toThrow(
      'WHATSAPP_UPLOAD_BYTES_INVALID',
    );
    expect(detectFileType).not.toHaveBeenCalled();
  });
});
