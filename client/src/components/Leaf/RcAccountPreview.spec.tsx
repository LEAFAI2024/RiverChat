import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import RcAccountPreview from './RcAccountPreview';
import { requestRcPreview } from './rcPreviewTransport';

jest.mock('@librechat/client', () => ({
  Button: ({
    children,
    ...props
  }: React.PropsWithChildren<React.ButtonHTMLAttributes<HTMLButtonElement>>) => (
    <button {...props}>{children}</button>
  ),
}));
jest.mock('librechat-data-provider', () => ({
  apiBaseUrl: () => '',
  getTokenHeader: () => 'token',
  QueryKeys: { leafRcAccounts: 'leafRcAccounts', leafRcEnsure: 'leafRcEnsure' },
  rcAccountsEndpoint: () => '/api/auth/leaf/rc/accounts',
  rcEnsureEndpoint: () => '/api/auth/leaf/rc/accounts/ensure',
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
let mockSessionCurrent = true;
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockSessionCurrent,
  subscribeLeafSession: () => () => {},
}));
jest.mock('./rcPreviewTransport', () => ({ requestRcPreview: jest.fn() }));
jest.mock('./RcAccountSelector', () => ({
  RcAccountSelector: ({ state }: { state: { status: string } }) => (
    <div data-testid="state">{state.status}</div>
  ),
}));

const request = jest.mocked(requestRcPreview);
const renderPreview = (
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  }),
) =>
  render(
    <QueryClientProvider client={client}>
      <RcAccountPreview accountId="account" />
    </QueryClientProvider>,
  );
beforeEach(() => {
  request.mockReset();
  mockSessionCurrent = true;
});
it('reads assigned accounts without creating any RC', async () => {
  request.mockResolvedValueOnce({
    status: 200,
    body: {
      ok: true,
      value: [{ id: 'rc-existing', projectId: 'site', projectName: 'Site', version: 1 }],
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderPreview(client);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('ready'));
  expect(screen.getByRole('status').textContent).toBe('com_ui_rc_setup_pending');
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe('/api/auth/leaf/rc/accounts');
  expect(request.mock.calls[0][4]).toBeUndefined();
  expect(client.getMutationCache().getAll()).toHaveLength(0);
});
it('reports an unauthorized list request without exposing accounts', async () => {
  request.mockResolvedValueOnce({ status: 403, body: null });
  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('forbidden'));
});
it('does not publish a response after the session changes', async () => {
  let resolve!: (value: { status: number; body: unknown }) => void;
  request.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  mockSessionCurrent = false;
  await act(async () => {
    resolve({ status: 200, body: { ok: true, value: [] } });
  });
  expect(screen.getByTestId('state').textContent).not.toBe('ready');
});
it('does not reuse the previous account response after switching accounts', async () => {
  request
    .mockResolvedValueOnce({ status: 200, body: { ok: true, value: [] } })
    .mockResolvedValueOnce({ status: 403, body: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <RcAccountPreview accountId="first" />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('ready'));
  view.rerender(
    <QueryClientProvider client={client}>
      <RcAccountPreview accountId="second" />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('forbidden'));
  expect(request).toHaveBeenCalledTimes(2);
});
