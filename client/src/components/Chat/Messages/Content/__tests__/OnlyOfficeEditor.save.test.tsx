import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render as baseRender, screen, waitFor } from '@testing-library/react';
import {
  acknowledgeOnlyOfficeFilexSave,
  OnlyOfficeForceSaveNoChangesError,
} from 'librechat-data-provider';
import { OfficeFilexSaveUnconfirmedError } from '../officeFilexSave';
import OnlyOfficeEditor from '../OnlyOfficeEditor';

const render = (ui: React.ReactElement) =>
  baseRender(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    ),
  });

const mockSaveAsync = jest.fn();
const mockSaveFilex = jest.fn();
const mockGetPending = jest.fn();
let mockFilexSaveControl: { save: () => void; isSaving: boolean } | null = null;
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  getPendingOnlyOfficeFilexSave: (...args: unknown[]) => mockGetPending(...args),
  acknowledgeOnlyOfficeFilexSave: jest.fn(),
}));
let mockSessionCurrent = true;
const mockCreate = {
  data: { sessionId: 'session-1', documentServerUrl: 'http://office.test', editorConfig: {} },
  isLoading: false,
  isError: false,
  mutate: jest.fn(),
  reset: jest.fn(),
};

jest.mock('~/data-provider', () => ({
  useCreateOnlyOfficeSession: () => mockCreate,
  useSaveOnlyOfficeSession: () => ({ mutateAsync: mockSaveAsync }),
  useOnlyOfficeSession: () => ({ data: { state: 'open' } }),
  useFileDownload: () => ({ refetch: jest.fn() }),
}));
jest.mock('~/hooks', () => ({
  useAuthContext: () => ({ user: { id: 'user-1' } }),
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId }),
  isLeafSessionCurrent: () => mockSessionCurrent,
}));
jest.mock('../officeFilexSave', () => ({
  ...jest.requireActual('../officeFilexSave'),
  saveOfficeResultToFilex: (...args: unknown[]) => mockSaveFilex(...args),
}));

const requestInput = {
  sourceKind: 'filex' as const,
  projectId: '764',
  resourceId: 'resource-1',
  path: 'Documents/report.xlsx',
  mode: 'edit' as const,
};

beforeEach(() => {
  mockFilexSaveControl = null;
  mockSessionCurrent = true;
  mockSaveAsync.mockReset();
  mockSaveFilex.mockReset();
  mockGetPending.mockReset();
  mockGetPending.mockResolvedValue(null);
  window.DocsAPI = {
    DocEditor: class {
      constructor(_id: string, config: Record<string, unknown>) {
        const events = config.events as { onDocumentReady: () => void };
        events.onDocumentReady();
      }

      destroyEditor() {}
    },
  };
});

afterEach(() => {
  delete window.DocsAPI;
});

it('checks an unconfirmed FileX write again and resumes only its stored operation', async () => {
  mockSaveAsync.mockResolvedValue({ saved: true, resultFileId: 'result-1' });
  mockSaveFilex.mockRejectedValue(new OfficeFilexSaveUnconfirmedError('Documents/copy.xlsx'));
  const onSaveHandlerReady = jest.fn();
  render(
    <OnlyOfficeEditor
      requestInput={requestInput}
      conversationId="filex-764"
      fileName="report.xlsx"
      mode="edit"
      onFilexSaveControlReady={(control) => (mockFilexSaveControl = control)}
      onSaveHandlerReady={onSaveHandlerReady}
    />,
  );
  await waitFor(() => expect(onSaveHandlerReady).toHaveBeenCalled());
  const save = onSaveHandlerReady.mock.calls.at(-1)?.[0] as () => Promise<unknown>;
  await expect(save()).rejects.toBeInstanceOf(OfficeFilexSaveUnconfirmedError);
  await expect(save()).rejects.toBeInstanceOf(OfficeFilexSaveUnconfirmedError);
  expect(mockSaveFilex).toHaveBeenCalledTimes(1);

  const operation = {
    destinationPath: 'Documents/copy.xlsx',
    resultFileId: 'result-1',
    operationId: 'op-1',
  };
  mockGetPending.mockResolvedValue(operation);
  mockSaveFilex.mockResolvedValue({ receipt: { path: operation.destinationPath } });
  await expect(save()).resolves.toMatchObject({ path: operation.destinationPath, recovered: true });
  expect(mockSaveFilex).toHaveBeenLastCalledWith(
    expect.objectContaining({ pendingOperation: operation }),
  );
  expect(mockSaveAsync).toHaveBeenCalledTimes(1);
});

