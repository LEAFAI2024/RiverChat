import { requestRcAccount } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RcAutoSetup from './RcAutoSetup';

jest.mock(
  '@librechat/client',
  () => ({
    Button: ({
      children,
      ...props
    }: React.PropsWithChildren<React.ButtonHTMLAttributes<HTMLButtonElement>>) => (
      <button {...props}>{children}</button>
    ),
  }),
  { virtual: true },
);
jest.mock('librechat-data-provider', () => ({
  QueryKeys: { leafRcAuto: 'leafRcAuto', leafRcAccounts: 'leafRcAccounts' },
  getTokenHeader: () => 'secret-token',
  rcAutoEndpoint: () => '/api/auth/leaf/rc/accounts/auto',
  rcSelectionEndpoint: () => '/api/auth/leaf/rc/accounts/selection',
  requestRcAccount: jest.fn(),
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
let mockSessionCurrent = true;
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => mockSessionCurrent,
  subscribeLeafSession: () => () => {},
}));
const request = jest.mocked(requestRcAccount);
const oneSite = { type: 'single' as const, groupIds: ['site'], state: 'READY' };
const renderSetup = (
  room: { type: 'single' | 'all-group'; groupIds: string[]; state: string } | null,
  client = new QueryClient({ defaultOptions: { mutations: { retry: false } } }),
) =>
  render(
    <MemoryRouter initialEntries={['/assistant']}>
      <QueryClientProvider client={client}>
        <RcAutoSetup accountId="user" room={room} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
beforeEach(() => {
  request.mockReset();
  mockSessionCurrent = true;
});
it('automatically requests setup for one selected site', async () => {
  request
    .mockResolvedValueOnce({
      status: 200,
      body: { ok: true, value: { status: 'ready', projectId: 'site' } },
    })
    .mockResolvedValueOnce({
      status: 200,
      body: {
        ok: true,
        value: {
          state: 'auto',
          selection: { id: 'rc-site', projectId: 'site', version: 1 },
        },
      },
    });
  renderSetup(oneSite);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(request.mock.calls[0][0]).toBe('/api/auth/leaf/rc/accounts/auto');
  expect(request.mock.calls[0][4]).toBe('POST');
  expect(request.mock.calls[0][5]).toEqual({ projectId: 'site' });
  expect(request.mock.calls[1][0]).toBe('/api/auth/leaf/rc/accounts/selection');
  expect(request.mock.calls[1][4]).toBeUndefined();
  expect(screen.queryByRole('alert')).toBeNull();
});
it('does not accept a response for a different site', async () => {
  request.mockResolvedValueOnce({
    status: 200,
    body: { ok: true, value: { status: 'ready', projectId: 'other' } },
  });
  renderSetup(oneSite);
  expect(await screen.findByRole('alert')).toBeTruthy();
});
it('asks for site selection refresh on conflict without offering a blind retry', async () => {
  request.mockResolvedValueOnce({
    status: 409,
    body: { ok: false, error: 'RC_SELECTION_CHANGED' },
  });
  renderSetup(oneSite);
  expect((await screen.findByRole('alert')).textContent).toContain('com_ui_rc_auto_site_changed');
  expect(screen.queryByRole('button', { name: 'com_ui_leaf_retry' })).toBeNull();
});
it.each([
  [null, 'com_ui_rc_auto_select_site'],
  [
    { type: 'all-group' as const, groupIds: ['site', 'other'], state: 'READY' },
    'com_ui_rc_auto_select_site',
  ],
  [
    { type: 'single' as const, groupIds: ['site'], state: 'STALE' },
    'com_ui_rc_auto_site_unavailable',
  ],
])('does not request setup without one ready selected site: %j', (room, label) => {
  renderSetup(room);
  expect(request).not.toHaveBeenCalled();
  expect(screen.getByRole('status').textContent).toContain(label);
  if (!room) {
    expect(screen.getByRole('status').textContent).not.toContain(
      'com_ui_rc_auto_onboarding_services',
    );
  }
});
it('does not add the global setup notice above the dedicated setup wizard', () => {
  render(
    <MemoryRouter initialEntries={['/setup']}>
      <QueryClientProvider client={new QueryClient()}>
        <RcAutoSetup accountId="user" room={null} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  expect(screen.queryByRole('status')).toBeNull();
});
it('shows a retryable failure and retries without leaking a token into mutation variables', async () => {
  let resolve!: (value: { status: number; body: unknown }) => void;
  request
    .mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    )
    .mockResolvedValueOnce({
      status: 200,
      body: { ok: true, value: { status: 'ready', projectId: 'site' } },
    })
    .mockResolvedValueOnce({
      status: 200,
      body: {
        ok: true,
        value: {
          state: 'auto',
          selection: { id: 'rc-site', projectId: 'site', version: 1 },
        },
      },
    });
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  renderSetup(oneSite, client);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  expect(JSON.stringify(client.getMutationCache().getAll()[0].state.variables)).not.toContain(
    'secret-token',
  );
  await act(async () => {
    resolve({ status: 503, body: null });
  });
  expect(screen.getByRole('alert')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
  await waitFor(() =>
    expect(
      request.mock.calls.filter((call) => call[0] === '/api/auth/leaf/rc/accounts/auto'),
    ).toHaveLength(2),
  );
  await waitFor(() =>
    expect(
      request.mock.calls.filter((call) => call[0] === '/api/auth/leaf/rc/accounts/selection'),
    ).toHaveLength(1),
  );
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
});
it('does not show the previous account failure after its session expires', async () => {
  let resolve!: (value: { status: number; body: unknown }) => void;
  request.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  renderSetup(oneSite);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  mockSessionCurrent = false;
  await act(async () => {
    resolve({ status: 503, body: null });
  });
  expect(screen.queryByRole('alert')).toBeNull();
});
it('ignores a late failure after switching to another site', async () => {
  let finishOld!: (value: { status: number; body: unknown }) => void;
  request.mockReturnValueOnce(
    new Promise((resolve) => {
      finishOld = resolve;
    }),
  );
  request
    .mockResolvedValueOnce({
      status: 200,
      body: { ok: true, value: { status: 'ready', projectId: 'other' } },
    })
    .mockResolvedValueOnce({
      status: 200,
      body: {
        ok: true,
        value: {
          state: 'auto',
          selection: { id: 'rc-other', projectId: 'other', version: 1 },
        },
      },
    });
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const view = renderSetup(oneSite, client);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  const oldSignal = request.mock.calls[0][2];
  view.rerender(
    <MemoryRouter initialEntries={['/assistant']}>
      <QueryClientProvider client={client}>
        <RcAutoSetup accountId="user" room={{ ...oneSite, groupIds: ['other'] }} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
  expect(oldSignal.aborted).toBe(true);
  await act(async () => {
    finishOld({ status: 409, body: { ok: false, error: 'RC_SELECTION_CHANGED' } });
  });
  expect(screen.queryByRole('alert')).toBeNull();
});
