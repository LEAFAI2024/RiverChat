import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { leafRcSelectionQueryKey } from '~/data-provider/Leaf/requestRoom';
import { requestRcPreview } from './rcPreviewTransport';
import RcAccountPreview from './RcAccountPreview';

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
  RcAccountSelector: ({
    state,
    onSelect,
  }: {
    state: { status: string; accounts?: { id: string; version: number }[] };
    onSelect: (selection: {
      rcId: string;
      assignmentVersion: number;
      session: { accountId: string; generation: number };
    }) => void;
  }) => (
    <>
      <div data-testid="state">{state.status}</div>
      {state.accounts?.map((account) => (
        <button
          key={account.id}
          type="button"
          onClick={() =>
            onSelect({
              rcId: account.id,
              assignmentVersion: account.version,
              session: { accountId: 'account', generation: 1 },
            })
          }
        >
          Select {account.id}
        </button>
      ))}
    </>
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
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toBe('/api/auth/leaf/rc/accounts');
  expect(request.mock.calls[0][4]).toBeUndefined();
  expect(client.getMutationCache().getAll()).toHaveLength(0);
});
it('publishes only a context-confirmed selection into this tab QueryClient', async () => {
  request
    .mockResolvedValueOnce({
      status: 200,
      body: {
        ok: true,
        value: [{ id: 'rc-existing', projectId: 'site', projectName: 'Site', version: 3 }],
      },
    })
    .mockResolvedValueOnce({
      status: 200,
      body: { ok: true, value: { id: 'rc-existing', projectId: 'site', version: 3 } },
    });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderPreview(client);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rc_preview_title' }));
  await screen.findByRole('button', { name: 'Select rc-existing' });
  fireEvent.click(screen.getByRole('button', { name: 'Select rc-existing' }));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('ready'));
  await waitFor(() =>
    expect(client.getQueryData(leafRcSelectionQueryKey('account'))).toEqual({
      id: 'rc-existing',
      version: 3,
      accountId: 'account',
      sessionGeneration: 1,
    }),
  );
  expect(request.mock.calls[1][0]).toBe(
    '/api/auth/leaf/rc/accounts/rc-existing/context?version=3',
  );
});
it('removes a confirmed selection when the refreshed assignment version is stale', async () => {
  request
    .mockResolvedValueOnce({
      status: 200,
      body: {
        ok: true,
        value: [{ id: 'rc-existing', projectId: 'site', projectName: 'Site', version: 3 }],
      },
    })
    .mockResolvedValueOnce({
      status: 200,
      body: { ok: true, value: { id: 'rc-existing', projectId: 'site', version: 3 } },
    })
    .mockResolvedValueOnce({
      status: 200,
      body: {
        ok: true,
        value: [{ id: 'rc-existing', projectId: 'site', projectName: 'Site', version: 4 }],
      },
    });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderPreview(client);
  const toggle = screen.getByRole('button', { name: 'com_ui_rc_preview_title' });
  fireEvent.click(toggle);
  await screen.findByRole('button', { name: 'Select rc-existing' });
  fireEvent.click(screen.getByRole('button', { name: 'Select rc-existing' }));
  await waitFor(() => expect(client.getQueryData(leafRcSelectionQueryKey('account'))).toBeDefined());
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  await waitFor(() =>
    expect(client.getQueryData(leafRcSelectionQueryKey('account'))).toBeUndefined(),
  );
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
