import axios from 'axios';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import type {
  WhatsAppAccount,
  WhatsAppCompanyAccount,
  WhatsAppConnectionState,
  WhatsAppPersonalAccount,
  TUser,
} from 'librechat-data-provider';
import type { ComponentProps, ReactNode } from 'react';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import ParticipationSettings from '~/components/Leaf/WhatsApp/Settings';
import translation from '~/locales/en/translation.json';
import { AuthContext } from '~/hooks/AuthContext';
import LeafAccessStatus from './LeafAccessStatus';
import Connections from './Connections';

jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('~/hooks/AuthContext', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const AuthContext = React.createContext(null);
  return {
    AuthContext,
    useAuthContext: () => React.useContext(AuthContext),
  };
});
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../../packages/client/src/components/Label'),
  ...jest.requireActual('../../../../../packages/client/src/components/Select'),
  ...jest.requireActual('../../../../../packages/client/src/components/Switch'),
}));
jest.mock('~/data-provider/Leaf', () => ({
  useLeafLifecycle: () => ({
    refresh: { error: undefined, isRefreshing: false, refresh: () => Promise.resolve() },
  }),
}));
jest.mock('~/data-provider/Leaf/composer-provider', () => ({
  LeafComposerStatus: () => null,
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const user: TUser = {
  id: 'connections-user-A',
  provider: 'leaf',
  username: 'synthetic',
  email: 'fixture@example.invalid',
  name: 'Fixture',
  avatar: '',
  role: 'USER',
  createdAt: '2026-10-06T01:00:00Z',
  updatedAt: '2026-10-06T01:00:00Z',
};
const auth: NonNullable<ComponentProps<typeof AuthContext.Provider>['value']> = {
  user,
  token: undefined,
  isAuthenticated: true,
  isAuthReady: true,
  isLoginPending: false,
  completeAuthentication: jest.fn(),
  recoveryFailed: false,
  retryRecovery: jest.fn(),
  roleLoadFailed: false,
  retryRoles: jest.fn(),
  error: undefined,
  login: jest.fn(),
  logout: jest.fn(),
  setError: jest.fn(),
};
const account: WhatsAppPersonalAccount = {
  id: 'personal',
  label: 'Configured personal account',
  kind: 'personal',
  revision: 7,
  settings: {
    mode: 'off',
    dailySummaryEnabled: false,
    voiceTranscriptionEnabled: false,
    summaryTime: '22:00',
    timeZone: 'Asia/Singapore',
  },
};
const second = { ...account, id: 'second', label: 'Second configured account', revision: 12 };
const companyAccount: WhatsAppCompanyAccount = {
  ...account,
  id: 'company-line',
  label: 'Taiwan office',
  kind: 'company',
  phoneNumber: '+886912345678',
  assignedToCurrentUser: true,
  revision: 0,
};
const capabilities = {
  autoReply: false,
  dailySummary: false,
  mediaRetrieval: false,
  manualSend: false,
};
const i18n = i18next.createInstance();

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
  for (const name of [
    'hasPointerCapture',
    'setPointerCapture',
    'releasePointerCapture',
    'scrollIntoView',
  ]) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: () => false });
  }
});
beforeEach(() => {
  jest.restoreAllMocks();
  auth.user = user;
  auth.isAuthenticated = true;
  beginLeafSession(user.id);
});
afterEach(() => {
  lockActiveLeafSession();
  jest.restoreAllMocks();
});

function mount(children: ReactNode = <Connections />) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
      </QueryClientProvider>
    </I18nextProvider>
  );
  return render(children, { wrapper });
}

