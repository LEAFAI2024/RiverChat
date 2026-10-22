import axios from 'axios';
import i18next from 'i18next';
import { RecoilRoot } from 'recoil';
import { webcrypto } from 'node:crypto';
import { MemoryRouter } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps, ReactNode } from 'react';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import { AuthContext } from '~/hooks/AuthContext';
import Connections from './Connections';
import SettingsDialog from './Dialog';

jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../../packages/client/src/components/Label'),
  ...jest.requireActual('../../../../../packages/client/src/components/Select'),
  ...jest.requireActual('../../../../../packages/client/src/components/Switch'),
  ...jest.requireActual('../../../../../packages/client/src/svgs'),
  DialogLayer: jest.requireActual('react').Fragment,
  DIALOG_SCRIM_CLASS: 'bg-scrim',
  useRemScale: () => 1,
  useMediaQuery: jest.requireActual('../../../../../packages/client/src/hooks/useMediaQuery')
    .default,
}));
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const accountId = '811f6b55-a90d-4f67-9896-735df46a5440';
const base = `/api/auth/leaf/whatsapp/accounts/${accountId}`;
const userId = 'synthetic-connections-live-owner';
const auth: NonNullable<ComponentProps<typeof AuthContext.Provider>['value']> = {
  user: {
    id: userId,
    provider: 'leaf',
    username: 'fixture',
    email: 'fixture@example.invalid',
    name: 'Fixture',
    avatar: '',
    role: 'USER',
    createdAt: '2026-10-06T01:00:00Z',
    updatedAt: '2026-10-06T01:00:00Z',
  },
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
const account = {
  id: accountId,
  label: 'Synthetic personal account',
  kind: 'personal' as const,
  revision: 1,
  settings: {
    mode: 'off',
    dailySummaryEnabled: false,
    voiceTranscriptionEnabled: false,
    summaryTime: '22:00',
    timeZone: 'Asia/Singapore',
  },
};
const features = { connections: true, dailySummary: true, manualSend: true };
const initialConnection = {
  accountId,
  phase: 'idle',
  desiredRunning: false,
  verifiedConnected: false,
};
const initialPreferences = {
  enabled: false,
  revision: 0,
  time: '22:00',
  timeZone: 'Asia/Singapore',
  enabledAt: null,
  nextDate: null,
  lastError: null,
};
const i18n = i18next.createInstance();
let connection: object;
let preferences: object;
let summaryItems: object[];
const clients: QueryClient[] = [];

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
  ])
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, value: () => false });
});
beforeEach(() => {
  jest.restoreAllMocks();
  beginLeafSession(userId);
  connection = initialConnection;
  preferences = initialPreferences;
  summaryItems = [];
  jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url.endsWith('/features')) return { data: features };
    if (url.endsWith('/accounts'))
      return {
        data: {
          accounts: [account],
          capabilities: {
            autoReply: false,
            mediaRetrieval: false,
            manualSend: true,
            dailySummary: true,
          },
        },
      };
    if (url.endsWith('/connection')) return { data: { connection } };
    if (url.endsWith('/summary-settings')) return { data: preferences };
    if (url.includes('/summaries')) return { data: { items: summaryItems, nextCursor: null } };
    throw new Error(`UNEXPECTED_GET:${url}`);
  });
});
afterEach(() => {
  act(() => lockActiveLeafSession());
  clients.forEach((client) => client.clear());
  clients.length = 0;
  jest.restoreAllMocks();
});
function mount(children: ReactNode = <Connections />) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.push(client);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <RecoilRoot>
          <MemoryRouter>
            <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
          </MemoryRouter>
        </RecoilRoot>
      </QueryClientProvider>
    </I18nextProvider>
  );
  return render(children, { wrapper });
}
async function selectAccount() {
  await userEvent.click(await screen.findByRole('combobox', { name: 'Personal account' }));
  await userEvent.click(await screen.findByRole('option', { name: account.label }));
}

