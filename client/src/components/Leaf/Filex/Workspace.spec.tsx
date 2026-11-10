import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ExplorerConfig } from '@brftech/filex-react';
import Workspace from './Workspace';

let mockToken = 'first-host-jwt';
let mockReady = true;
let mockOpenedPath = 'Documents://764/report.pdf';
let mockWrappedEvent = false;
let mockContextError = false;
let mockLocked = false;
const mockRefetchContext = jest.fn();
jest.mock('./Preview', () => ({
  __esModule: true,
  default: ({ selection }: { selection: { path: string } }) => (
    <div data-testid="host-preview">{selection.path}</div>
  ),
}));
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useAuthContext: () => ({
    token: mockToken,
    user: { id: 'employee', name: 'Employee', provider: 'leaf' },
  }),
}));
jest.mock('~/data-provider/Leaf/hooks', () => ({
  useLeafContext: () => ({
    locked: mockLocked,
    isError: mockContextError,
    refetch: mockRefetchContext,
    data: {
      groups: [{ groupId: '764', snapshot: {}, state: 'FRESH' }],
      room: { type: 'single', groupIds: ['764'], state: mockReady ? 'READY' : 'LOCKED' },
    },
  }),
  useLeafConversationRoom: () => ({}),
}));
jest.mock('react-router-dom', () => ({ useSearchParams: () => [new URLSearchParams()] }));
// This published UI boundary is exercised in Chrome; these tests cover the host's
// credential lifetime, optional-endpoint configuration and error unmount/retry.
jest.mock('@brftech/filex-react', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  return {
    FileManager: React.forwardRef<
      HTMLDivElement,
      { onError?: () => void; onFileOpened?: (event: CustomEvent) => void }
    >(({ onError, onFileOpened }, ref) =>
      React.createElement('div', {
        ref,
        onClick: onError,
        onDoubleClick: () =>
          onFileOpened?.(
            new CustomEvent('file-opened', {
              detail: mockWrappedEvent
                ? [{ path: mockOpenedPath, basename: 'report.pdf' }]
                : { path: mockOpenedPath, basename: 'report.pdf' },
            }),
          ),
        'data-testid': 'native-filex',
      }),
    ),
  };
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Workspace />
    </QueryClientProvider>,
  );
}
function configuration(): ExplorerConfig {
  return (screen.getByTestId('native-filex') as HTMLElement & { config: ExplorerConfig }).config;
}
beforeEach(() => {
  mockToken = 'first-host-jwt';
  mockReady = true;
  mockOpenedPath = 'Documents://764/report.pdf';
  mockWrappedEvent = false;
  mockContextError = false;
  mockLocked = false;
  mockRefetchContext.mockReset().mockResolvedValue({ isSuccess: true });
  jest.spyOn(dataService, 'getFilexNativeSession').mockResolvedValue({
    resourceId: 'company:1',
    groupId: '764',
    rootPath: 'Documents://764',
    displayName: 'Documents',
  });
  jest.spyOn(dataService, 'getFilexUploadCapability').mockResolvedValue({ status: 'disabled' });
});
afterEach(() => jest.restoreAllMocks());

it('keeps the captured native token getter current after host JWT refresh and leaves jobs unconfigured', async () => {
  const page = mount();
  await screen.findByTestId('native-filex');
  const config = configuration();
  const auth = config.auth;
  if (!auth || !('kind' in auth) || auth.kind !== 'bearer' || typeof auth.token !== 'function')
    throw new Error('Bearer getter required');
  const capturedGetter = auth.token;
  expect(capturedGetter()).toBe('first-host-jwt');
  mockToken = 'refreshed-host-jwt';
  page.rerender(
    <QueryClientProvider client={new QueryClient()}>
      <Workspace />
    </QueryClientProvider>,
  );
  expect(capturedGetter()).toBe('refreshed-host-jwt');
  expect(config.apiBase).toBeUndefined();
  expect(config.opsList).toBeUndefined();
  expect(config.uploadBegin).toBeUndefined();
  expect(config.opsShow).toBeUndefined();
  expect(config.pathPersist).toBe('none');
  expect(config.multiStorageRoot).toBe(true);
  expect(config.openInHost).toBe(true);
  expect(config.endpoint).toContain('/api/filex/native/764/api/files/manager');
});

