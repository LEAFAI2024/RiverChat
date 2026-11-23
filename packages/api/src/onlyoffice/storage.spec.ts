import { createHash } from 'crypto';
import { tenantStorage } from '@librechat/data-schemas';
import type { OnlyOfficeSessionRecord } from './http';
import { createOnlyOfficeStorage, resolveOnlyOfficeDownloadUrl } from './storage';

describe('resolveOnlyOfficeDownloadUrl', () => {
  it('maps a signed public callback URL to the internal Docs service, preserving path and query', () => {
    expect(
      resolveOnlyOfficeDownloadUrl(
        'http://127.0.0.1:8092/cache/files/edited.docx?token=signed',
        'http://127.0.0.1:8092',
        'http://host.docker.internal:8092',
      ),
    ).toBe('http://host.docker.internal:8092/cache/files/edited.docx?token=signed');
  });

  it('keeps the public Docs URL when no internal URL is configured', () => {
    expect(
      resolveOnlyOfficeDownloadUrl(
        'https://docs.example.test/cache/edited.xlsx?token=signed',
        'https://docs.example.test',
      ),
    ).toBe('https://docs.example.test/cache/edited.xlsx?token=signed');
  });

  it('rejects callback URLs outside the configured public Docs origin', () => {
    expect(() =>
      resolveOnlyOfficeDownloadUrl(
        'http://attacker.example/cache/edited.docx',
        'http://127.0.0.1:8092',
        'http://host.docker.internal:8092',
      ),
    ).toThrow('ONLYOFFICE_CALLBACK_URL_INVALID');
  });

  it('rejects internal URLs containing credentials', () => {
    expect(() =>
      resolveOnlyOfficeDownloadUrl(
        'http://127.0.0.1:8092/cache/edited.docx',
        'http://127.0.0.1:8092',
        'http://user:password@host.docker.internal:8092',
      ),
    ).toThrow('ONLYOFFICE_INTERNAL_URL_INVALID');
  });
});

describe('FileX ONLYOFFICE source reads', () => {
  const bytes = Buffer.from('source workbook');
  const session = {
    sourceKind: 'filex',
    sourceBytes: bytes.length,
    sourceSha256: createHash('sha256').update(bytes).digest('hex'),
  } as OnlyOfficeSessionRecord;

  it('returns the currently authorized bytes when the saved content hash still matches', async () => {
    const readFilexSource = jest.fn().mockResolvedValue(bytes);
    const storage = createOnlyOfficeStorage({
      findFileById: jest.fn(),
      createFile: jest.fn(),
      getStrategyFunctions: jest.fn(),
      getFileStrategy: jest.fn(),
      readFilexSource,
    });

    await expect(storage.readSource({} as never, session)).resolves.toEqual(bytes);
    expect(readFilexSource).toHaveBeenCalledWith({}, session);
  });

  it('rejects a FileX source whose current content differs from the authorized snapshot', async () => {
    const storage = createOnlyOfficeStorage({
      findFileById: jest.fn(),
      createFile: jest.fn(),
      getStrategyFunctions: jest.fn(),
      getFileStrategy: jest.fn(),
      readFilexSource: jest.fn().mockResolvedValue(Buffer.from('changed workbook')),
    });

    await expect(storage.readSource({} as never, session)).rejects.toThrow(
      'ONLYOFFICE_SOURCE_REVISION_CHANGED',
    );
  });
});

it('persists a callback result in the authenticated Office session tenant', async () => {
  const createFile = jest.fn(async () => {
    expect(tenantStorage.getStore()).toMatchObject({
      tenantId: 'tenant-1',
      userId: 'user-1',
      nativeDataScope: { kind: 'tenant', tenantId: 'tenant-1' },
    });
    return { file_id: 'stored-copy' };
  });
  const storage = createOnlyOfficeStorage({
    findFileById: jest.fn(),
    createFile,
    getStrategyFunctions: () => ({ saveBuffer: async () => '/uploads/edited.xlsx' }),
    getFileStrategy: () => 'local',
  });
  const session = {
    sourceKind: 'filex',
    sourceFilename: 'Budget.xlsx',
    sourceFileId: 'source-1',
    userId: 'user-1',
    tenantId: 'tenant-1',
  } as OnlyOfficeSessionRecord;

  await expect(
    storage.saveEditedCopy({} as never, session, Buffer.from('edited'), true),
  ).resolves.toEqual({ fileId: expect.any(String) });
  expect(createFile).toHaveBeenCalledWith(
    expect.objectContaining({ tenantId: 'tenant-1', user: 'user-1' }),
    true,
  );
  expect(tenantStorage.getStore()).toBeUndefined();
});

it('stores edited CSV output as a separate text/csv copy', async () => {
  const createFile = jest.fn(async () => ({ file_id: 'stored-copy' }));
  const saveBuffer = jest.fn(async () => '/uploads/edited.csv');
  const storage = createOnlyOfficeStorage({
    findFileById: jest.fn(),
    createFile,
    getStrategyFunctions: () => ({ saveBuffer }),
    getFileStrategy: () => 'local',
  });
  const session = {
    sourceKind: 'filex',
    sourceFilename: 'report.csv',
    sourceFileId: 'source-1',
    userId: 'user-1',
  } as OnlyOfficeSessionRecord;

  await storage.saveEditedCopy({} as never, session, Buffer.from('a,b\n1,2\n'), true);

  expect(saveBuffer).toHaveBeenCalledWith(
    expect.objectContaining({ fileName: expect.stringMatching(/__Edited report\.csv$/) }),
  );
  expect(createFile).toHaveBeenCalledWith(
    expect.objectContaining({ filename: 'Edited report.csv', type: 'text/csv' }),
    true,
  );
});
