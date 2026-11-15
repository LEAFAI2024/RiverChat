import { beginOnlyOfficeFilexSave, dataService } from 'librechat-data-provider';
import { saveOfficeResultToFilex } from '../officeFilexSave';

let mockSessionCurrent = true;
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  beginOnlyOfficeFilexSave: jest.fn(),
}));
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId }),
  isLeafSessionCurrent: () => mockSessionCurrent,
}));

const input = () => ({
  userId: 'user-1',
  projectId: '764',
  resourceId: 'resource-1',
  sourcePath: 'Documents/report.xlsx',
  resultFileId: 'result-1',
  sessionId: 'session-1',
  signal: new AbortController().signal,
});

beforeEach(() => {
  mockSessionCurrent = true;
  jest.restoreAllMocks();
  jest.mocked(beginOnlyOfficeFilexSave).mockResolvedValue({
    operationId: '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
    destinationPath: 'Documents/Edited result-1 report.xlsx',
    status: 'pending',
  });
  Object.defineProperty(crypto, 'randomUUID', {
    configurable: true,
    value: () => '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
  });
  Object.defineProperty(File.prototype, 'arrayBuffer', {
    configurable: true,
    value: async () => new Uint8Array([1, 2, 3]).buffer,
  });
  Object.defineProperty(crypto, 'subtle', {
    configurable: true,
    value: { digest: jest.fn(async () => new Uint8Array(32).fill(0xaa).buffer) },
  });
});

it('uploads the exact confirmed result beside the original and verifies its receipt', async () => {
  const download = jest.spyOn(dataService, 'getFileDownload').mockResolvedValue({
    data: new Blob(['abc'], { type: 'application/octet-stream' }),
  } as never);
  const upload = jest.spyOn(dataService, 'uploadFilexFile').mockResolvedValue({
    name: 'Edited result-1 report.xlsx',
    path: 'Documents/Edited result-1 report.xlsx',
    size: 3,
    sha256: 'aa'.repeat(32),
  });
  const request = input();

  const receipt = await saveOfficeResultToFilex(request);
  expect(download).toHaveBeenCalledWith('user-1', 'result-1');
  expect(upload).toHaveBeenCalledWith(
    '764',
    'resource-1',
    expect.objectContaining({ name: 'Edited result-1 report.xlsx', size: 3 }),
    'Documents/Edited result-1 report.xlsx',
    request.signal,
    {
      operationId: '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
      sessionId: 'session-1',
      currentSessionId: 'session-1',
    },
  );
  expect(receipt.receipt.path).toBe('Documents/Edited result-1 report.xlsx');
});

it('does not upload when operation registration fails', async () => {
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['abc']) } as never);
  jest.mocked(beginOnlyOfficeFilexSave).mockRejectedValueOnce(new Error('registration failed'));
  const upload = jest.spyOn(dataService, 'uploadFilexFile');
  await expect(saveOfficeResultToFilex(input())).rejects.toThrow('registration failed');
  expect(upload).not.toHaveBeenCalled();
});

it('does not upload when the server registers a different destination', async () => {
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['abc']) } as never);
  jest.mocked(beginOnlyOfficeFilexSave).mockResolvedValueOnce({
    operationId: '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
    destinationPath: 'Other/report.xlsx',
    status: 'pending',
  });
  const upload = jest.spyOn(dataService, 'uploadFilexFile');
  await expect(saveOfficeResultToFilex(input())).rejects.toThrow(
    'ONLYOFFICE_FILEX_SAVE_UNCONFIRMED',
  );
  expect(upload).not.toHaveBeenCalled();
});

it('uses the server operation ID if another request registered the save first', async () => {
  const registeredId = 'ae2dfef6-6891-4687-934b-d44a53c69db5';
  jest.mocked(beginOnlyOfficeFilexSave).mockResolvedValueOnce({
    operationId: registeredId,
    destinationPath: 'Documents/Edited result-1 report.xlsx',
    status: 'pending',
  });
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['abc']) } as never);
  const upload = jest.spyOn(dataService, 'uploadFilexFile').mockResolvedValue({
    name: 'Edited result-1 report.xlsx',
    path: 'Documents/Edited result-1 report.xlsx',
    size: 3,
    sha256: 'aa'.repeat(32),
  });
  await saveOfficeResultToFilex(input());
  expect(upload).toHaveBeenCalledWith(
    '764',
    'resource-1',
    expect.any(File),
    'Documents/Edited result-1 report.xlsx',
    expect.anything(),
    { operationId: registeredId, sessionId: 'session-1', currentSessionId: 'session-1' },
  );
});

it('rejects a pending operation if its saved content does not match', async () => {
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['abc']) } as never);
  const upload = jest.spyOn(dataService, 'uploadFilexFile');
  await expect(
    saveOfficeResultToFilex({
      ...input(),
      pendingOperation: {
        sessionId: 'session-1',
        operationId: '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
        resultFileId: 'result-1',
        destinationPath: 'Documents/Edited result-1 report.xlsx',
        sha256: 'bb'.repeat(32),
        bytes: 3,
        status: 'pending',
      },
    }),
  ).rejects.toThrow('ONLYOFFICE_FILEX_SAVE_UNCONFIRMED');
  expect(upload).not.toHaveBeenCalled();
});

