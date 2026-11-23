import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ButtonHTMLAttributes, ReactElement, ReactNode } from 'react';
import type { FileSelection } from './Preview';
import Preview from './Preview';

jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('librechat-data-provider', () => ({
  QueryKeys: { filexFiles: 'filexFiles' },
  dataService: { getFilexFileContent: jest.fn() },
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
  path: 'minutes.txt',
  name: 'Minutes.txt',
};

function mountPreview(fullPage = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: () => undefined, warn: () => undefined, error: () => undefined },
  });
  return render(
    <QueryClientProvider client={client}>
      <Preview fullPage={fullPage} selection={selection} onClose={jest.fn()} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  URL.createObjectURL = jest.fn().mockReturnValue('blob:file-preview');
  URL.revokeObjectURL = jest.fn();
});

it('loads content with an abort signal, previews it, and does not expose a second download path', async () => {
  jest.mocked(dataService.getFilexFileContent).mockResolvedValue({
    data: new Blob(['minutes'], { type: 'text/plain' }),
  } as never);
  const view = mountPreview();
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');
  const preview = await screen.findByTitle('Minutes.txt');
  expect(preview.tagName).toBe('IFRAME');
  expect(preview).toHaveAttribute('src', 'blob:file-preview');
  expect(preview).toHaveAttribute('sandbox', 'allow-scripts');
  expect(screen.queryByRole('link', { name: 'com_ui_download' })).not.toBeInTheDocument();
  expect(dataService.getFilexFileContent).toHaveBeenCalledWith(
    '764',
    'minutes.txt',
    'files-1',
    expect.any(AbortSignal),
  );
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:file-preview');
});

it('does not frame unsupported content or add a download action', async () => {
  jest.mocked(dataService.getFilexFileContent).mockResolvedValue({
    data: new Blob(['file'], { type: 'application/octet-stream' }),
  } as never);
  mountPreview();
  expect(await screen.findByText('com_ui_filex_file_preview_unavailable')).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'com_ui_download' })).not.toBeInTheDocument();
  expect(document.querySelector('iframe')).toBeNull();
  expect(document.querySelector('object')).toBeNull();
});

it('offers the Agent share action when the host provides it', () => {
  const onShareWithAI = jest.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Preview selection={selection} onClose={jest.fn()} onShareWithAI={onShareWithAI} />
    </QueryClientProvider>,
  );

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_filex_share_with_ai_action' }));
  expect(onShareWithAI).toHaveBeenCalledTimes(1);
});

it.each(['text/html', 'image/svg+xml'])('does not embed %s with a PDF filename', async (type) => {
  jest.mocked(dataService.getFilexFileContent).mockResolvedValue({
    data: new Blob(['<script>document.cookie</script>'], { type }),
  } as never);
  mountPreview();
  expect(await screen.findByText('com_ui_filex_file_preview_unavailable')).toBeInTheDocument();
  expect(document.querySelector('object, iframe')).toBeNull();
});

it('shows an error and can retry the file request', async () => {
  jest
    .mocked(dataService.getFilexFileContent)
    .mockRejectedValueOnce(new Error('provider offline'))
    .mockResolvedValueOnce({ data: new Blob(['hello'], { type: 'text/plain' }) } as never);
  mountPreview();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_ui_filex_file_content_failed',
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  const preview = await screen.findByTitle('Minutes.txt');
  expect(preview.tagName).toBe('IFRAME');
  expect(preview).toHaveAttribute('sandbox', 'allow-scripts');
  expect(document.querySelector('object')).toBeNull();
});

it('renders the route preview shell through loading, error, retry, and URL cleanup', async () => {
  jest
    .mocked(dataService.getFilexFileContent)
    .mockRejectedValueOnce(new Error('provider offline'))
    .mockResolvedValueOnce({ data: new Blob(['hello'], { type: 'text/plain' }) } as never);
  const view = mountPreview(true);

  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_ui_filex_file_content_failed',
  );
  expect(screen.getByRole('heading', { name: 'Minutes.txt' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_filex_back_to_chat' })).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByTitle('Minutes.txt')).toHaveAttribute('sandbox', 'allow-scripts');
  expect(screen.queryByRole('link', { name: 'com_ui_download' })).not.toBeInTheDocument();

  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:file-preview');
});

it('cancels a pending request on unmount and does not recreate a preview from a late result', async () => {
  let finish!: (value: { data: Blob }) => void;
  jest.mocked(dataService.getFilexFileContent).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }) as never,
  );
  const view = mountPreview();
  await waitFor(() => expect(dataService.getFilexFileContent).toHaveBeenCalledTimes(1));
  const signal = jest.mocked(dataService.getFilexFileContent).mock.calls[0][3];
  view.unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => finish({ data: new Blob(['late'], { type: 'text/plain' }) }));
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

it('explains the configured size limit without exposing provider errors', async () => {
  jest.mocked(dataService.getFilexFileContent).mockRejectedValue({
    isAxiosError: true,
    response: { status: 413 },
    message: 'secret provider details',
  });
  mountPreview();
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_filex_file_too_large');
  expect(screen.queryByText('secret provider details')).not.toBeInTheDocument();
});

it('requires refreshing the list instead of retrying a changed resource', async () => {
  jest.mocked(dataService.getFilexFileContent).mockRejectedValue({
    isAxiosError: true,
    response: { status: 409 },
  });
  mountPreview();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_ui_filex_file_resource_changed',
  );
  expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument();
});

it('shows the changed-resource error without retry in the direct route shell', async () => {
  jest.mocked(dataService.getFilexFileContent).mockRejectedValue({
    isAxiosError: true,
    response: { status: 409 },
  });
  mountPreview(true);

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'com_ui_filex_file_resource_changed',
  );
  expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument();
});
