import axios from 'axios';
import {
  acknowledgeOnlyOfficeFilexSave,
  beginOnlyOfficeFilexSave,
  getPendingOnlyOfficeFilexSave,
  saveOnlyOfficeSession,
  OnlyOfficeForceSaveNoChangesError,
} from './onlyoffice';
import request from './request';

jest.mock('./request', () => ({
  __esModule: true,
  default: { post: jest.fn(), getResponse: jest.fn() },
}));
jest.mock('axios', () => ({
  __esModule: true,
  default: { post: jest.fn(), isAxiosError: jest.requireActual('axios').isAxiosError },
}));

it('requires a 204 acknowledgement and encodes both identifiers', async () => {
  jest.mocked(axios.post).mockResolvedValueOnce({ status: 204 });
  await expect(
    acknowledgeOnlyOfficeFilexSave('new/session', 'operation/id'),
  ).resolves.toBeUndefined();
  expect(axios.post).toHaveBeenCalledWith(
    '/api/onlyoffice/sessions/new%2Fsession/filex-save-operations/operation%2Fid/acknowledge',
    undefined,
    { signal: undefined },
  );
  jest.mocked(axios.post).mockResolvedValueOnce({ status: 200 });
  await expect(acknowledgeOnlyOfficeFilexSave('session', 'operation')).rejects.toThrow(
    'ONLYOFFICE_FILEX_SAVE_ACK_UNCONFIRMED',
  );
});

it('reads a verified complete operation for recovery', async () => {
  const operation = {
    sessionId: 'old-session',
    operationId: '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
    resultFileId: 'result-1',
    destinationPath: 'Documents/report.xlsx',
    sha256: 'aa'.repeat(32),
    bytes: 3,
    status: 'complete',
  };
  jest.mocked(request.getResponse).mockResolvedValueOnce({ status: 200, data: operation } as never);
  await expect(getPendingOnlyOfficeFilexSave('new-session')).resolves.toEqual(operation);
});

it('treats a 204 response as no pending save', async () => {
  jest.mocked(request.getResponse).mockResolvedValueOnce({ status: 204, data: '' } as never);
  await expect(getPendingOnlyOfficeFilexSave('session/1')).resolves.toBeNull();
  expect(request.getResponse).toHaveBeenCalledWith(
    '/api/onlyoffice/sessions/session%2F1/filex-save-operations/pending',
    { signal: undefined },
  );
});

it('requires a source session when recovering an incomplete save', async () => {
  jest.mocked(request.getResponse).mockResolvedValueOnce({
    status: 200,
    data: {
      operationId: '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
      resultFileId: 'result-1',
      destinationPath: 'Documents/report.xlsx',
      sha256: 'aa'.repeat(32),
      bytes: 3,
      status: 'pending',
    },
  } as never);
  await expect(getPendingOnlyOfficeFilexSave('new-session')).rejects.toThrow();
});

it('returns the original session for a pending save from another editor session', async () => {
  const operation = {
    sessionId: 'old-session',
    operationId: '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
    resultFileId: 'result-1',
    destinationPath: 'Documents/report.xlsx',
    sha256: 'aa'.repeat(32),
    bytes: 3,
    status: 'pending',
  };
  jest.mocked(request.getResponse).mockResolvedValueOnce({ status: 200, data: operation } as never);
  await expect(getPendingOnlyOfficeFilexSave('new-session')).resolves.toEqual(operation);
});

it('requires the server to identify the registered operation', async () => {
  jest
    .mocked(request.post)
    .mockResolvedValueOnce({ status: 'pending', destinationPath: 'report.xlsx' });
  await expect(
    beginOnlyOfficeFilexSave('session', {
      operationId: '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
      resultFileId: 'result-1',
      destinationPath: 'report.xlsx',
      sha256: 'aa'.repeat(32),
      bytes: 3,
    }),
  ).rejects.toThrow();
});

it('returns the result file from the exact force-save response', async () => {
  jest.mocked(request.post).mockResolvedValueOnce({ saved: true, resultFileId: 'file-1' });
  await expect(saveOnlyOfficeSession('session/1')).resolves.toEqual({
    saved: true,
    resultFileId: 'file-1',
  });
  expect(request.post).toHaveBeenCalledWith('/api/onlyoffice/sessions/session%2F1/force-save');
});

it.each([{ saved: true }, { saved: true, resultFileId: '' }, { saved: false, resultFileId: 'f' }])(
  'rejects an unconfirmed or incomplete force-save response',
  async (response) => {
    jest.mocked(request.post).mockResolvedValueOnce(response);
    await expect(saveOnlyOfficeSession('session-1')).rejects.toThrow();
  },
);

it('distinguishes the no-change response from other force-save failures', async () => {
  const error = {
    isAxiosError: true,
    response: { status: 409, data: { error_code: 'ONLYOFFICE_FORCE_SAVE_NO_CHANGES' } },
  };
  jest.mocked(request.post).mockRejectedValueOnce(error);
  await expect(saveOnlyOfficeSession('session-1')).rejects.toBeInstanceOf(
    OnlyOfficeForceSaveNoChangesError,
  );

  const otherError = { ...error, response: { ...error.response, status: 503 } };
  jest.mocked(request.post).mockRejectedValueOnce(otherError);
  await expect(saveOnlyOfficeSession('session-1')).rejects.toBe(otherError);
});
