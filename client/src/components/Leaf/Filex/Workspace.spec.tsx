import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ExplorerConfig } from '@brftech/filex-react';
import Workspace from './Workspace';

let mockToken = 'first-host-jwt';
let mockReady = true;
let mockOpenedPath = 'Documents://764/report.pdf';
jest.mock('../Nextcloud/Preview', () => ({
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
    locked: false,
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
              detail: { path: mockOpenedPath, basename: 'report.pdf' },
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
  jest.spyOn(dataService, 'getFilexNativeSession').mockResolvedValue({
    resourceId: 'company:1',
    groupId: '764',
    rootPath: 'Documents://764',
    displayName: 'Documents',
  });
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
  expect(config.pathPersist).toBe('none');
  expect(config.openInHost).toBe(true);
  expect(config.endpoint).toContain('/api/filex/native/764/api/files/manager');
});

it('uses the authenticated host preview for a file in the bound root', async () => {
  mount();
  await screen.findByTestId('native-filex');
  fireEvent.doubleClick(screen.getByTestId('native-filex'));
  expect(screen.getByTestId('host-preview')).toHaveTextContent('report.pdf');
});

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
