import { requestRcAccount } from 'librechat-data-provider';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { leafRcSelectionQueryKey } from './requestRoom';
import { LeafLifecycleProvider } from './provider';

const mockContext = jest.fn();
const mockAuth = jest.fn();
let mockActive = true;
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => mockAuth() }));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('@librechat/client', () => ({ Button: () => null }));
jest.mock('librechat-data-provider', () => ({
  QueryKeys: { leafRcAuto: 'leafRcAuto', leafRcAccounts: 'leafRcAccounts' },
  getTokenHeader: () => 'fixture',
  rcAutoEndpoint: () => '/api/auth/leaf/rc/accounts/auto',
  rcSelectionEndpoint: () => '/api/auth/leaf/rc/accounts/selection',
  requestRcAccount: jest.fn(),
}));
jest.mock('./hooks', () => ({ useLeafContext: () => mockContext(), useLeafRefresh: () => ({}) }));
jest.mock('./session', () => ({
  canRecheckRemoteLeafLogin: () => false,
  getLeafSessionState: () => 'active',
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockActive,
  subscribeLeafSession: () => () => {},
}));
jest.mock('./composer-provider', () => ({
  LeafComposerProvider: () => <div data-testid="drafts-pending" />,
  NativeComposerBoundary: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));

it('requests RC setup after LEAF context is ready, rechecks on site switch and stops on logout', async () => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const request = jest.mocked(requestRcAccount);
  let selectionReads = 0;
  let resolveInitialSelection!: (value: { status: number; body: unknown }) => void;
  request.mockImplementation(async (path, _token, _signal, _fetcher, method, body) => {
    if (path.endsWith('/selection')) {
      selectionReads += 1;
      if (selectionReads === 1) {
        return new Promise((resolve) => {
          resolveInitialSelection = resolve;
        });
      }
      return {
        status: 200,
        body: {
          ok: true,
          value: {
            state: 'auto',
            selection: { id: 'rc-one', projectId: 'one', projectName: 'One', version: 2 },
          },
        },
      };
    }
    return {
      status: 200,
      body: {
        ok: true,
        value: {
          status: 'ready',
          projectId: body && 'projectId' in body ? body.projectId : 'one',
        },
      },
    };
  });
  mockActive = true;
  mockAuth.mockReturnValue({ isAuthenticated: true, user: { provider: 'leaf', id: 'B' } });
  mockContext.mockReturnValue({
    locked: false,
    data: { room: { type: 'single', groupIds: ['one'], state: 'READY' } },
  });
  const renderTree = () => (
    <QueryClientProvider client={client}>
      <LeafLifecycleProvider>
        <div data-testid="content" />
      </LeafLifecycleProvider>
    </QueryClientProvider>
  );
  const view = render(renderTree());
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(request.mock.calls.some((call) => call[4] === 'POST')).toBe(true);
  expect(request.mock.calls.some((call) => call[0].endsWith('/selection'))).toBe(true);
  expect(selectionReads).toBe(2);
  expect(client.getQueryData(leafRcSelectionQueryKey('B'))).toEqual({
    id: 'rc-one',
    version: 2,
    accountId: 'B',
    sessionGeneration: 1,
  });
  await act(async () => {
    resolveInitialSelection({ status: 200, body: { ok: true, value: { state: 'none' } } });
  });
  expect(client.getQueryData(leafRcSelectionQueryKey('B'))).toEqual({
    id: 'rc-one',
    version: 2,
    accountId: 'B',
    sessionGeneration: 1,
  });
  mockContext.mockReturnValue({
    locked: false,
    data: { room: { type: 'single', groupIds: ['two'], state: 'READY' } },
  });
  view.rerender(renderTree());
  await waitFor(() => expect(request).toHaveBeenCalledTimes(5));
  mockActive = false;
  mockAuth.mockReturnValue({ isAuthenticated: false, user: null });
  view.rerender(renderTree());
  expect(request).toHaveBeenCalledTimes(5);
});

it('keeps the existing authorized RC selected and reports auto-setup failure', async () => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const request = jest.mocked(requestRcAccount);
  request.mockImplementation(async (path) =>
    path.endsWith('/selection')
      ? {
          status: 200,
          body: {
            ok: true,
            value: {
              state: 'auto',
              selection: { id: 'existing-rc', projectId: 'one', projectName: 'One', version: 2 },
            },
          },
        }
      : { status: 503, body: { ok: false, error: 'RC_ACCESS_UNAVAILABLE' } },
  );
  mockActive = true;
  mockAuth.mockReturnValue({ isAuthenticated: true, user: { provider: 'leaf', id: 'B' } });
  mockContext.mockReturnValue({
    locked: false,
    data: { room: { type: 'single', groupIds: ['one'], state: 'READY' } },
  });
  render(
    <QueryClientProvider client={client}>
      <LeafLifecycleProvider>
        <div data-testid="content" />
      </LeafLifecycleProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('com_ui_rc_auto_failed'));
  await waitFor(() =>
    expect(client.getQueryData(leafRcSelectionQueryKey('B'))).toEqual({
      id: 'existing-rc',
      version: 2,
      accountId: 'B',
      sessionGeneration: 1,
    }),
  );
});
