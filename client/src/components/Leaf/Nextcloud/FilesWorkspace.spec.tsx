import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import FilesWorkspace from './FilesWorkspace';
import FilesPage from './FilesPage';

let mockProjectId = '764';
let mockUserId = 'u1';
let mockDeniedPermission: string | null = null;

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({
    user: { id: mockUserId, role: 'MANAGER', provider: 'leaf' },
    roles: { MANAGER: {} },
  }),
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({
  __esModule: true,
  default: ({ permission }: { permission: string }) => permission !== mockDeniedPermission,
}));
jest.mock('~/data-provider/Leaf/hooks', () => ({
  useLeafContext: () => ({
    data: {
      groups: [
        { groupId: mockProjectId, name: `Project ${mockProjectId}`, state: 'FRESH', snapshot: {} },
      ],
      room: { type: 'single', groupIds: [mockProjectId], state: 'READY' },
    },
    locked: false,
  }),
  useLeafConversationRoom: () => ({}),
}));
jest.mock(
  'react-router-dom',
  () => ({
    useSearchParams: () => [new URLSearchParams()],
    useLocation: () => ({ pathname: '/nextcloud/files' }),
  }),
  {
    virtual: true,
  },
);
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: {}, isLoading: false, isError: false }),
}));
jest.mock(
  'lucide-react',
  () => {
    const React = jest.requireActual('react');
    const Icon = () => React.createElement('svg', { 'aria-hidden': true });
    return {
      CalendarDays: Icon,
      Files: Icon,
      Folder: Icon,
      Mail: Icon,
      RefreshCw: Icon,
      Search: Icon,
      Upload: Icon,
    };
  },
  { virtual: true },
);
jest.mock('librechat-data-provider', () => ({
  QueryKeys: { filexFiles: 'filexFiles' },
  PermissionTypes: { NEXTCLOUD_FILES: 'NEXTCLOUD_FILES' },
  Permissions: { USE: 'USE', READ: 'READ' },
  DynamicQueryKeys: {
    nextcloudFiles: (...parts: string[]) => ['files', ...parts],
    nextcloudFileContent: (...parts: string[]) => ['content', ...parts],
  },
  dataService: {
    listNextcloudFiles: jest.fn(),
    getNextcloudFileContent: jest.fn(),
    listFilexFiles: jest.fn(),
    getFilexFileContent: jest.fn(),
  },
}));
jest.mock('@librechat/client', () => {
  const React = jest.requireActual('react');
  return {
    Alert: ({ children }: { children: ReactNode }) =>
      React.createElement('div', { role: 'alert' }, children),
    Button: ({
      children,
      variant: _variant,
      size: _size,
      ...props
    }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) =>
      React.createElement('button', props, children),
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

beforeEach(() => {
  mockProjectId = '764';
  mockUserId = 'u1';
  mockDeniedPermission = null;
  jest.clearAllMocks();
  URL.createObjectURL = jest.fn().mockReturnValue('blob:unused');
  jest
    .mocked(dataService.getNextcloudFileContent)
    .mockImplementation(() => new Promise(() => undefined));
  jest.mocked(dataService.listNextcloudFiles).mockImplementation(async (projectId) => ({
    resource: { id: `resource-${projectId}`, projectId, displayName: 'Documents' },
    path: '',
    entries: [
      {
        name: 'Minutes.pdf',
        path: 'Minutes.pdf',
        directory: false,
        contentType: 'application/pdf',
        unsupported: false,
        size: 12,
        modified: null,
      },
    ],
  }));
});

it.each([false, true])(
  'shows an unsupported entry without allowing it to be opened (directory: %s)',
  async (directory) => {
    jest.mocked(dataService.listNextcloudFiles).mockResolvedValueOnce({
      resource: { id: 'resource-764', projectId: '764', displayName: 'Documents' },
      path: '',
      entries: [
        {
          name: 'report%2F.txt',
          path: 'report%2F.txt',
          directory,
          modified: null,
          size: null,
          contentType: null,
          unsupported: true,
        },
      ],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FilesWorkspace />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('report%2F.txt')).toBeInTheDocument();
    expect(screen.getByText('com_ui_nextcloud_file_unsupported_name')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'report%2F.txt' })).toBeNull();
  },
);

it('loads Project documents through the real Files page and workspace', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { MemoryRouter } = jest.requireActual('react-router-dom');
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/nextcloud/files']}>
        <FilesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByRole('button', { name: 'Minutes.pdf' })).toBeInTheDocument();
  expect(dataService.listNextcloudFiles).toHaveBeenCalledWith('764', '');
});