it('offers the verified host upload action without enabling native staged upload', async () => {
  jest.mocked(dataService.getFilexUploadCapability).mockResolvedValue({
    status: 'ready',
    resourceId: 'company:1',
    maxUploadBytes: 10485760,
  });
  mount();
  await screen.findByTestId('native-filex');
  expect(configuration().uploadBegin).toBeUndefined();
  expect(configuration().opsShow).toBeUndefined();
  expect(configuration().permissions).toEqual(['files.download']);
  expect(await screen.findByRole('button', { name: 'com_ui_filex_upload' })).toBeInTheDocument();
});

it('does not delay the native file view while the separate upload permission check is pending', async () => {
  jest
    .mocked(dataService.getFilexUploadCapability)
    .mockImplementation(
      (_group, _resource, signal) =>
        new Promise((_resolve, reject) =>
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
        ),
    );
  mount();
  await screen.findByTestId('native-filex');
  expect(screen.queryByRole('button', { name: 'com_ui_filex_upload' })).not.toBeInTheDocument();
});

it('shows a separate upload failure while preserving the readable file view', async () => {
  jest
    .mocked(dataService.getFilexUploadCapability)
    .mockRejectedValue(new Error('write unavailable'));
  mount();
  await screen.findByText('com_ui_filex_upload_unavailable');
  expect(screen.getByTestId('native-filex')).toBeInTheDocument();
});

it('retries a transient FileX session failure once before showing the file view', async () => {
  const getSession = jest.mocked(dataService.getFilexNativeSession);
  getSession.mockRejectedValueOnce(
    Object.assign(new Error('temporarily unavailable'), {
      isAxiosError: true,
      response: { status: 503 },
    }),
  );
  mount();
  await screen.findByTestId('native-filex', {}, { timeout: 4000 });
  expect(getSession).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

it('does not retry a FileX authorization failure', async () => {
  const getSession = jest.mocked(dataService.getFilexNativeSession);
  getSession.mockRejectedValueOnce(
    Object.assign(new Error('access denied'), {
      isAxiosError: true,
      response: { status: 403 },
    }),
  );
  mount();
  await screen.findByText('com_ui_filex_unavailable');
  expect(getSession).toHaveBeenCalledTimes(1);
});

it('uses the authenticated host preview for a file in the bound root', async () => {
  mount();
  await screen.findByTestId('native-filex');
  fireEvent.doubleClick(screen.getByTestId('native-filex'));
  expect(screen.getByTestId('host-preview')).toHaveTextContent('report.pdf');
});

it.each(['Documents://764/report.pdf', 'brf://Documents/764/report.pdf'])(
  'accepts the published Vue custom-event envelope for %s',
  async (path) => {
    mockOpenedPath = path;
    mockWrappedEvent = true;
    mount();
    await screen.findByTestId('native-filex');
    fireEvent.doubleClick(screen.getByTestId('native-filex'));
    expect(screen.getByTestId('host-preview')).toHaveTextContent('report.pdf');
  },
);

it('refuses a host-open event for another root', async () => {
  mockOpenedPath = 'Other://315/report.pdf';
  mount();
  await screen.findByTestId('native-filex');
  fireEvent.doubleClick(screen.getByTestId('native-filex'));
  expect(screen.queryByTestId('host-preview')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_filex_unavailable');
});

it('unmounts native file data on an error and permits a verified retry', async () => {
  mount();
  await screen.findByTestId('native-filex');
  fireEvent.click(screen.getByTestId('native-filex'));
  expect(screen.queryByTestId('native-filex')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_filex_unavailable');
  fireEvent.click(screen.getByText('com_ui_retry'));
  await waitFor(() => expect(screen.getByTestId('native-filex')).toBeInTheDocument());
});

it('asks for a ready Group instead of remaining in an endless disabled-query loading state', () => {
  mockReady = false;
  mount();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_files_project_required');
  expect(dataService.getFilexNativeSession).not.toHaveBeenCalled();
});

it('rechecks Group access explicitly after a context request failure without exposing file data', async () => {
  mockContextError = true;
  mount();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_group_load_failed');
  expect(screen.queryByTestId('native-filex')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('com_ui_retry'));
  await waitFor(() => expect(mockRefetchContext).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId('native-filex')).not.toBeInTheDocument();
});

it('does not retry a locked login session or expose its files', () => {
  mockLocked = true;
  mount();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_nextcloud_group_load_failed');
  expect(screen.queryByText('com_ui_retry')).not.toBeInTheDocument();
  expect(dataService.getFilexNativeSession).not.toHaveBeenCalled();
});
