import { createHash } from 'crypto';
import { dataService, QueryKeys } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ExplorerConfig } from '@brftech/filex-react';
import Workspace from './Workspace';

let mockToken = 'first-host-jwt';
let mockReady = true;
let mockOpenedPath = 'Documents://764/report.txt';
let mockOpenedName = 'report.txt';
let mockConversationId = '';
let mockWrappedEvent = false;
let mockContextError = false;
let mockLocked = false;
let mockNativeDownloadUrl: string | null = null;
const originalWindowOpen = window.open;
const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;
const mockRefetchContext = jest.fn();
jest.mock('./Preview', () => ({
  __esModule: true,
  default: ({ selection }: { selection: { path: string } }) => (
    <div data-testid="host-preview">{selection.path}</div>
  ),
}));
jest.mock('@brftech/filex-core', () => ({ applyAccountDensity: jest.fn() }));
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
  useLeafConversationRoom: () => ({
    data: { type: 'single', groupIds: ['764'], state: 'READY' },
  }),
}));
jest.mock('react-router-dom', () => ({
  useSearchParams: () => [
    new URLSearchParams(mockConversationId ? `conversationId=${mockConversationId}` : ''),
  ],
}));
// This published UI boundary is exercised in Chrome; these tests cover the host's
// credential lifetime, optional-endpoint configuration and SDK-owned error states.
jest.mock('@brftech/filex-react', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  type MockNativeConfig = { permissions?: string[]; endpoint?: string };
  return {
    FileManager: React.forwardRef<
      HTMLDivElement,
      { onError?: () => void; onFileOpened?: (event: CustomEvent) => void }
    >(({ onError, onFileOpened }, forwardedRef) => {
      const [config, setConfig] = React.useState<MockNativeConfig>();
      const [pickedFile, setPickedFile] = React.useState('');
      const [nativeDrop, setNativeDrop] = React.useState(false);
      const elementRef = React.useRef<HTMLDivElement>(null);
      React.useImperativeHandle(forwardedRef, () => {
        const element = elementRef.current as
          | (HTMLDivElement & { config?: MockNativeConfig })
          | null;
        if (!element) throw new Error('FileX element is unavailable');
        Object.defineProperty(element, 'config', {
          configurable: true,
          get: () => config,
          set: setConfig,
        });
        return element;
      }, [config]);
      return React.createElement(
        'div',
        {
          ref: elementRef,
          onClick: (event: React.MouseEvent<HTMLDivElement>) => {
            if (event.target !== event.currentTarget) return;
            if (mockNativeDownloadUrl) {
              globalThis.open(mockNativeDownloadUrl, '_blank');
              return;
            }
            onError?.();
          },
          onDoubleClick: () =>
            onFileOpened?.(
              new CustomEvent('file-opened', {
                detail: mockWrappedEvent
                  ? [{ path: mockOpenedPath, basename: mockOpenedName }]
                  : { path: mockOpenedPath, basename: mockOpenedName },
              }),
            ),
          onDrop: (event: React.DragEvent<HTMLDivElement>) => {
            event.preventDefault();
            if (config?.permissions?.includes('files.create')) setNativeDrop(true);
          },
          'data-testid': 'native-filex',
        },
        React.createElement(
          'div',
          { className: 'fe-toolbar__primary' },
          config?.permissions?.includes('files.create') &&
            React.createElement(
              React.Fragment,
              null,
              React.createElement(
                'button',
                {
                  type: 'button',
                  'aria-label': 'filex-native-upload',
                  onClick: () => elementRef.current?.querySelector('input')?.click(),
                },
                'Upload',
              ),
              React.createElement('input', {
                type: 'file',
                hidden: true,
                'aria-label': 'filex-native-picker',
                onChange: (event: React.ChangeEvent<HTMLInputElement>) =>
                  setPickedFile(event.currentTarget.files?.[0]?.name ?? ''),
              }),
            ),
        ),
        pickedFile && React.createElement('p', { role: 'status' }, pickedFile),
        nativeDrop && React.createElement('p', { role: 'status' }, 'filex-native-drop-received'),
      );
    }),
  };
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = render(
    <QueryClientProvider client={client}>
      <Workspace />
    </QueryClientProvider>,
  );
  return { ...page, client };
}

function revalidateSession(client: QueryClient) {
  return act(async () => {
    await client.refetchQueries({ queryKey: [QueryKeys.filexNativeSession, 'employee', '764'] });
  });
}