test('Start explicitly consents, shows only real server QR, then Stop hides it without changing AI defaults', async () => {
  const post = jest.spyOn(axios, 'post').mockImplementation(async (url) => {
    connection = url.endsWith('/connect')
      ? {
          ...initialConnection,
          phase: 'pairing',
          desiredRunning: true,
          qrCode: 'synthetic-official-qr-payload',
          qrExpiresAt: new Date(Date.now() + 45000).toISOString(),
        }
      : { ...initialConnection, phase: 'stopped' };
    return { data: { connection } };
  });
  const { container } = mount();
  expect(container.querySelector('svg title')).not.toBeInTheDocument();
  expect(await screen.findByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    account.label,
  );
  expect(post).not.toHaveBeenCalled();
  expect(await screen.findByRole('button', { name: 'Start receiving' })).toBeEnabled();
  expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveTextContent('Off');
  await userEvent.click(screen.getByRole('button', { name: 'Start receiving' }));
  expect(
    await screen.findByText(translation.com_ui_whatsapp_scan_qr, { selector: 'p' }),
  ).toBeInTheDocument();
  expect(container.querySelector('svg title')).toHaveTextContent(
    translation.com_ui_whatsapp_scan_qr,
  );
  expect(post).toHaveBeenCalledWith(`${base}/connect`, '{"consent":true}', expect.any(Object));
  expect(
    screen.queryByText(translation.com_ui_whatsapp_connection_connected),
  ).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Stop receiving' }));
  expect(
    await screen.findByText(translation.com_ui_whatsapp_connection_stopped),
  ).toBeInTheDocument();
  expect(container.querySelector('svg title')).not.toBeInTheDocument();
  expect(post).toHaveBeenLastCalledWith(`${base}/disconnect`, '{}', expect.any(Object));
  expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveTextContent('Off');
});

test('persisted session failure shows sign-in guidance instead of a generic connection error', async () => {
  connection = {
    ...initialConnection,
    phase: 'failed',
    errorCode: 'SESSION_INVALID',
  };
  mount();
  await selectAccount();

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(translation.com_ui_whatsapp_session_required);
  expect(alert).not.toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(
    screen.queryByRole('button', { name: translation.com_ui_whatsapp_reload_connection }),
  ).not.toBeInTheDocument();
});

test('expired QR is never displayed, source retry does not start a connection', async () => {
  connection = {
    ...initialConnection,
    phase: 'pairing',
    desiredRunning: true,
    qrCode: 'expired-private-qr',
    qrExpiresAt: '2020-01-01T00:00:00Z',
  };
  const get = jest.spyOn(axios, 'get');
  const post = jest.spyOn(axios, 'post');
  const { container } = mount();
  await selectAccount();
  await screen.findByText(translation.com_ui_whatsapp_connection_pairing);
  expect(container.querySelector('svg title')).not.toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
  expect(get).toHaveBeenCalledWith(`${base}/connection`, expect.any(Object));
});

test('selects a single personal archive for pairing without creating it or starting automatically', async () => {
  const post = jest.spyOn(axios, 'post');
  mount();
  const accountSelect = await screen.findByRole('combobox', { name: 'Personal account' });
  expect(accountSelect).toHaveTextContent(account.label);
  expect(screen.getByText(translation.com_ui_whatsapp_personal_archive_help)).toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: translation.com_ui_whatsapp_create_account }),
  ).not.toBeInTheDocument();
  expect(await screen.findByRole('button', { name: 'Start receiving' })).toBeEnabled();
  expect(post).not.toHaveBeenCalled();
});

