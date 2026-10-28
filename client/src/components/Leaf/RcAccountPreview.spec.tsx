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
it('creates eligible accounts before reading the list', async () => {
  request
    .mockResolvedValueOnce({ status: 204, body: null })
    .mockResolvedValueOnce({ status: 200, body: { ok: true, value: [] } });
  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('ready'));
  expect(request.mock.calls[0][0]).toContain('/rc/accounts/ensure');
  expect(request.mock.calls[0][4]).toBe('POST');
  expect(request.mock.calls[1][0]).toContain('/rc/accounts');
});
it('does not fetch a list when provisioning is denied', async () => {
  request.mockResolvedValueOnce({ status: 403, body: null });
  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('forbidden'));
  expect(request).toHaveBeenCalledTimes(1);
});

it('reports project permissions awaiting synchronization', async () => {
  request.mockResolvedValueOnce({
    status: 503,
    body: { ok: false, error: 'RC_PROJECT_AUTHORITY_UNAVAILABLE' },
  });
  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('syncRequired'));
  expect(request).toHaveBeenCalledTimes(1);
});

it('does not treat an unexpected successful provisioning body as a list', async () => {
  request.mockResolvedValueOnce({ status: 200, body: { ok: true, value: [] } });
  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('unavailable'));
  expect(request).toHaveBeenCalledTimes(1);
});
it('does not read the list if the session changes during provisioning', async () => {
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
    resolve({ status: 204, body: null });
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it('does not retain the authorization token in mutation variables', async () => {
  let resolve!: (value: { status: number; body: unknown }) => void;
  request.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  renderPreview(client);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  expect(request.mock.calls[0][1]).toBe('token');
  expect(JSON.stringify(client.getMutationCache().getAll()[0].state.variables)).not.toContain(
    'token',
  );
  await act(async () => {
    resolve({ status: 403, body: null });
  });
});

it('does not send a request if the session changes before the mutation executes', async () => {
  renderPreview();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  mockSessionCurrent = false;
  await act(async () => {});
  expect(request).not.toHaveBeenCalled();
});

it('does not reuse the previous account response after switching accounts', async () => {
  request
    .mockResolvedValueOnce({ status: 204, body: null })
    .mockResolvedValueOnce({ status: 200, body: { ok: true, value: [] } })
    .mockResolvedValueOnce({ status: 403, body: null });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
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
  expect(request).toHaveBeenCalledTimes(3);
});