function configuration(): ExplorerConfig {
  return (screen.getByTestId('native-filex') as HTMLElement & { config: ExplorerConfig }).config;
}
beforeEach(() => {
  mockToken = 'first-host-jwt';
  mockReady = true;
  mockOpenedPath = 'Documents://764/report.txt';
  mockOpenedName = 'report.txt';
  mockConversationId = '';
  mockWrappedEvent = false;
  mockContextError = false;
  mockLocked = false;
  mockNativeDownloadUrl = null;
  mockRefetchContext.mockReset().mockResolvedValue({ isSuccess: true });
  jest.spyOn(dataService, 'getFilexNativeSession').mockResolvedValue({
    status: 'ready',
    resourceId: 'company:1',
    groupId: '764',
    rootPath: 'Documents://764',
    displayName: 'Documents',
  });
  jest.spyOn(dataService, 'getFilexUploadCapability').mockResolvedValue({ status: 'disabled' });
});

it('opens the single configured FileX endpoint without a connection selector', async () => {
  const getSession = jest.mocked(dataService.getFilexNativeSession);
  mount();
  await screen.findByTestId('native-filex');
  expect(getSession).toHaveBeenCalledWith('764');
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  await waitFor(() => {
    expect(configuration().endpoint).toContain('resourceId=company%3A1');
    expect(configuration()).toMatchObject({
      uiProfile: 'simple',
      sideNav: false,
      connections: false,
      showInfoPanel: false,
    });
  });
  await waitFor(() =>
    expect(dataService.getFilexUploadCapability).toHaveBeenCalledWith(
      '764',
      'company:1',
      expect.any(AbortSignal),
    ),
  );
});

it('shows a retry when loading the project FileX endpoint fails transiently', async () => {
  const getSession = jest.mocked(dataService.getFilexNativeSession);
  getSession
    .mockRejectedValueOnce(
      Object.assign(new Error('temporarily unavailable'), {
        isAxiosError: true,
        response: { status: 503 },
      }),
    )
    .mockRejectedValueOnce(
      Object.assign(new Error('temporarily unavailable'), {
        isAxiosError: true,
        response: { status: 503 },
      }),
    )
    .mockResolvedValueOnce({
      status: 'ready',
      resourceId: 'company-b:1',
      groupId: '764',
      rootPath: 'Documents://764',
      displayName: 'Documents',
    });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_retry' }, { timeout: 4000 }));
  await screen.findByTestId('native-filex');
  expect(getSession).toHaveBeenLastCalledWith('764');
});
afterEach(() => {
  window.open = originalWindowOpen;
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  jest.restoreAllMocks();
});

function nativeDownloadUrl(path: string): string {
  const endpoint = configuration().endpoint;
  if (!endpoint) throw new Error('Native FileX endpoint is required');
  const url = new URL(endpoint, window.location.origin);
  url.searchParams.set('action', 'download');
  url.searchParams.set('path', path);
  return url.href;
}

function readBlobBytes(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error('FileX download blob did not return bytes'));
    });
    reader.addEventListener('error', () => reject(reader.error ?? new Error('File read failed')));
    reader.readAsArrayBuffer(blob);
  });
}

it('keeps the captured native token getter current after host JWT refresh', async () => {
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
  expect(config.opsList).toContain('/api/files/ops?resourceId=');
  expect(config.copy).toContain('/api/files/copy?resourceId=');
  expect(config.uploadBegin).toBeUndefined();
  expect(config.opsShow).toBeUndefined();
  expect(config.pathPersist).toBe('none');
  expect(config.multiStorageRoot).toBe(true);
  expect(config.openInHost).toBe(true);
  expect(config.endpoint).toContain('/api/filex/native/764/api/files/manager');
  expect(config.capabilities).toContain('resourceId=company%3A1');
  expect(config.limits).toContain('resourceId=company%3A1');
  expect(config.me).toContain('resourceId=company%3A1');
});

it('downloads native FileX bytes through the authenticated host API and preserves the file hash', async () => {
  const open = jest.spyOn(window, 'open').mockReturnValue(null);
  const content = 'synthetic FileX download bytes';
  const blob = new Blob([content], { type: 'text/plain' });
  let downloadedBlob: Blob | undefined;
  URL.createObjectURL = jest.fn((value) => {
    downloadedBlob = value instanceof Blob ? value : undefined;
    return 'blob:filex-download';
  });
  URL.revokeObjectURL = jest.fn();
  const click = jest
    .spyOn(HTMLAnchorElement.prototype, 'click')
    .mockImplementation(() => undefined);
  const getContent = jest.spyOn(dataService, 'getFilexFileContent').mockResolvedValue({
    data: blob,
  } as never);
  mount();
  const explorer = await screen.findByTestId('native-filex');
  mockNativeDownloadUrl = nativeDownloadUrl('brf://Documents/764/reports/report.txt');

  fireEvent.click(explorer);

  await waitFor(() =>
    expect(getContent).toHaveBeenCalledWith(
      '764',
      'reports/report.txt',
      'company:1',
      expect.any(AbortSignal),
    ),
  );
  await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
  expect(open).not.toHaveBeenCalled();
  expect(URL.createObjectURL).toHaveBeenCalledWith(blob);
  expect(downloadedBlob).toBe(blob);
  const actualHash = createHash('sha256')
    .update(Buffer.from(await readBlobBytes(downloadedBlob!)))
    .digest('hex');
  const expectedHash = createHash('sha256').update(content).digest('hex');
  expect(actualHash).toBe(expectedHash);
});