test('daily summary opt-in PATCH is separate, revision checked, and legacy unavailable explanation hidden', async () => {
  const patch = jest.spyOn(axios, 'patch').mockImplementation(async () => {
    preferences = {
      ...initialPreferences,
      enabled: true,
      revision: 1,
      enabledAt: '2026-10-06T01:00:00Z',
      nextDate: '2026-10-06',
    };
    return { data: preferences };
  });
  mount();
  await selectAccount();
  const toggle = await screen.findByRole('switch', {
    name: translation.com_ui_whatsapp_daily_summary_enable,
  });
  expect(toggle).not.toBeChecked();
  expect(screen.queryByText(/summaries cannot be enabled here/)).not.toBeInTheDocument();
  await userEvent.click(toggle);
  await waitFor(() => expect(toggle).toBeChecked());
  expect(patch).toHaveBeenCalledWith(
    `${base}/summary-settings`,
    '{"enabled":true,"expectedRevision":0}',
    expect.any(Object),
  );
  expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveTextContent('Off');
  expect(screen.getByText(/Draft generation is not connected/)).toBeInTheDocument();
});

test('generation requests explicit local date; empty source never invents summary text', async () => {
  const post = jest
    .spyOn(axios, 'post')
    .mockResolvedValue({ data: { outcome: 'empty', date: '2026-10-05', messageCount: 0 } });
  mount();
  await selectAccount();
  fireEvent.change(await screen.findByLabelText(translation.com_ui_whatsapp_summary_date), {
    target: { value: '2026-10-05' },
  });
  await userEvent.click(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_generate_summary }),
  );
  expect(await screen.findByText(translation.com_ui_whatsapp_summary_empty)).toBeInTheDocument();
  expect(post).toHaveBeenCalledWith(
    `${base}/summaries`,
    '{"date":"2026-10-05"}',
    expect.any(Object),
  );
  expect(screen.queryByRole('article')).not.toBeInTheDocument();
});

test('summary output is actual server text, paged by cursor and explicitly AI-generated', async () => {
  const item = {
    date: '2026-10-05',
    timeZone: 'Asia/Singapore',
    state: 'current',
    text: 'Synthetic returned summary <not HTML>',
    sourceHash: 'snapshot-hash',
    sourceRefs: [{ chatId: 'chat', messageId: 'message', hash: 'hash' }],
    citedRefs: [{ chatId: 'chat', messageId: 'message' }],
    generatedAt: '2026-10-06T01:00:00Z',
    provenance: {
      kind: 'ai_generated',
      verified: false,
      model: 'gpt-4o',
      promptVersion: 'whatsapp-day-v1',
      calls: 1,
      chunks: 1,
      messageCount: 1,
      coverage: 'all_captured_messages_for_local_day',
      mediaUnderstanding: false,
    },
  };
  const original = jest.mocked(axios.get).getMockImplementation();
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    if (url.includes('/summaries'))
      return {
        data: url.includes('?cursor=')
          ? {
              items: [{ ...item, date: '2026-10-04', state: 'stale', text: null }],
              nextCursor: null,
            }
          : { items: summaryItems, nextCursor: summaryItems.length ? 'cursor/+1' : null },
      };
    if (!original) throw new Error('HTTP_FIXTURE_MISSING');
    return original(url, config);
  });
  const post = jest.spyOn(axios, 'post').mockImplementation(async () => {
    summaryItems = [item];
    return { data: { outcome: 'generated', summary: item } };
  });
  mount();
  await selectAccount();
  fireEvent.change(await screen.findByLabelText(translation.com_ui_whatsapp_summary_date), {
    target: { value: item.date },
  });
  await userEvent.click(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_generate_summary }),
  );
  expect(await screen.findByText(item.text)).toBeInTheDocument();
  expect(screen.getByText(translation.com_ui_whatsapp_summary_scope)).toBeInTheDocument();
  await userEvent.click(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_summary_more }),
  );
  expect(await screen.findByText(translation.com_ui_whatsapp_summary_stale)).toBeInTheDocument();
  expect(get).toHaveBeenCalledWith(`${base}/summaries?cursor=cursor%2F%2B1`, expect.any(Object));
  expect(post).toHaveBeenCalledTimes(1);
});