it('saves the first edit through the confirmed FileX operation', async () => {
  mockSaveAsync.mockResolvedValue({ saved: true, resultFileId: 'result-1' });
  mockSaveFilex.mockResolvedValue({
    receipt: { path: 'Documents/Edited result-1 report.xlsx' },
    operationId: 'op-1',
  });
  render(
    <OnlyOfficeEditor
      requestInput={requestInput}
      conversationId="filex-764"
      fileName="report.xlsx"
      mode="edit"
      onFilexSaveControlReady={(control) => (mockFilexSaveControl = control)}
    />,
  );
  await waitFor(() => expect(mockFilexSaveControl).not.toBeNull());
  act(() => mockFilexSaveControl?.save());
  await waitFor(() =>
    expect(acknowledgeOnlyOfficeFilexSave).toHaveBeenCalledWith(
      'session-1',
      'op-1',
      expect.any(AbortSignal),
    ),
  );
  expect(mockSaveAsync).toHaveBeenCalledWith('session-1');
});

it('stores the exact force-save receipt in the source FileX folder', async () => {
  mockSaveAsync.mockResolvedValue({ saved: true, resultFileId: 'result-1' });
  mockSaveFilex.mockResolvedValue({
    receipt: { path: 'Documents/Edited result-1 report.xlsx' },
    operationId: 'op-1',
  });
  const onSaveHandlerReady = jest.fn();
  render(
    <OnlyOfficeEditor
      requestInput={requestInput}
      conversationId="filex-764"
      fileName="report.xlsx"
      mode="edit"
      onFilexSaveControlReady={(control) => (mockFilexSaveControl = control)}
      onSaveHandlerReady={onSaveHandlerReady}
    />,
  );
  await waitFor(() => expect(onSaveHandlerReady).toHaveBeenCalled());
  const save = onSaveHandlerReady.mock.calls.at(-1)?.[0] as () => Promise<{ path: string }>;
  await expect(save()).resolves.toEqual(
    expect.objectContaining({ path: 'Documents/Edited result-1 report.xlsx' }),
  );
  expect(mockSaveAsync).toHaveBeenCalledWith('session-1');
  expect(mockSaveFilex).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: 'user-1',
      projectId: '764',
      resourceId: 'resource-1',
      sourcePath: 'Documents/report.xlsx',
      resultFileId: 'result-1',
    }),
  );
});

it('resumes the pending operation without creating a new force-save', async () => {
  const operation = {
    sessionId: 'prior-session',
    operationId: '8f9f6df0-d481-48fa-badc-dc3769b7ee12',
    resultFileId: 'result-1',
    destinationPath: 'Documents/Edited result-1 report.xlsx',
    sha256: 'aa'.repeat(32),
    bytes: 3,
    status: 'pending',
  };
  mockGetPending.mockResolvedValue(operation);
  mockSaveFilex.mockResolvedValue({
    receipt: { path: operation.destinationPath },
    operationId: operation.operationId,
  });
  const onSaveHandlerReady = jest.fn();
  render(
    <OnlyOfficeEditor
      requestInput={requestInput}
      conversationId="filex-764"
      fileName="report.xlsx"
      mode="edit"
      onSaveHandlerReady={onSaveHandlerReady}
    />,
  );
  await waitFor(() => expect(onSaveHandlerReady).toHaveBeenCalled());
  const save = onSaveHandlerReady.mock.calls.at(-1)?.[0] as () => Promise<{
    path: string;
    acknowledge: () => Promise<void>;
  }>;
  const saved = await save();
  expect(saved.path).toBe(operation.destinationPath);
  await saved.acknowledge();
  expect(acknowledgeOnlyOfficeFilexSave).toHaveBeenCalledWith(
    'session-1',
    operation.operationId,
    expect.any(AbortSignal),
  );
  expect(mockSaveAsync).not.toHaveBeenCalled();
  expect(mockSaveFilex).toHaveBeenCalledWith(
    expect.objectContaining({ pendingOperation: operation }),
  );
});