it('blocks a native download path outside the assigned project root', async () => {
  const open = jest.spyOn(window, 'open').mockReturnValue(null);
  const getContent = jest.spyOn(dataService, 'getFilexFileContent');
  mount();
  const explorer = await screen.findByTestId('native-filex');
  mockNativeDownloadUrl = nativeDownloadUrl('brf://Other/764/private.txt');

  fireEvent.click(explorer);

  expect(await screen.findByText('com_ui_filex_download_invalid_path')).toBeInTheDocument();
  expect(getContent).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it.each([
  [401, 'com_ui_filex_download_unauthorized'],
  [403, 'com_ui_filex_download_denied'],
  [409, 'com_ui_filex_download_resource_changed'],
  [413, 'com_ui_filex_download_too_large'],
  [503, 'com_ui_filex_download_failed'],
] as const)(
  'reports FileX download failure %s without opening an unauthenticated URL',
  async (status, message) => {
    const open = jest.spyOn(window, 'open').mockReturnValue(null);
    jest.spyOn(dataService, 'getFilexFileContent').mockRejectedValue(
      Object.assign(new Error('request failed'), {
        isAxiosError: true,
        response: { status },
      }),
    );
    mount();
    const explorer = await screen.findByTestId('native-filex');
    mockNativeDownloadUrl = nativeDownloadUrl('Documents://764/report.pdf');

    fireEvent.click(explorer);

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(open).not.toHaveBeenCalled();
  },
);

it('keeps FileX native upload and drag-drop while omitting the host upload UI', async () => {
  jest.mocked(dataService.getFilexUploadCapability).mockResolvedValue({
    status: 'ready',
    resourceId: 'company:1',
    maxUploadBytes: 10485760,
  });
  mount();
  const explorer = await screen.findByTestId('native-filex');
  await waitFor(() => {
    expect(configuration().permissions).toContain('files.create');
  });
  expect(configuration()).toMatchObject({
    uiProfile: 'simple',
    showInfoPanel: false,
    sideNav: false,
  });
  expect(await screen.findByRole('button', { name: 'filex-native-upload' })).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: /upload/i })).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'com_ui_filex_upload' })).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  const picker = screen.getByLabelText('filex-native-picker') as HTMLInputElement;
  const pickerClick = jest.spyOn(picker, 'click');
  fireEvent.click(screen.getByRole('button', { name: 'filex-native-upload' }));
  expect(pickerClick).toHaveBeenCalledTimes(1);
  const file = new File(['native selection'], 'native.txt', { type: 'text/plain' });
  fireEvent.change(picker, { target: { files: [file] } });
  expect(await screen.findByText('native.txt')).toBeInTheDocument();
  fireEvent.drop(explorer, {
    dataTransfer: { types: ['Files'], files: [file] } as unknown as DataTransfer,
  });
  expect(await screen.findByText('filex-native-drop-received')).toBeInTheDocument();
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
  expect(screen.queryByRole('button', { name: 'filex-native-upload' })).not.toBeInTheDocument();
  expect(configuration().permissions).toEqual(['files.download']);
});

it('shows a separate upload failure while preserving the readable file view', async () => {
  jest
    .mocked(dataService.getFilexUploadCapability)
    .mockRejectedValue(new Error('write unavailable'));
  mount();
  await screen.findByText('com_ui_filex_upload_unavailable');
  expect(screen.getByTestId('native-filex')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'filex-native-upload' })).not.toBeInTheDocument();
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

it('revokes native write permissions after session revalidation fails', async () => {
  jest.mocked(dataService.getFilexUploadCapability).mockResolvedValue({
    status: 'ready',
    resourceId: 'company:1',
    maxUploadBytes: 10485760,
  });
  const getSession = jest.mocked(dataService.getFilexNativeSession);
  const { client } = mount();
  const explorer = await screen.findByTestId('native-filex');
  await screen.findByRole('button', { name: 'filex-native-upload' });
  const unavailable = Object.assign(new Error('temporarily unavailable'), {
    isAxiosError: true,
    response: { status: 503 },
  });
  getSession.mockRejectedValueOnce(unavailable).mockRejectedValueOnce(unavailable);
  await revalidateSession(client);
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_filex_unavailable');
  expect(configuration().permissions).toEqual(['files.download']);
  expect(screen.queryByRole('button', { name: 'filex-native-upload' })).not.toBeInTheDocument();
  const file = new File(['blocked'], 'blocked.txt');
  fireEvent.drop(explorer, {
    dataTransfer: { types: ['Files'], files: [file] } as unknown as DataTransfer,
  });
  expect(screen.queryByText('filex-native-drop-received')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByRole('button', { name: 'filex-native-upload' })).toBeInTheDocument();
  expect(configuration().permissions).toContain('files.create');
});

