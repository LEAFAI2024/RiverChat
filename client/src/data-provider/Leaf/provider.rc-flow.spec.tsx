import { render, waitFor } from '@testing-library/react';
import { requestRcAccount } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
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
  requestRcAccount: jest.fn(),
}));
jest.mock('./hooks', () => ({ useLeafContext: () => mockContext(), useLeafRefresh: () => ({}) }));
jest.mock('./session', () => ({
  canRecheckRemoteLeafLogin: () => false,
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockActive,
  subscribeLeafSession: () => () => {},
}));
jest.mock('./composer-provider', () => ({
  LeafComposerProvider: () => <div>drafts pending</div>,
  NativeComposerBoundary: ({ children }: React.PropsWithChildren) => <>{children}</>,
}));

it('requests RC setup after LEAF context is ready, rechecks on site switch and stops on logout', async () => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const request = jest.mocked(requestRcAccount);
  request.mockImplementation(async (_path, _token, _signal, _fetcher, _method, body) => ({
    status: 200,
    body: { ok: true, value: { status: 'ready', projectId: body?.projectId } },
  }));
  mockActive = true;
  mockAuth.mockReturnValue({ isAuthenticated: true, user: { provider: 'leaf', id: 'B' } });
  mockContext.mockReturnValue({
    locked: false,
    data: { room: { type: 'single', groupIds: ['one'], state: 'READY' } },
  });
  const renderTree = () => (
    <QueryClientProvider client={client}>
      <LeafLifecycleProvider>
        <div>content</div>
      </LeafLifecycleProvider>
    </QueryClientProvider>
  );
  const view = render(renderTree());
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  expect(request.mock.calls[0][4]).toBe('POST');
  mockContext.mockReturnValue({
    locked: false,
    data: { room: { type: 'single', groupIds: ['two'], state: 'READY' } },
  });
  view.rerender(renderTree());
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  mockActive = false;
  mockAuth.mockReturnValue({ isAuthenticated: false, user: null });
  view.rerender(renderTree());
  expect(request).toHaveBeenCalledTimes(2);
});
