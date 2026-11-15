import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { dataService } from 'librechat-data-provider';
import OnlyOfficeEditor from './OnlyOfficeEditor';

const mockCreate = jest.fn();
const mockResponse = {
  sessionId: 'session',
  documentServerUrl: 'http://localhost:8092',
  editorConfig: {},
};
const mockStatus = { state: 'open', resultFileId: 'saved-1', filename: 'Edited report.docx' };
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({ user: { id: 'employee' } }),
}));
jest.mock('~/data-provider', () => ({
  useCreateOnlyOfficeSession: () => ({
    mutate: mockCreate,
    data: mockResponse,
  }),
  useOnlyOfficeSession: () => ({ data: mockStatus }),
  useFileDownload: () => ({ refetch: jest.fn() }),
}));

it('saves the edited receipt to the original FileX folder without overwriting the original', async () => {
  window.DocsAPI = { DocEditor: jest.fn().mockImplementation(() => ({})) };
  jest
    .spyOn(dataService, 'getFileDownload')
    .mockResolvedValue({ data: new Blob(['edited']) } as never);
  const upload = jest
    .spyOn(dataService, 'uploadFilexFile')
    .mockResolvedValue({ name: 'copy', path: 'folder/copy', size: 6, sha256: 'a'.repeat(64) });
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
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_onlyoffice_save_to_filex' }));
  await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
  expect(upload.mock.calls[0][0]).toBe('764');
  expect(upload.mock.calls[0][1]).toBe('r1');
  expect(upload.mock.calls[0][3]).toMatch(/^folder\/Edited \d+ report\.docx$/);
  expect(await screen.findByRole('status')).toHaveTextContent('com_ui_onlyoffice_filex_saved');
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
  expect(screen.getByRole('button', { name: 'com_ui_onlyoffice_save_to_filex' })).toBeDisabled();
  mockStatus.resultFileId = 'saved-2';
  rerender(element());
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_onlyoffice_save_to_filex' })).toBeEnabled(),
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
    await screen.findByRole('button', { name: 'com_ui_onlyoffice_save_to_filex' }),
  ).toBeInTheDocument();
  expect(document.querySelector('iframe')).toBeInTheDocument();
});