it.each([401, 403])('hides cached files after session revalidation returns %s', async (status) => {
  const getSession = jest.mocked(dataService.getFilexNativeSession);
  const { client } = mount();
  await screen.findByTestId('native-filex');
  getSession.mockRejectedValueOnce(
    Object.assign(new Error('access denied'), { isAxiosError: true, response: { status } }),
  );

  await revalidateSession(client);

  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_filex_unavailable');
  expect(screen.queryByTestId('native-filex')).not.toBeInTheDocument();
  expect(getSession).toHaveBeenCalledTimes(2);
});

it('uses the authenticated host preview for a file in the bound root', async () => {
  mount();
  await screen.findByTestId('native-filex');
  fireEvent.doubleClick(screen.getByTestId('native-filex'));
  expect(screen.getByTestId('host-preview')).toHaveTextContent('report.txt');
});

it('opens an Office file directly in the read-only ONLYOFFICE workspace', async () => {
  mockOpenedPath = 'Documents://764/Checklist.xlsx';
  mockOpenedName = 'Checklist.xlsx';
  const open = jest.spyOn(window, 'open').mockImplementation(() => null);
  mount();
  await screen.findByTestId('native-filex');
  fireEvent.doubleClick(screen.getByTestId('native-filex'));

  expect(screen.queryByTestId('host-preview')).not.toBeInTheDocument();
  const [openedUrl, target, features] = open.mock.calls[0];
  expect(target).toBe('_blank');
  expect(features).toContain('noopener');
  const url = new URL(openedUrl as string);
  expect(url.pathname).toBe('/office-preview');
  expect(url.searchParams.get('sourceKind')).toBe('filex');
  expect(url.searchParams.get('projectId')).toBe('764');
  expect(url.searchParams.get('path')).toBe('Checklist.xlsx');
  expect(url.searchParams.get('resourceId')).toBe('company:1');
  expect(url.searchParams.get('fileName')).toBe('Checklist.xlsx');
});

it('routes Office files by their confined path when FileX omits the basename extension', async () => {
  mockOpenedPath = 'Documents://764/Checklist.xlsx';
  mockOpenedName = 'Checklist';
  const open = jest.spyOn(window, 'open').mockImplementation(() => null);
  mount();
  await screen.findByTestId('native-filex');
  fireEvent.doubleClick(screen.getByTestId('native-filex'));

  expect(screen.queryByTestId('host-preview')).not.toBeInTheDocument();
  const url = new URL(open.mock.calls[0][0] as string);
  expect(url.pathname).toBe('/office-preview');
  expect(url.searchParams.get('fileName')).toBe('Checklist.xlsx');
});

it('keeps the active chat id when opening an Office file from FileX', async () => {
  mockConversationId = 'active-conversation';
  mockOpenedPath = 'Documents://764/Checklist.xlsx';
  mockOpenedName = 'Checklist.xlsx';
  const open = jest.spyOn(window, 'open').mockImplementation(() => null);
  mount();
  await screen.findByTestId('native-filex');
  fireEvent.doubleClick(screen.getByTestId('native-filex'));

  const url = new URL(open.mock.calls[0][0] as string);
  expect(url.searchParams.get('conversationId')).toBe('active-conversation');
});

it.each(['Documents://764/report.pdf', 'brf://Documents/764/report.pdf'])(
  'accepts the published Vue custom-event envelope for %s',
  async (path) => {
    mockOpenedPath = path;
    mockOpenedName = 'report';
    mockWrappedEvent = true;
    const open = jest.spyOn(window, 'open').mockImplementation(() => null);
    mount();
    await screen.findByTestId('native-filex');
    fireEvent.doubleClick(screen.getByTestId('native-filex'));
    expect(screen.queryByTestId('host-preview')).not.toBeInTheDocument();
    const url = new URL(open.mock.calls[0][0] as string);
    expect(url.pathname).toBe('/office-preview');
    expect(url.searchParams.get('path')).toBe('report.pdf');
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

it('keeps the file browser mounted when FileX reports a listing error', async () => {
  mount();
  await screen.findByTestId('native-filex');
  const explorer = screen.getByTestId('native-filex');
  fireEvent(
    explorer,
    new CustomEvent('error', {
      detail: { message: 'temporary listing failure', context: { path: 'Documents://764' } },
    }),
  );
  expect(screen.getByTestId('native-filex')).toBeInTheDocument();
  expect(screen.queryByText('com_ui_filex_unavailable')).not.toBeInTheDocument();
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