async function selectAccount(label = account.label) {
  await userEvent.click(screen.getByRole('combobox', { name: 'Personal account' }));
  await userEvent.click(await screen.findByRole('option', { name: label }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function accountsGet() {
  const get = jest.fn<ReturnType<typeof axios.get>, Parameters<typeof axios.get>>();
  jest
    .spyOn(axios, 'get')
    .mockImplementation((url, config) =>
      url.endsWith('/features')
        ? Promise.resolve({ data: { connections: false, dailySummary: false, manualSend: false } })
        : get(url, config),
    );
  return get;
}

test('selects the only personal account and explains unverified phone and unavailable QR', async () => {
  accountsGet().mockResolvedValue({ data: { accounts: [account], capabilities } });
  const patch = jest.spyOn(axios, 'patch');
  const post = jest.spyOn(axios, 'post');
  const { container } = mount();
  const selector = await screen.findByRole('combobox', { name: 'Personal account' });
  expect(selector).toHaveTextContent(account.label);
  expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveTextContent('Off');
  expect(screen.getByText('QR pairing is not available yet.')).toBeInTheDocument();
  expect(
    screen.getByText(/Your company number comes from the administrator's assignment/),
  ).toBeInTheDocument();
  expect(screen.getByText('Phone connection has not been verified.')).toBeInTheDocument();
  expect(container.querySelector('img, canvas, iframe')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Pair|Connect|QR/i })).not.toBeInTheDocument();
  expect(screen.getByText(/Draft generation is not connected/)).toBeInTheDocument();
  expect(screen.queryByText(/summaries cannot be enabled here/)).not.toBeInTheDocument();
  expect(patch).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('selects the server-preferred personal account when several are configured', async () => {
  accountsGet().mockResolvedValue({
    data: { accounts: [account, second], preferredAccountId: second.id, capabilities },
  });
  mount();

  expect(await screen.findByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    second.label,
  );
  expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveTextContent('Off');
  expect(screen.getByText('Phone connection has not been verified.')).toBeInTheDocument();
});

test('uses the server-preferred account for connection status without starting it', async () => {
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/features'))
      return { data: { connections: true, dailySummary: false, manualSend: true } };
    if (url.endsWith('/accounts'))
      return {
        data: { accounts: [account, second], preferredAccountId: second.id, capabilities },
      };
    if (url.endsWith('/connection'))
      return {
        data: {
          connection: {
            accountId: second.id,
            phase: 'idle',
            desiredRunning: false,
            verifiedConnected: false,
          },
        },
      };
    throw new Error(`UNEXPECTED_GET:${url}`);
  });
  const post = jest.spyOn(axios, 'post');
  mount();

  expect(await screen.findByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    second.label,
  );
  await waitFor(() =>
    expect(get).toHaveBeenCalledWith(
      `/api/auth/leaf/whatsapp/accounts/${second.id}/connection`,
      expect.any(Object),
    ),
  );
  expect(screen.getByRole('button', { name: 'Start receiving' })).toBeEnabled();
  expect(post).not.toHaveBeenCalled();
});

test('does not guess between multiple personal accounts without a server preference', async () => {
  accountsGet().mockResolvedValue({ data: { accounts: [account, second], capabilities } });
  mount();

  expect(await screen.findByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    'Select a personal account',
  );
  expect(screen.queryByRole('combobox', { name: 'Mode' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Start receiving' })).not.toBeInTheDocument();
});

test('shows actual loading then unlinked state without creating or pairing an account', async () => {
  const response = deferred<{
    data: { accounts: WhatsAppAccount[]; capabilities: typeof capabilities };
  }>();
  const get = accountsGet().mockReturnValue(response.promise);
  const post = jest.spyOn(axios, 'post');
  mount();
  expect(
    screen.getAllByRole('status').some((element) => element.textContent?.includes('Loading')),
  ).toBe(true);
  await act(async () => response.resolve({ data: { accounts: [], capabilities } }));
  expect(
    await screen.findByText(
      'No company number is assigned to your user. Ask your administrator to assign one.',
    ),
  ).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledWith('/api/auth/leaf/whatsapp/accounts', expect.any(Object));
  expect(post).not.toHaveBeenCalled();
});

test('shows an administrator-assigned company number without exposing personal account creation', async () => {
  accountsGet().mockResolvedValue({ data: { accounts: [companyAccount], capabilities } });
  mount();

  expect(await screen.findByText(companyAccount.phoneNumber)).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Company WhatsApp number' })).toBeInTheDocument();
  expect(screen.getByText(/assigned to you by your administrator/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Create personal account' })).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Mode' })).not.toBeInTheDocument();
  expect(screen.queryByText('Personal WhatsApp archives')).not.toBeInTheDocument();
});

test('starts the assigned company line and displays its pairing QR in Connections settings', async () => {
  let connection: WhatsAppConnectionState = {
    accountId: companyAccount.id,
    phase: 'idle',
    desiredRunning: false,
    verifiedConnected: false,
  };
  const get = jest.spyOn(axios, 'get').mockImplementation((url) => {
    if (url.endsWith('/features'))
      return Promise.resolve({
        data: { connections: true, dailySummary: false, manualSend: true },
      });
    if (url.endsWith('/connection')) return Promise.resolve({ data: { connection } });
    return Promise.resolve({ data: { accounts: [companyAccount], capabilities } });
  });
  const pairing = {
    accountId: companyAccount.id,
    phase: 'pairing' as const,
    desiredRunning: true,
    verifiedConnected: false,
    qrCode: 'company-line-qr-fixture',
    qrExpiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
  };
  const post = jest.spyOn(axios, 'post').mockImplementation(async (url) => {
    expect(url).toBe(`/api/auth/leaf/whatsapp/accounts/${companyAccount.id}/connect`);
    connection = pairing;
    return { data: { connection: pairing } };
  });
  const { container } = mount();

  expect(await screen.findByText(companyAccount.phoneNumber)).toBeInTheDocument();
  expect(
    await screen.findByText(
      'First connection? Start receiving, then open WhatsApp on the assigned phone, go to Linked devices, choose Link a device, and scan the QR code shown here.',
    ),
  ).toBeInTheDocument();
  await userEvent.click(await screen.findByRole('button', { name: 'Start receiving' }));

  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  expect(await screen.findByText('Waiting for phone pairing…')).toBeInTheDocument();
  await waitFor(() =>
    expect(container.querySelector('svg title')?.textContent).toBe(
      'In WhatsApp, open Linked devices and scan this QR code.',
    ),
  );
  expect(get).toHaveBeenCalledWith(
    `/api/auth/leaf/whatsapp/accounts/${companyAccount.id}/connection`,
    expect.any(Object),
  );
});

test('shows source failure and retries, and invalid account responses never become unlinked success', async () => {
  const get = accountsGet().mockRejectedValueOnce(new Error('WHATSAPP_DATABASE_UNAVAILABLE'));
  mount();
  expect(await screen.findByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(screen.queryByText('WHATSAPP_DATABASE_UNAVAILABLE')).not.toBeInTheDocument();
  expect(screen.queryByText('No personal account is linked.')).not.toBeInTheDocument();
  get.mockResolvedValueOnce({
    data: { accounts: [account], capabilities: { ...capabilities, autoReply: true } },
  });
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(screen.queryByText('WHATSAPP_ACCOUNTS_INVALID')).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  get.mockResolvedValueOnce({ data: { accounts: [account], capabilities } });
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    account.label,
  );
  expect(get).toHaveBeenCalledTimes(3);
});

test('shows sign-in guidance without Retry when the WhatsApp account request rejects the session', async () => {
  const get = accountsGet().mockRejectedValue(
    Object.assign(new Error('PRIVATE_SESSION_DIAGNOSTIC'), {
      isAxiosError: true,
      response: { status: 401, data: { error_code: 'SESSION_INVALID' } },
    }),
  );
  mount();

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(translation.com_ui_whatsapp_session_required);
  expect(alert).not.toHaveTextContent('PRIVATE_SESSION_DIAGNOSTIC');
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledTimes(1);
});

test('saves Draft using real settings PATCH with the selected server revision and refreshes server state', async () => {
  let current = account;
  const get = accountsGet().mockImplementation(async () => ({
    data: { accounts: [current], capabilities },
  }));
  const patch = jest.spyOn(axios, 'patch').mockImplementation(async () => {
    current = { ...account, revision: 8, settings: { ...account.settings, mode: 'draft' } };
    return { data: current };
  });
  mount();
  await screen.findByRole('combobox', { name: 'Personal account' });
  await selectAccount();
  await userEvent.click(screen.getByRole('combobox', { name: 'Mode' }));
  expect(screen.getByRole('option', { name: 'Auto (unavailable)' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await userEvent.click(screen.getByRole('option', { name: 'Draft' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save preference' }));
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(patch).toHaveBeenCalledWith(
    '/api/auth/leaf/whatsapp/accounts/personal/settings',
    JSON.stringify({ settings: { ...account.settings, mode: 'draft' }, expectedRevision: 7 }),
    expect.any(Object),
  );
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveTextContent('Draft');
  expect(screen.getByRole('button', { name: 'Save preference' })).toBeDisabled();
});

test('revision errors stay visible and reload reads the corrected server revision', async () => {
  const get = accountsGet().mockResolvedValue({ data: { accounts: [account], capabilities } });
  const revisionConflict = Object.assign(new Error('Request failed'), {
    isAxiosError: true,
    response: { data: { error_code: 'WHATSAPP_REVISION_CONFLICT' } },
  });
  const patch = jest.spyOn(axios, 'patch').mockRejectedValue(revisionConflict);
  mount();
  await screen.findByRole('combobox', { name: 'Personal account' });
  await selectAccount();
  await userEvent.click(screen.getByRole('combobox', { name: 'Mode' }));
  await userEvent.click(screen.getByRole('option', { name: 'Draft' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save preference' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Reload server settings before saving again.',
  );
  expect(screen.queryByText('Preference saved.')).not.toBeInTheDocument();
  get.mockResolvedValueOnce({ data: { accounts: [{ ...account, revision: 9 }], capabilities } });
  await userEvent.click(screen.getByRole('button', { name: 'Reload server settings' }));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveTextContent('Off');
  await userEvent.click(screen.getByRole('combobox', { name: 'Mode' }));
  await userEvent.click(screen.getByRole('option', { name: 'Draft' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save preference' }));
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(2));
  expect(patch.mock.calls[1][1]).toBe(
    JSON.stringify({ settings: { ...account.settings, mode: 'draft' }, expectedRevision: 9 }),
  );
});

test('account switch drops unsaved mode and scopes save to the new account revision', async () => {
  accountsGet().mockResolvedValue({ data: { accounts: [account, second], capabilities } });
  const patch = jest
    .spyOn(axios, 'patch')
    .mockRejectedValue(new Error('SECOND_ACCOUNT_SAVE_FAILED'));
  mount();
  await screen.findByRole('combobox', { name: 'Personal account' });
  await selectAccount();
  await userEvent.click(screen.getByRole('combobox', { name: 'Mode' }));
  await userEvent.click(screen.getByRole('option', { name: 'Draft' }));
  await selectAccount(second.label);
  expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveTextContent('Off');
  expect(screen.getByRole('button', { name: 'Save preference' })).toBeDisabled();
  expect(patch).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('combobox', { name: 'Mode' }));
  await userEvent.click(screen.getByRole('option', { name: 'Draft' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save preference' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(screen.queryByText('SECOND_ACCOUNT_SAVE_FAILED')).not.toBeInTheDocument();
  expect(patch).toHaveBeenCalledWith(
    '/api/auth/leaf/whatsapp/accounts/second/settings',
    JSON.stringify({ settings: { ...second.settings, mode: 'draft' }, expectedRevision: 12 }),
    expect.any(Object),
  );
});

test('logout removes owner account and settings immediately and rejects a late PATCH response', async () => {
  accountsGet().mockResolvedValue({ data: { accounts: [account], capabilities } });
  const response = deferred<{ data: WhatsAppAccount }>();
  jest.spyOn(axios, 'patch').mockReturnValue(response.promise);
  mount();
  await screen.findByRole('combobox', { name: 'Personal account' });
  await selectAccount();
  await userEvent.click(screen.getByRole('combobox', { name: 'Mode' }));
  await userEvent.click(screen.getByRole('option', { name: 'Draft' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save preference' }));
  expect(await screen.findByRole('button', { name: 'Saving preference…' })).toBeDisabled();
  act(() => lockActiveLeafSession());
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(translation.com_ui_leaf_session_locked);
  await act(async () =>
    response.resolve({
      data: { ...account, revision: 8, settings: { ...account.settings, mode: 'draft' } },
    }),
  );
  expect(screen.queryByText('Preference saved.')).not.toBeInTheDocument();
  expect(screen.queryByText(account.label)).not.toBeInTheDocument();
});

test('owner change resets selection and does not reuse the previous owner account', async () => {
  const get = accountsGet().mockResolvedValueOnce({ data: { accounts: [account], capabilities } });
  const { rerender } = mount();
  await screen.findByRole('combobox', { name: 'Personal account' });
  await selectAccount();
  expect(screen.getByRole('combobox', { name: 'Mode' })).toBeInTheDocument();
  get.mockResolvedValue({ data: { accounts: [second], capabilities } });
  act(() => {
    auth.user = { ...user, id: 'connections-user-B' };
    beginLeafSession('connections-user-B');
  });
  rerender(<Connections />);
  expect(screen.queryByRole('combobox', { name: 'Mode' })).not.toBeInTheDocument();
  expect(screen.queryByText(account.label)).not.toBeInTheDocument();
  expect(await screen.findByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    second.label,
  );
  expect(screen.getByRole('combobox', { name: 'Mode' })).toBeInTheDocument();
});

test('non-Leaf or unauthenticated users cannot query owner accounts', () => {
  const get = jest.spyOn(axios, 'get');
  auth.user = { ...user, provider: 'local' };
  const { rerender } = mount();
  expect(screen.getByRole('alert')).toHaveTextContent(translation.com_ui_leaf_session_locked);
  auth.user = user;
  auth.isAuthenticated = false;
  rerender(<Connections />);
  expect(get).not.toHaveBeenCalled();
});

test('manual Leaf refresh tracks browser online and offline events', () => {
  const originalOnline = navigator.onLine;
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  try {
    const view = mount(<LeafAccessStatus />);
    const refresh = screen.getByRole('button', { name: translation.com_ui_leaf_refresh });
    expect(refresh).toBeDisabled();

    act(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
      window.dispatchEvent(new Event('online'));
    });
    expect(refresh).toBeEnabled();

    act(() => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
      window.dispatchEvent(new Event('offline'));
    });
    expect(refresh).toBeDisabled();
    view.unmount();
  } finally {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: originalOnline });
  }
});

test('settings instances have unique IDs and correctly associated mode, help and time zone fields', async () => {
  accountsGet().mockResolvedValue({ data: { accounts: [account], capabilities } });
  const { container } = mount(
    <>
      <Connections />
      <ParticipationSettings userId={user.id} account={second} reload={jest.fn()} />
    </>,
  );
  await screen.findByRole('combobox', { name: 'Personal account' });
  await selectAccount();
  const regions = screen.getAllByRole('region', { name: 'Participation settings' });
  expect(regions).toHaveLength(2);
  for (const region of regions) {
    const mode = within(region).getByRole('combobox', { name: 'Mode' });
    const helpId = mode.getAttribute('aria-describedby');
    expect(helpId).not.toBeNull();
    expect(document.getElementById(helpId!)).toHaveTextContent(
      translation.com_ui_whatsapp_mode_help,
    );
    expect(within(region).getByLabelText('Account time zone')).toHaveValue(
      account.settings.timeZone,
    );
  }
  const ids = Array.from(container.querySelectorAll('[id]')).map((element) => element.id);
  expect(new Set(ids).size).toBe(ids.length);
});
