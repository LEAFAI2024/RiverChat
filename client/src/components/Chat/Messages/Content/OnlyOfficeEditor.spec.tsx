import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import OnlyOfficeEditor from './OnlyOfficeEditor';

const mockCreate = jest.fn();
const mockResponse = {
  sessionId: 'session',
  documentServerUrl: 'http://localhost:8092',
  editorConfig: {},
};
const mockStatus = { state: 'open', resultFileId: 'saved-1', filename: 'Edited report.docx' };
let mockFilexSaveControl: { save: () => void; isSaving: boolean } | null = null;
const mockSaveFilexResult = jest.fn();
const mockSaveSession = jest.fn().mockResolvedValue({ saved: true, resultFileId: 'saved-1' });
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  getPendingOnlyOfficeFilexSave: jest.fn().mockResolvedValue(null),
  acknowledgeOnlyOfficeFilexSave: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./officeFilexSave', () => ({
  ...jest.requireActual('./officeFilexSave'),
  saveOfficeResultToFilex: (...args: unknown[]) => mockSaveFilexResult(...args),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({ user: { id: 'employee' } }),
}));
jest.mock('~/data-provider', () => ({
  useCreateOnlyOfficeSession: () => ({
    mutate: mockCreate,
    data: mockResponse,
  }),
  useSaveOnlyOfficeSession: () => ({
    mutateAsync: mockSaveSession,
  }),
  useOnlyOfficeSession: () => ({ data: mockStatus }),
  useFileDownload: () => ({ refetch: jest.fn() }),
}));
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId }),
  isLeafSessionCurrent: () => true,
}));

it('saves the edited receipt to the original FileX folder without overwriting the original', async () => {
  mockSaveFilexResult.mockResolvedValue({ receipt: { path: 'folder/copy' }, operationId: 'op-1' });
  let markDocumentReady: (() => void) | undefined;
  window.DocsAPI = {
    DocEditor: jest
      .fn()
      .mockImplementation((_id: string, config: { events: { onDocumentReady: () => void } }) => {
        markDocumentReady = config.events.onDocumentReady;
        return {};
      }),
  };
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <OnlyOfficeEditor
        mode="edit"
        conversationId="filex-764"
        fileName="report.docx"
        requestInput={{
          sourceKind: 'filex',
          projectId: '764',
          resourceId: 'r1',
          path: 'folder/report.docx',
          mode: 'edit',
        }}
        onFilexSaveControlReady={(control) => (mockFilexSaveControl = control)}
      />
    </QueryClientProvider>,
  );
  expect(mockFilexSaveControl).toBeNull();
  await waitFor(() => expect(markDocumentReady).toBeDefined());
  act(() => markDocumentReady?.());
  await waitFor(() => expect(mockFilexSaveControl).not.toBeNull());
  act(() => mockFilexSaveControl?.save());
  await waitFor(() => expect(mockSaveFilexResult).toHaveBeenCalledTimes(1));
  expect(mockSaveFilexResult).toHaveBeenCalledWith(
    expect.objectContaining({
      userId: 'employee',
      projectId: '764',
      resourceId: 'r1',
      sourcePath: 'folder/report.docx',
      resultFileId: 'saved-1',
    }),
  );
  expect(await screen.findByRole('status')).toHaveTextContent('com_ui_onlyoffice_filex_saved');
});

it('does not register the FileX save control when the editor fails to initialize', async () => {
  window.DocsAPI = {
    DocEditor: jest.fn().mockImplementation(() => {
      throw new Error('editor initialization failed');
    }),
  };
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <OnlyOfficeEditor
        mode="edit"
        conversationId="filex-764"
        fileName="report.docx"
        requestInput={{
          sourceKind: 'filex',
          projectId: '764',
          resourceId: 'r1',
          path: 'folder/report.docx',
          mode: 'edit',
        }}
        onFilexSaveControlReady={(control) => (mockFilexSaveControl = control)}
      />
    </QueryClientProvider>,
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_onlyoffice_failed');
  expect(mockFilexSaveControl).toBeNull();
});

it('does not save an older receipt after new edits until the new receipt arrives', async () => {
  const editor = jest.fn().mockImplementation(() => ({}));
  window.DocsAPI = { DocEditor: editor };
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const element = () => (
    <QueryClientProvider client={client}>
      <OnlyOfficeEditor
        mode="edit"
        conversationId="filex-764"
        fileName="report.docx"
        requestInput={{
          sourceKind: 'filex',
          projectId: '764',
          resourceId: 'r1',
          path: 'folder/report.docx',
          mode: 'edit',
        }}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(element());
  await waitFor(() => expect(editor).toHaveBeenCalled());
  const config = editor.mock.calls[0][1] as {
    events: { onDocumentStateChange: (event: { data: boolean }) => void };
  };
  act(() => config.events.onDocumentStateChange({ data: true }));
  expect(screen.queryByRole('button', { name: 'com_ui_onlyoffice_download_copy' })).toBeNull();
  mockStatus.resultFileId = 'saved-2';
  rerender(element());
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_onlyoffice_download_copy' })).toBeEnabled(),
  );
});

it('keeps the editor mounted when the save controls appear after the editor replaces its mount node', async () => {
  mockStatus.resultFileId = '';
  window.DocsAPI = {
    DocEditor: jest.fn().mockImplementation((id: string) => {
      const mount = document.getElementById(id);
      if (!mount) throw new Error('missing editor mount');
      mount.replaceWith(document.createElement('iframe'));
      return {};
    }),
  };
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const element = () => (
    <QueryClientProvider client={client}>
      <OnlyOfficeEditor
        mode="edit"
        conversationId="filex-764"
        fileName="report.docx"
        requestInput={{
          sourceKind: 'filex',
          projectId: '764',
          resourceId: 'r1',
          path: 'folder/report.docx',
          mode: 'edit',
        }}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(element());
  await waitFor(() => expect(document.querySelector('iframe')).toBeInTheDocument());
  mockStatus.resultFileId = 'saved-3';
  rerender(element());
  expect(
    await screen.findByRole('button', { name: 'com_ui_onlyoffice_download_copy' }),
  ).toBeInTheDocument();
  expect(document.querySelector('iframe')).toBeInTheDocument();
});