test('Summary revision conflict remains visible and never claims preference saved', async () => {
  const revisionConflict = Object.assign(new Error('Request failed with status code 409'), {
    isAxiosError: true,
    response: { data: { error_code: 'WHATSAPP_REVISION_CONFLICT' } },
  });
  const patch = jest.spyOn(axios, 'patch').mockRejectedValue(revisionConflict);
  mount();
  await selectAccount();
  await userEvent.click(
    await screen.findByRole('switch', { name: translation.com_ui_whatsapp_daily_summary_enable }),
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    translation.com_ui_whatsapp_revision_error,
  );
  expect(
    screen.getByRole('switch', { name: translation.com_ui_whatsapp_daily_summary_enable }),
  ).not.toBeChecked();
  expect(patch).toHaveBeenCalledTimes(1);
});

test('summary preference session failure shows sign-in guidance without provider details', async () => {
  const sessionError = Object.assign(new Error('PRIVATE_SESSION_DIAGNOSTIC'), {
    isAxiosError: true,
    response: { status: 401, data: { error_code: 'SESSION_INVALID' } },
  });
  const patch = jest.spyOn(axios, 'patch').mockRejectedValue(sessionError);
  mount();
  await selectAccount();
  await userEvent.click(
    await screen.findByRole('switch', { name: translation.com_ui_whatsapp_daily_summary_enable }),
  );

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(translation.com_ui_whatsapp_session_required);
  expect(alert).not.toHaveTextContent('PRIVATE_SESSION_DIAGNOSTIC');
  expect(alert).not.toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(patch).toHaveBeenCalledTimes(1);
});

test('summary generation session failure shows sign-in guidance without provider details', async () => {
  const sessionError = Object.assign(new Error('PRIVATE_SESSION_DIAGNOSTIC'), {
    isAxiosError: true,
    response: { status: 401, data: { error_code: 'SESSION_INVALID' } },
  });
  const post = jest.spyOn(axios, 'post').mockRejectedValue(sessionError);
  mount();
  await selectAccount();
  fireEvent.change(await screen.findByLabelText(translation.com_ui_whatsapp_summary_date), {
    target: { value: '2026-10-05' },
  });
  await userEvent.click(
    screen.getByRole('button', { name: translation.com_ui_whatsapp_generate_summary }),
  );

  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(translation.com_ui_whatsapp_session_required);
  expect(alert).not.toHaveTextContent('PRIVATE_SESSION_DIAGNOSTIC');
  expect(alert).not.toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(post).toHaveBeenCalledWith(
    `${base}/summaries`,
    '{"date":"2026-10-05"}',
    expect.any(Object),
  );
});

test('logout immediately removes live QR and configured account data', async () => {
  connection = {
    ...initialConnection,
    phase: 'pairing',
    desiredRunning: true,
    qrCode: 'synthetic-qr',
    qrExpiresAt: new Date(Date.now() + 45000).toISOString(),
  };
  const { container } = mount();
  await selectAccount();
  await screen.findByText(translation.com_ui_whatsapp_scan_qr, { selector: 'p' });
  act(() => lockActiveLeafSession());
  expect(container.querySelector('svg title')).not.toBeInTheDocument();
  expect(screen.queryByText(account.label)).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(translation.com_ui_leaf_session_locked);
});

test('real Settings Dialog opens Connections directly for Leaf without mocking its export or context', async () => {
  const original = jest.mocked(axios.get).getMockImplementation();
  jest.spyOn(axios, 'get').mockImplementation(async (url, config) => {
    if (url.includes('/api/auth/leaf/whatsapp/')) {
      if (!original) throw new Error('HTTP_FIXTURE_MISSING');
      return original(url, config);
    }
    return { data: {} };
  });
  mount(<SettingsDialog open onOpenChange={jest.fn()} initialTab="connections" />);
  expect(await screen.findByRole('tab', { name: 'Connections' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(await screen.findByRole('combobox', { name: 'Personal account' })).toBeInTheDocument();
});
