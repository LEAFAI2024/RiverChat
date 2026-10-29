import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { hasDuplicateRcAccountLabels, rcAccountLabel } from '~/components/Leaf/rcAccountChoice';
import { leafRcSelectionQueryKey } from '~/data-provider/Leaf/requestRoom';
import { requestRcPreview } from '~/components/Leaf/rcPreviewTransport';
import RcAccountSelection from './RcAccountSelection';

it('flags same-project RC accounts without inventing display identities', () => {
  const accounts = [
    { id: 'private-rc-a', projectId: 'site', projectName: 'Hillcrest', version: 1 },
    { id: 'private-rc-b', projectId: 'site', projectName: 'Hillcrest', version: 2 },
  ];
  expect(accounts.map((account) => rcAccountLabel(account))).toEqual(['Hillcrest', 'Hillcrest']);
  expect([...accounts].reverse().map((account) => rcAccountLabel(account))).toEqual([
    'Hillcrest',
    'Hillcrest',
  ]);
  expect(hasDuplicateRcAccountLabels(accounts)).toBe(true);
  expect(accounts.map((account) => rcAccountLabel(account)).join(' ')).not.toMatch(/private-rc/);
});

it('does not invent labels for projects whose names are missing', () => {
  const accounts = [
    { id: 'opaque-b', projectId: 'project-b', projectName: null, version: 1 },
    { id: 'opaque-a2', projectId: 'project-a', projectName: '', version: 2 },
    { id: 'opaque-a1', projectId: 'project-a', projectName: null, version: 1 },
  ];
  expect(accounts.map((account) => rcAccountLabel(account))).toEqual([null, null, null]);
  expect(hasDuplicateRcAccountLabels(accounts)).toBe(true);
  const reordered = [...accounts].reverse();
  expect(reordered.map((account) => rcAccountLabel(account))).toEqual([null, null, null]);
  expect(accounts.map((account) => rcAccountLabel(account)).join(' ')).not.toMatch(
    /opaque|project-/,
  );
});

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
  rcSelectionEndpoint: () => '/api/auth/leaf/rc/accounts/selection',
  rcEnsureEndpoint: () => '/api/auth/leaf/rc/accounts/ensure',
}));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string, params?: Record<string, string>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));
let mockSessionCurrent = true;
let mockUserId = 'account';
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: { id: mockUserId } }) }));
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockSessionCurrent,
  subscribeLeafSession: () => () => {},
}));
jest.mock('~/components/Leaf/rcPreviewTransport', () => ({ requestRcPreview: jest.fn() }));
jest.mock('~/components/Leaf/RcAccountSelector', () => ({
  RcAccountSelector: ({
    state,
    selection,
    onSelect,
  }: {
    state: { status: string; accounts?: { id: string; version: number }[] };
    selection: { rcId: string } | null;
    onSelect: (selection: {
      rcId: string;
      assignmentVersion: number;
      session: { accountId: string; generation: number };
    }) => void;
  }) => (
    <>
      <div data-testid="state">{state.status}</div>
      <div data-testid="selected-rc">{selection?.rcId ?? ''}</div>
      {state.accounts?.map((account) => (
        <button
          key={account.id}
          aria-label={account.id}
          type="button"
          onClick={() =>
            onSelect({
              rcId: account.id,
              assignmentVersion: account.version,
              session: { accountId: 'account', generation: 1 },
            })
          }
        />
      ))}
    </>
  ),
}));

const request = jest.mocked(requestRcPreview);
const renderSelection = (
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  }),
) =>
  render(
    <QueryClientProvider client={client}>
      <RcAccountSelection />
    </QueryClientProvider>,
  );