it('uses the original session when resuming a previous save', async () => {
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['abc']) } as never);
  const upload = jest.spyOn(dataService, 'uploadFilexFile').mockResolvedValue({
    name: 'Edited result-1 report.xlsx',
    path: 'Documents/Edited result-1 report.xlsx',
    size: 3,
    sha256: 'aa'.repeat(32),
  });
  await saveOfficeResultToFilex({
    ...input(),
    pendingOperation: {
      sessionId: 'old-session',
      operationId: '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
      resultFileId: 'result-1',
      destinationPath: 'Documents/Edited result-1 report.xlsx',
      sha256: 'aa'.repeat(32),
      bytes: 3,
      status: 'pending',
    },
  });
  expect(beginOnlyOfficeFilexSave).toHaveBeenCalledWith(
    'old-session',
    expect.any(Object),
    expect.anything(),
  );
  expect(upload).toHaveBeenCalledWith(
    '764',
    'resource-1',
    expect.any(File),
    'Documents/Edited result-1 report.xlsx',
    expect.anything(),
    {
      operationId: '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
      sessionId: 'old-session',
      currentSessionId: 'session-1',
    },
  );
});

it('recovers a completed operation without uploading a second copy', async () => {
  const download = jest.spyOn(dataService, 'getFileDownload');
  const upload = jest.spyOn(dataService, 'uploadFilexFile');
  const saved = await saveOfficeResultToFilex({
    ...input(),
    pendingOperation: {
      sessionId: 'old-session',
      operationId: '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
      resultFileId: 'result-1',
      destinationPath: 'Documents/Edited result-1 report.xlsx',
      sha256: 'aa'.repeat(32),
      bytes: 3,
      status: 'complete',
    },
  });
  expect(saved.receipt.path).toBe('Documents/Edited result-1 report.xlsx');
  expect(download).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it('does not upload when the session expires during download', async () => {
  jest.spyOn(dataService, 'getFileDownload').mockImplementation(async () => {
    mockSessionCurrent = false;
    return { data: new Blob(['abc']) } as never;
  });
  const upload = jest.spyOn(dataService, 'uploadFilexFile');

  await expect(saveOfficeResultToFilex(input())).rejects.toThrow(
    'ONLYOFFICE_FILEX_SAVE_SESSION_CHANGED',
  );
  expect(upload).not.toHaveBeenCalled();
});

it('does not upload when the document is closed during download', async () => {
  const controller = new AbortController();
  jest.spyOn(dataService, 'getFileDownload').mockImplementation(async () => {
    controller.abort();
    return { data: new Blob(['abc']) } as never;
  });
  const upload = jest.spyOn(dataService, 'uploadFilexFile');

  await expect(saveOfficeResultToFilex({ ...input(), signal: controller.signal })).rejects.toThrow(
    'ONLYOFFICE_FILEX_SAVE_SESSION_CHANGED',
  );
  expect(upload).not.toHaveBeenCalled();
});

it('does not report success when the stored FileX receipt differs', async () => {
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['abc']) } as never);
  jest.spyOn(dataService, 'uploadFilexFile').mockResolvedValue({
    name: 'Edited result-1 report.xlsx',
    path: 'Documents/Edited result-1 report.xlsx',
    size: 3,
    sha256: 'bb'.repeat(32),
  });

  await expect(saveOfficeResultToFilex(input())).rejects.toThrow(
    'ONLYOFFICE_FILEX_SAVE_UNCONFIRMED',
  );
});

it('treats a malformed upload receipt as unconfirmed', async () => {
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['abc']) } as never);
  jest.spyOn(dataService, 'uploadFilexFile').mockResolvedValue(null as never);

  await expect(saveOfficeResultToFilex(input())).rejects.toThrow(
    'ONLYOFFICE_FILEX_SAVE_UNCONFIRMED',
  );
});

it('reports an unconfirmed result if the session expires after upload starts', async () => {
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['abc']) } as never);
  jest.spyOn(dataService, 'uploadFilexFile').mockImplementation(async () => {
    mockSessionCurrent = false;
    return {
      name: 'Edited result-1 report.xlsx',
      path: 'Documents/Edited result-1 report.xlsx',
      size: 3,
      sha256: 'aa'.repeat(32),
    };
  });
  await expect(saveOfficeResultToFilex(input())).rejects.toThrow(
    'ONLYOFFICE_FILEX_SAVE_UNCONFIRMED',
  );
});

it('does not treat a lost upload response as a confirmed failure or success', async () => {
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['abc']) } as never);
  const upload = jest.spyOn(dataService, 'uploadFilexFile').mockRejectedValue(new Error('network'));

  await expect(saveOfficeResultToFilex(input())).rejects.toMatchObject({
    message: 'ONLYOFFICE_FILEX_SAVE_UNCONFIRMED',
    destination: 'Documents/Edited result-1 report.xlsx',
  });
  expect(upload).toHaveBeenCalledTimes(1);
});

it('rejects unsafe source paths before reading or uploading', async () => {
  const download = jest.spyOn(dataService, 'getFileDownload');
  await expect(
    saveOfficeResultToFilex({ ...input(), sourcePath: '../other.xlsx' }),
  ).rejects.toThrow('ONLYOFFICE_FILEX_SAVE_INPUT_INVALID');
  expect(download).not.toHaveBeenCalled();
});
