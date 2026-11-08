import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ButtonHTMLAttributes, ReactElement, ReactNode } from 'react';
import type { FileSelection } from './Preview';
import Preview from './Preview';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('librechat-data-provider', () => ({
  DynamicQueryKeys: { nextcloudFileContent: (...parts: string[]) => ['content', ...parts] },
  QueryKeys: { filexFiles: 'filexFiles' },
  dataService: { getNextcloudFileContent: jest.fn(), getFilexFileContent: jest.fn() },
}));
jest.mock('@librechat/client', () => {
  const React = jest.requireActual('react');
  return {
    Alert: ({ children }: { children: ReactNode }) =>
      React.createElement('div', { role: 'alert' }, children),
    Button: ({
      children,
      asChild,
      variant: _variant,
      size: _size,
      ...props
    }: ButtonHTMLAttributes<HTMLButtonElement> & {
      asChild?: boolean;
      variant?: string;
      size?: string;
    }) =>
      asChild
        ? React.cloneElement(children as ReactElement, props)
        : React.createElement('button', props, children),
    OGDialog: ({ children }: { children: ReactNode }) =>
      React.createElement('div', { role: 'dialog' }, children),
    OGDialogContent: ({ children }: { children: ReactNode }) =>
      React.createElement('div', {}, children),
    OGDialogHeader: ({ children }: { children: ReactNode }) =>
      React.createElement('header', {}, children),
    OGDialogTitle: ({ children }: { children: ReactNode }) =>
      React.createElement('h2', {}, children),
  };
});

const selection: FileSelection = {
  userId: 'user-1',
  projectId: '764',
  resourceId: 'files-1',
  path: 'minutes.pdf',
  name: 'Minutes.pdf',
};

function mountPreview(provider: 'nextcloud' | 'filex' = 'nextcloud') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
  return render(
    <QueryClientProvider client={client}>
      <Preview selection={selection} onClose={jest.fn()} provider={provider} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  URL.createObjectURL = jest.fn().mockReturnValue('blob:file-preview');
  URL.revokeObjectURL = jest.fn();
});

it('loads content with an abort signal, previews it, and offers a named download', async () => {
  jest.mocked(dataService.getNextcloudFileContent).mockResolvedValue({
    data: new Blob(['pdf content'], { type: 'application/pdf' }),
  } as never);
  const view = mountPreview();
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');
  const preview = await screen.findByTitle('Minutes.pdf');
  expect(preview.tagName).toBe('OBJECT');
  expect(preview).toHaveAttribute('data', 'blob:file-preview');
  expect(preview).toHaveAttribute('type', 'application/pdf');
  expect(document.querySelector('iframe')).toBeNull();
  expect(screen.getByRole('link', { name: 'com_ui_download' })).toHaveAttribute(
    'download',
    'Minutes.pdf',
  );
  expect(dataService.getNextcloudFileContent).toHaveBeenCalledWith(
    '764',
    'minutes.pdf',
    'files-1',
    expect.any(AbortSignal),
  );
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:file-preview');
});

it('offers download rather than framing unsupported content', async () => {
  jest.mocked(dataService.getNextcloudFileContent).mockResolvedValue({
    data: new Blob(['file'], { type: 'application/octet-stream' }),
  } as never);
  mountPreview();
  expect(await screen.findByText('com_ui_nextcloud_file_preview_unavailable')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'com_ui_download' })).toBeInTheDocument();
  expect(document.querySelector('iframe')).toBeNull();
  expect(document.querySelector('object')).toBeNull();
});

it('uses the FileX reader for PDF content without calling Nextcloud', async () => {
  jest.mocked(dataService.getFilexFileContent).mockResolvedValue({
    data: new Blob(['pdf content'], { type: 'application/pdf' }),
  } as never);
  mountPreview('filex');
  expect(await screen.findByTitle('Minutes.pdf')).toHaveAttribute('type', 'application/pdf');
  expect(dataService.getFilexFileContent).toHaveBeenCalledWith(
    '764',
    'minutes.pdf',
    'files-1',
    expect.any(AbortSignal),
  );
  expect(dataService.getNextcloudFileContent).not.toHaveBeenCalled();
});

it.each(['text/html', 'image/svg+xml'])('does not embed %s with a PDF filename', async (type) => {
  jest.mocked(dataService.getNextcloudFileContent).mockResolvedValue({
    data: new Blob(['<script>document.cookie</script>'], { type }),
  } as never);
  mountPreview();
  expect(await screen.findByText('com_ui_nextcloud_file_preview_unavailable')).toBeInTheDocument();
  expect(document.querySelector('object, iframe')).toBeNull();
});

it('shows an error and can retry the file request', async () => {
  jest
    .mocked(dataService.getNextcloudFileContent)
    .mockRejectedValueOnce(new Error('provider offline'))
    .mockResolvedValueOnce({ data: new Blob(['hello'], { type: 'text/plain' }) } as never);
  mountPreview();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_ui_nextcloud_file_content_failed',
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  const preview = await screen.findByTitle('Minutes.pdf');
  expect(preview.tagName).toBe('IFRAME');
  expect(preview).toHaveAttribute('sandbox', 'allow-scripts');
  expect(document.querySelector('object')).toBeNull();
});

it('cancels a pending request on unmount and does not recreate a preview from a late result', async () => {
  let finish!: (value: { data: Blob }) => void;
  jest.mocked(dataService.getNextcloudFileContent).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }) as never,
  );
  const view = mountPreview();
  await waitFor(() => expect(dataService.getNextcloudFileContent).toHaveBeenCalledTimes(1));
  const signal = jest.mocked(dataService.getNextcloudFileContent).mock.calls[0][3];
  view.unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => finish({ data: new Blob(['late'], { type: 'text/plain' }) }));
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

it('explains the configured size limit without exposing provider errors', async () => {
  jest.mocked(dataService.getNextcloudFileContent).mockRejectedValue({
    isAxiosError: true,
    response: { status: 413 },
    message: 'secret provider details',
  });
  mountPreview();
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_nextcloud_file_too_large');
  expect(screen.queryByText('secret provider details')).not.toBeInTheDocument();
});

it('requires refreshing the list instead of retrying a changed resource', async () => {
  jest.mocked(dataService.getNextcloudFileContent).mockRejectedValue({
    isAxiosError: true,
    response: { status: 409 },
  });
  mountPreview();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_ui_nextcloud_file_resource_changed',
  );
  expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument();
});