beforeEach(() => {
  request.mockReset();
  mockSessionCurrent = true;
  mockUserId = 'account';
});
it('uses a readable project label without showing technical account identifiers', () => {
  expect(
    rcAccountLabel({
      id: 'long-internal-id',
      projectId: 'internal-project-id',
      projectName: 'Hillcrest',
      version: 1,
    }),
  ).toBe('Hillcrest');
  expect(
    rcAccountLabel({
      id: 'long-internal-id',
      projectId: 'internal-project-id',
      projectName: null,
      version: 1,
    }),
  ).toBeNull();
});
it('uses the server-selected sole project without exposing a selector', async () => {
  request.mockResolvedValueOnce({
    status: 200,
    body: {
      ok: true,
      value: {
        state: 'auto',
        selection: { id: 'rc-existing', projectId: 'site', projectName: 'Site', version: 1 },
      },
    },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderSelection(client);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  expect(request.mock.calls[0][0]).toBe('/api/auth/leaf/rc/accounts/selection');
  expect(request.mock.calls[0][4]).toBeUndefined();
  expect(client.getMutationCache().getAll()).toHaveLength(0);
  expect(client.getQueryData(leafRcSelectionQueryKey('account'))).toEqual({
    id: 'rc-existing',
    version: 1,
    accountId: 'account',
    sessionGeneration: 1,
  });
  await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
  expect(await screen.findByText('com_ui_rc_active_selection:{"project":"Site"}')).toBeTruthy();
  expect(screen.queryByRole('combobox')).toBeNull();
});
it('shows an active RC without leaking its ID when the project name is absent', async () => {
  request.mockResolvedValueOnce({
    status: 200,
    body: {
      ok: true,
      value: {
        state: 'auto',
        selection: {
          id: 'random-private-uuid',
          projectId: 'private-project-id',
          projectName: null,
          version: 1,
        },
      },
    },
  });
  renderSelection();
  expect(await screen.findByText('com_ui_rc_active_selection_unlabeled')).toBeTruthy();
  expect(document.body).not.toHaveTextContent('random-private-uuid');
  expect(document.body).not.toHaveTextContent('private-project-id');
});
it('requires an explicit selection when multiple projects are available', async () => {
  request
    .mockResolvedValueOnce({
      status: 200,
      body: { ok: true, value: { state: 'required' } },
    })
    .mockResolvedValueOnce({
      status: 200,
      body: {
        ok: true,
        value: [
          { id: 'rc-existing', projectId: 'site', projectName: 'Site', version: 3 },
          { id: 'rc-other', projectId: 'other', projectName: 'Other', version: 1 },
        ],
      },
    })
    .mockResolvedValueOnce({
      status: 200,
      body: {
        ok: true,
        value: { id: 'rc-existing', projectId: 'site', projectName: 'Site', version: 3 },
      },
    });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderSelection(client);
  await screen.findByRole('button', { name: 'rc-existing' });
  expect(await screen.findByText('com_ui_rc_selection_required')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'rc-existing' }));
  await waitFor(() =>
    expect(client.getQueryData(leafRcSelectionQueryKey('account'))).toEqual({
      id: 'rc-existing',
      version: 3,
      accountId: 'account',
      sessionGeneration: 1,
    }),
  );
  expect(request.mock.calls[2][0]).toBe('/api/auth/leaf/rc/accounts/selection');
  expect(request.mock.calls[2][4]).toBe('PUT');
  expect(request.mock.calls[2][5]).toEqual({ id: 'rc-existing', version: 3 });
});
it('rejects an invalid selection response and offers a fresh server check', async () => {
  request
    .mockResolvedValueOnce({ status: 200, body: { ok: true, value: { state: 'required' } } })
    .mockResolvedValueOnce({
      status: 200,
      body: {
        ok: true,
        value: [
          { id: 'rc-one', projectId: 'one', projectName: 'One', version: 1 },
          { id: 'rc-two', projectId: 'two', projectName: 'Two', version: 1 },
        ],
      },
    })
    .mockResolvedValueOnce({ status: 400, body: { error: 'INVALID_RC_SELECTION' } });
  renderSelection();
  fireEvent.click(await screen.findByRole('button', { name: 'rc-one' }));
  expect(await screen.findByText('com_ui_rc_selection_stale')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'com_ui_leaf_retry' })).toBeTruthy();
});
it('restores a saved multi-project choice from the server after a reload', async () => {
  request
    .mockResolvedValueOnce({
      status: 200,
      body: {
        ok: true,
        value: {
          state: 'selected',
          selection: { id: 'rc-saved', projectId: 'site', projectName: 'Hillcrest', version: 4 },
        },
      },
    })
    .mockResolvedValueOnce({
      status: 200,
      body: {
        ok: true,
        value: [
          { id: 'rc-saved', projectId: 'site', projectName: 'Hillcrest', version: 4 },
          { id: 'rc-other', projectId: 'site', projectName: 'Hillcrest', version: 8 },
        ],
      },
    });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  renderSelection(client);
  expect(await screen.findByTestId('selected-rc')).toHaveTextContent('rc-saved');
  expect(client.getQueryData(leafRcSelectionQueryKey('account'))).toEqual({
    id: 'rc-saved',
    version: 4,
    accountId: 'account',
    sessionGeneration: 1,
  });
});
it('does not render project selection in Settings when no project is assigned', async () => {
  request.mockResolvedValueOnce({ status: 200, body: { ok: true, value: { state: 'none' } } });
  renderSelection();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('region', { name: 'com_ui_rc_selection_title' })).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
});
it('shows an accessible retry message when preference lookup is forbidden', async () => {
  request.mockResolvedValueOnce({ status: 403, body: null });
  renderSelection();
  expect(await screen.findByText('com_ui_rc_selection_denied')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'com_ui_leaf_retry' })).toBeTruthy();
});
it('does not publish a response after the session changes', async () => {
  let resolve!: (value: { status: number; body: unknown }) => void;
  request.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  renderSelection();
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  mockSessionCurrent = false;
  await act(async () => {
    resolve({ status: 200, body: { ok: true, value: [] } });
  });
  expect(screen.queryByRole('combobox')).toBeNull();
});
it('does not reuse the previous account response after switching accounts', async () => {
  request
    .mockResolvedValueOnce({ status: 200, body: { ok: true, value: { state: 'none' } } })
    .mockResolvedValueOnce({ status: 403, body: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <RcAccountSelection />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  mockUserId = 'second';
  view.rerender(
    <QueryClientProvider client={client}>
      <RcAccountSelection />
    </QueryClientProvider>,
  );
  expect(await screen.findByText('com_ui_rc_selection_denied')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
});