it('opens only the current Project file and removes its preview when switching Project', async () => {
  let finish!: (value: { data: Blob }) => void;
  jest.mocked(dataService.getNextcloudFileContent).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }) as never,
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <FilesWorkspace />
    </QueryClientProvider>
  );
  const view = render(tree());
  fireEvent.click(await screen.findByRole('button', { name: 'Minutes.pdf' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('Minutes.pdf');
  const signal = jest.mocked(dataService.getNextcloudFileContent).mock.calls[0][3];
  mockProjectId = '765';
  view.rerender(tree());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(signal?.aborted).toBe(true);
  await act(async () => finish({ data: new Blob(['late'], { type: 'text/plain' }) }));
  expect(URL.createObjectURL).not.toHaveBeenCalled();
  await waitFor(() => expect(dataService.listNextcloudFiles).toHaveBeenCalledWith('765', ''));
  mockProjectId = '764';
  view.rerender(tree());
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('does not restore an old selection when permission is revoked and granted again', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <FilesWorkspace />
    </QueryClientProvider>
  );
  const view = render(tree());
  fireEvent.click(await screen.findByRole('button', { name: 'Minutes.pdf' }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  mockDeniedPermission = 'READ';
  view.rerender(tree());
  expect(screen.queryByRole('dialog')).toBeNull();
  mockDeniedPermission = null;
  view.rerender(tree());
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('revokes the preview after a failed background authorization refresh and does not restore it', async () => {
  URL.revokeObjectURL = jest.fn();
  jest.mocked(dataService.getNextcloudFileContent).mockResolvedValue({
    data: new Blob(['private'], { type: 'text/plain' }),
  } as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <FilesWorkspace />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Minutes.pdf' }));
  await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled());
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  jest.mocked(dataService.listNextcloudFiles).mockRejectedValueOnce({
    response: { status: 403, data: { error_code: 'NEXTCLOUD_FILES_PROJECT_ACCESS_DENIED' } },
  });
  await act(async () => {
    await client.refetchQueries(['files', 'u1', '764', '']);
  });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:unused');
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_group_access_denied');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  await screen.findByRole('button', { name: 'Minutes.pdf' });
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(['USE', 'READ'])('does not request Files metadata when %s is denied', (permission) => {
  mockDeniedPermission = permission;
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <FilesWorkspace />
    </QueryClientProvider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_feature_denied');
  expect(dataService.listNextcloudFiles).not.toHaveBeenCalled();
});

it('removes a selected file when the authenticated user changes', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <FilesWorkspace />
    </QueryClientProvider>
  );
  const view = render(tree());
  fireEvent.click(await screen.findByRole('button', { name: 'Minutes.pdf' }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  mockUserId = 'u2';
  view.rerender(tree());
  expect(screen.queryByRole('dialog')).toBeNull();
  mockUserId = 'u1';
  view.rerender(tree());
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('removes a selected file when a refreshed list identifies a different resource', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => (
    <QueryClientProvider client={client}>
      <FilesWorkspace />
    </QueryClientProvider>
  );
  const view = render(tree());
  fireEvent.click(await screen.findByRole('button', { name: 'Minutes.pdf' }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  const previous = client.getQueryData(['files', 'u1', '764', '']);
  client.setQueryData(['files', 'u1', '764', ''], {
    resource: { id: 'replacement', projectId: '764', displayName: 'Changed documents' },
    path: '',
    entries: [],
  });
  view.rerender(tree());
  expect(screen.queryByRole('dialog')).toBeNull();
  client.setQueryData(['files', 'u1', '764', ''], previous);
  view.rerender(tree());
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('uses FileX listing and content endpoints without falling back to Nextcloud', async () => {
  jest.mocked(dataService.listFilexFiles).mockResolvedValue({
    resource: { id: 'filex-764:1', projectId: '764', displayName: 'FileX documents' },
    path: '',
    entries: [
      {
        name: 'Evidence.txt',
        path: 'Evidence.txt',
        directory: false,
        contentType: 'text/plain',
        unsupported: false,
        size: 4,
        modified: null,
      },
    ],
  });
  jest
    .mocked(dataService.getFilexFileContent)
    .mockImplementation(() => new Promise(() => undefined));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <FilesWorkspace provider="filex" />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Evidence.txt' }));
  await waitFor(() =>
    expect(dataService.getFilexFileContent).toHaveBeenCalledWith(
      '764',
      'Evidence.txt',
      'filex-764:1',
      expect.any(AbortSignal),
    ),
  );
  expect(dataService.listNextcloudFiles).not.toHaveBeenCalled();
  expect(dataService.getNextcloudFileContent).not.toHaveBeenCalled();
});

it('shows an unconfigured FileX binding as an error without using Nextcloud', async () => {
  jest
    .mocked(dataService.listFilexFiles)
    .mockRejectedValue({ response: { data: { error_code: 'FILEX_RESOURCE_UNASSIGNED' } } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <FilesWorkspace provider="filex" />
    </QueryClientProvider>,
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_filex_unassigned');
  expect(dataService.listNextcloudFiles).not.toHaveBeenCalled();
});