it('does not force-save after the login changes while checking pending work', async () => {
  mockGetPending.mockImplementation(async () => {
    mockSessionCurrent = false;
    return null;
  });
  const onSaveHandlerReady = jest.fn();
  render(
    <OnlyOfficeEditor
      requestInput={requestInput}
      conversationId="filex-764"
      fileName="report.xlsx"
      mode="edit"
      onSaveHandlerReady={onSaveHandlerReady}
    />,
  );
  await waitFor(() => expect(onSaveHandlerReady).toHaveBeenCalled());
  const save = onSaveHandlerReady.mock.calls.at(-1)?.[0] as () => Promise<string>;
  await expect(save()).rejects.toThrow('ONLYOFFICE_FILEX_SAVE_SESSION_CHANGED');
  expect(mockSaveAsync).not.toHaveBeenCalled();
  expect(mockSaveFilex).not.toHaveBeenCalled();
});

it('reports a recovery lookup failure when opening the editor', async () => {
  mockGetPending.mockRejectedValue(new Error('offline'));
  const onRecoveryError = jest.fn();
  render(
    <OnlyOfficeEditor
      requestInput={requestInput}
      conversationId="filex-764"
      fileName="report.xlsx"
      mode="edit"
      onRecoveryError={onRecoveryError}
    />,
  );
  await waitFor(() => expect(onRecoveryError).toHaveBeenCalledTimes(1));
  expect(mockSaveAsync).not.toHaveBeenCalled();
});

it('reports an unfinished save when opening the editor', async () => {
  mockGetPending.mockResolvedValue({ sessionId: 'old-session', status: 'complete' });
  const onRecoveryReady = jest.fn();
  render(
    <OnlyOfficeEditor
      requestInput={requestInput}
      conversationId="filex-764"
      fileName="report.xlsx"
      mode="edit"
      onRecoveryReady={onRecoveryReady}
    />,
  );
  await waitFor(() => expect(onRecoveryReady).toHaveBeenCalledWith(true));
  expect(mockSaveAsync).not.toHaveBeenCalled();
});

it('does not upload an old receipt after the source changes during force-save', async () => {
  let complete: ((value: { saved: true; resultFileId: string }) => void) | undefined;
  mockSaveAsync.mockImplementation(() => new Promise((resolve) => (complete = resolve)));
  const onSaveHandlerReady = jest.fn();
  const view = render(
    <OnlyOfficeEditor
      requestInput={requestInput}
      conversationId="filex-764"
      fileName="report.xlsx"
      mode="edit"
      onSaveHandlerReady={onSaveHandlerReady}
    />,
  );
  await waitFor(() => expect(onSaveHandlerReady).toHaveBeenCalled());
  const save = onSaveHandlerReady.mock.calls.at(-1)?.[0] as () => Promise<string>;
  const pending = save().catch((error: Error) => error);
  await waitFor(() => expect(mockSaveAsync).toHaveBeenCalled());
  view.rerender(
    <OnlyOfficeEditor
      requestInput={{ ...requestInput, path: 'Documents/another.xlsx' }}
      conversationId="filex-764"
      fileName="another.xlsx"
      mode="edit"
      onSaveHandlerReady={onSaveHandlerReady}
    />,
  );
  await act(async () => complete?.({ saved: true, resultFileId: 'old-result' }));
  expect(await pending).toMatchObject({ message: 'ONLYOFFICE_FILEX_SAVE_SESSION_CHANGED' });
  expect(mockSaveFilex).not.toHaveBeenCalled();
});

it('shows no-change feedback and never uploads without a new force-save receipt', async () => {
  mockSaveAsync.mockRejectedValue(new OnlyOfficeForceSaveNoChangesError());
  render(
    <OnlyOfficeEditor
      requestInput={requestInput}
      conversationId="filex-764"
      fileName="report.xlsx"
      mode="edit"
      onFilexSaveControlReady={(control) => (mockFilexSaveControl = control)}
    />,
  );
  await waitFor(() => expect(mockFilexSaveControl).not.toBeNull());
  act(() => mockFilexSaveControl?.save());
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_onlyoffice_save_no_changes');
  expect(mockSaveFilex).not.toHaveBeenCalled();
});
