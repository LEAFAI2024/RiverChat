import { Profiler, StrictMode } from 'react';
import axios from 'axios';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  WhatsAppAccountsResponse,
  WhatsAppAccount,
  WhatsAppMessage,
  WhatsAppPage,
} from '../../../../../packages/data-provider/src/whatsapp';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import Workspace from './Workspace';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const mockAuth = { isAuthenticated: true, user: { id: 'user-A', provider: 'leaf' } };
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => mockAuth }));
jest.mock('~/hooks/Nav/useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: jest.fn() }),
}));
jest.mock('~/components/Chat/Selection/ApprovalHistory', () => () => null);
jest.mock('../../Nav/Settings/index', () => ({ SettingsDialog: () => null }), {
  virtual: true,
});
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('../../../../../packages/client/src/components/Tooltip.css', () => ({}));
jest.mock('librechat-data-provider/react-query', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Alert'),
  ...(() => {
    const React = jest.requireActual('react');
    return {
      Button: React.forwardRef(({ variant: _variant, size: _size, className, ...props }, ref) => (
        <button ref={ref} className={className} {...props} />
      )),
      Input: React.forwardRef(
        ({ variant: _variant, colorTransition: _colorTransition, className, ...props }, ref) => (
          <input ref={ref} className={className} {...props} />
        ),
      ),
      Textarea: React.forwardRef(({ variant: _variant, className, ...props }, ref) => (
        <textarea ref={ref} className={className} {...props} />
      )),
    };
  })(),
  ...jest.requireActual('../../../../../packages/client/src/components/Label'),
  ...jest.requireActual('../../../../../packages/client/src/components/Select'),
  ...jest.requireActual('../../../../../packages/client/src/components/Tooltip'),
  Dialog: ({ open, defaultOpen, children, ...props }) => {
    const isOpen = open ?? defaultOpen ?? false;
    return isOpen ? (
      <div role="dialog" {...props}>
        {children}
      </div>
    ) : null;
  },
  DialogTrigger: ({ children, ...props }) => <button {...props}>{children}</button>,
  DialogContent: ({ children, ...props }) => <div {...props}>{children}</div>,
  DialogHeader: ({ children, ...props }) => <div {...props}>{children}</div>,
  DialogFooter: ({ children, ...props }) => <div {...props}>{children}</div>,
  DialogTitle: ({ children, ...props }) => <h2 {...props}>{children}</h2>,
  DialogDescription: ({ children, ...props }) => <p {...props}>{children}</p>,
  DialogClose: ({ children, ...props }) => <button {...props}>{children}</button>,
  DialogButton: ({ children, ...props }) => <button {...props}>{children}</button>,
  ...jest.requireActual('../../../../../packages/client/src/svgs'),
}));

const personal: WhatsAppAccount = {
  id: 'personal/a',
  label: 'Preferred personal account',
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
const second: WhatsAppAccount = { ...personal, id: 'second/b', label: 'Second personal account' };
const assignedCompany: WhatsAppAccount = {
  id: 'company/assigned',
  label: 'Taiwan office',
  kind: 'company',
  phoneNumber: '+886912345678',
  assignedToCurrentUser: true,
  revision: 0,
  settings: {
    mode: 'off',
    dailySummaryEnabled: false,
    voiceTranscriptionEnabled: false,
    summaryTime: '22:00',
    timeZone: 'UTC',
  },
};
const accounts: WhatsAppAccountsResponse = {
  accounts: [personal, second],
  preferredAccountId: personal.id,
  capabilities: {
    autoReply: false,
    dailySummary: false,
    mediaRetrieval: false,
    manualSend: false,
  },
};
const base = '/api/auth/leaf/whatsapp';
const accountUrl = (id: string) => `${base}/accounts/${encodeURIComponent(id)}`;
type TestConnectionState = {
  accountId: string;
  phase: string;
  desiredRunning: boolean;
  verifiedConnected: boolean;
  qrCode?: string;
  qrExpiresAt?: string;
};
const chatId = '6011@s.whatsapp.net';
const messageUrl = (id: string) => `${accountUrl(id)}/chats/${encodeURIComponent(chatId)}/messages`;
const timestamp = '2026-10-07T01:00:00Z';
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
  Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', {
    configurable: true,
    value: () => false,
  });
  Object.defineProperty(HTMLElement.prototype, 'setPointerCapture', {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, 'releasePointerCapture', {
    configurable: true,
    value: () => undefined,
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: () => undefined,
  });
});
beforeEach(() => {
  sessionStorage.clear();
  localStorage.removeItem('leaf-whatsapp-list-width:user-A');
  beginLeafSession('user-A');
  jest.spyOn(axios, 'post').mockImplementation(async (url) => {
    if ([personal, second].some((account) => url === `${accountUrl(account.id)}/sync`))
      return {
        data: { captured: 0, reconciled: 0, sourceCursor: 1, source: 'local_wacli_store' },
      };
    throw new Error(`UNEXPECTED_DEFAULT_POST:${url}`);
  });
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function ContactNavigationProbe({ target }: { target: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <span data-testid="contact-link-location">{location.pathname + location.search}</span>
      {/* Test-only navigation control, not a product label. */}
      {/* eslint-disable-next-line i18next/no-literal-string */}
      <button onClick={() => navigate(target)}>Open other account contact</button>
    </>
  );
}

function mount(
  initialEntry = '/whatsapp',
  navigationProbe?: { target: string; onCommit: () => void },
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const view = render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <StrictMode>
          <MemoryRouter initialEntries={[initialEntry]}>
            {navigationProbe ? (
              <Profiler id="contact-transition" onRender={navigationProbe.onCommit}>
                <Workspace />
                <ContactNavigationProbe target={navigationProbe.target} />
              </Profiler>
            ) : (
              <Workspace />
            )}
          </MemoryRouter>
        </StrictMode>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return { ...view, client };
}

function serveAccounts(
  data = accounts,
  live = false,
  readMessage?: (id: string) => Promise<{ data: WhatsAppPage<WhatsAppMessage> }>,
) {
  return jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url === `${base}/accounts`) return { data };
    if (url === `${base}/features`)
      return { data: { connections: false, dailySummary: false, manualSend: false } };
    const selected = data.accounts.find((account) => url.startsWith(`${accountUrl(account.id)}/`));
    if (selected && url === `${accountUrl(selected.id)}/connection`)
      return {
        data: {
          connection: {
            accountId: selected.id,
            phase: live ? 'connected' : 'stopped',
            desiredRunning: live,
            verifiedConnected: live,
          },
        },
      };
    if (selected && url === `${accountUrl(selected.id)}/chats/preferred`)
      return {
        data: {
          items: [
            {
              id: chatId,
              title: `${selected.label} chat`,
              lastMessageAt: timestamp,
              mode: null,
              preferences: {
                chatId,
                pinned: false,
                dailySummaryEnabled: false,
                readPosition: null,
                unreadCount: null,
                unreadScope: 'captured_history',
              },
            },
          ],
          nextCursor: 'older-chats/+1',
        },
      };
    if (selected && url === messageUrl(selected.id)) {
      if (readMessage) return readMessage(selected.id);
      return {
        data: {
          items: [
            {
              id: 'latest',
              chatId,
              timestamp,
              fromMe: false,
              text: `${selected.label} latest source message`,
            },
          ],
          nextCursor: 'older-messages/+1',
        },
      };
    }
    throw new Error(`UNEXPECTED_DEFAULT_GET:${url}`);
  });
}

async function selectAccount(label: string) {
  await userEvent.click(await screen.findByRole('combobox', { name: 'Personal account' }));
  await userEvent.click(await screen.findByRole('option', { name: `Personal archive · ${label}` }));
}

test('Contacts deep link opens the exact owned account instead of the preferred account', async () => {
  const get = serveAccounts();
  const serve = get.getMockImplementation()!;
  get.mockImplementation(async (url, config) => {
    if (url === `${accountUrl(second.id)}/contacts/${encodeURIComponent(chatId)}/chat`)
      return {
        data: {
          id: chatId,
          title: 'Exact contact conversation',
          lastMessageAt: timestamp,
          mode: null,
        },
      };
    return serve(url, config);
  });
  mount(
    `/whatsapp?accountId=${encodeURIComponent(second.id)}&chatId=${encodeURIComponent(chatId)}`,
  );
  await screen.findByText(`${second.label} latest source message`);
  expect(get.mock.calls.some(([url]) => url === messageUrl(personal.id))).toBe(false);
});

test('URL contact account switch never commits the previous account conversation', async () => {
  const target = `/whatsapp?accountId=${encodeURIComponent(second.id)}&chatId=${encodeURIComponent(chatId)}`;
  const get = serveAccounts(accounts);
  const originalGet = get.getMockImplementation()!;
  get.mockImplementation(async (url, options) => {
    if (url === `${accountUrl(second.id)}/contacts/${encodeURIComponent(chatId)}/chat`)
      return {
        data: { id: chatId, title: 'Second contact', lastMessageAt: timestamp, mode: null },
      };
    return originalGet(url, options);
  });
  const staleCommits: boolean[] = [];
  mount('/whatsapp', {
    target,
    onCommit: () => {
      if (screen.queryByTestId('contact-link-location')?.textContent === target)
        staleCommits.push(!!screen.queryByText(`${personal.label} latest source message`));
    },
  });
  await userEvent.click(
    await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) }),
  );
  await screen.findByText(`${personal.label} latest source message`);
  await userEvent.click(screen.getByRole('button', { name: 'Open other account contact' }));
  await screen.findByText(`${second.label} latest source message`);
  expect(staleCommits.length).toBeGreaterThan(0);
  expect(staleCommits).not.toContain(true);
});

test('foreign Contacts account never falls back to syncing the preferred account', async () => {
  const get = serveAccounts();
  const post = jest.spyOn(axios, 'post');
  mount(`/whatsapp?accountId=foreign-account&chatId=${encodeURIComponent(chatId)}`);
  await screen.findByText(translation.com_ui_whatsapp_select_account);
  await act(async () => {
    await Promise.resolve();
  });
  expect(post).not.toHaveBeenCalled();
  expect(get.mock.calls.every(([url]) => url === `${base}/accounts`)).toBe(true);
});

test('Contacts without captured history show an actionable message without sending', async () => {
  const get = serveAccounts();
  const serve = get.getMockImplementation()!;
  get.mockImplementation(async (url, config) => {
    if (url === `${accountUrl(second.id)}/contacts/${encodeURIComponent(chatId)}/chat`)
      throw Object.assign(new Error('Missing local conversation'), {
        isAxiosError: true,
        response: { status: 404, data: { error_code: 'WHATSAPP_CHAT_NOT_FOUND' } },
      });
    return serve(url, config);
  });
  const post = jest.spyOn(axios, 'post');
  mount(
    `/whatsapp?accountId=${encodeURIComponent(second.id)}&chatId=${encodeURIComponent(chatId)}`,
  );
  await screen.findByText(translation.com_ui_contacts_no_conversation);
  expect(screen.getByRole('button', { name: translation.com_ui_contacts_return })).toBeEnabled();
  expect(get.mock.calls.some(([url]) => url === messageUrl(second.id))).toBe(false);
  expect(post.mock.calls.every(([url]) => url === `${accountUrl(second.id)}/sync`)).toBe(true);
});

test.each([true, false])(
  'connection read failure (initial: %s) preserves captured content without exposing diagnostics or Retry',
  async (initial) => {
    const get = serveAccounts(accounts, true);
    const serve = get.getMockImplementation()!;
    let failed = initial;
    get.mockImplementation(async (url, config) => {
      if (url === `${base}/features`)
        return { data: { connections: true, dailySummary: false, manualSend: false } };
      if (url === `${accountUrl(personal.id)}/connection` && failed)
        throw new Error('PRIVATE_CONNECTION_TRANSPORT_DETAIL');
      return serve(url, config);
    });
    const { client } = mount();
    const chat = await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) });
    if (initial)
      expect(
        await screen.findByText(translation.com_ui_whatsapp_connection_status_unavailable),
      ).toBeInTheDocument();
    await userEvent.click(chat);
    await screen.findByText(`${personal.label} latest source message`);
    if (!initial) {
      failed = true;
      const connectionQuery = client.getQueryCache().find({
        predicate: (query) => query.queryKey.includes('connection'),
      });
      expect(connectionQuery).toBeDefined();
      await act(async () => {
        await client.refetchQueries({
          queryKey: connectionQuery!.queryKey,
          exact: true,
        });
      });
      expect(client.getQueryState(connectionQuery!.queryKey)?.status).toBe('error');
    }
    expect(
      await screen.findByText(translation.com_ui_whatsapp_connection_status_unavailable),
    ).toBeInTheDocument();
    expect(screen.queryByText(/PRIVATE_CONNECTION_TRANSPORT_DETAIL/)).not.toBeInTheDocument();
    expect(screen.getByText(`${personal.label} latest source message`)).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: new RegExp(`${personal.label} chat`) }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    failed = false;
    expect(jest.mocked(axios.post).mock.calls.map(([url]) => url)).toEqual([
      `${accountUrl(personal.id)}/sync`,
    ]);
  },
);

test('a permanent feature-status failure shows one short connection status on entry', async () => {
  const get = serveAccounts();
  const serve = get.getMockImplementation()!;
  get.mockImplementation(async (url, config) => {
    if (url === `${base}/features`) throw new Error('PRIVATE_FEATURE_DIAGNOSTIC');
    return serve(url, config);
  });
  const post = jest.mocked(axios.post);
  mount();

  expect(
    await screen.findByText(translation.com_ui_whatsapp_connection_status_unavailable),
  ).toBeInTheDocument();
  expect(screen.queryByText('PRIVATE_FEATURE_DIAGNOSTIC')).not.toBeInTheDocument();
  expect(post.mock.calls.some(([url]) => url.endsWith('/connect'))).toBe(false);
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
});

test('an invalid feature session shows concise sign-in guidance', async () => {
  const get = serveAccounts();
  const serve = get.getMockImplementation()!;
  get.mockImplementation(async (url, config) => {
    if (url === `${base}/features`)
      throw Object.assign(new Error('PRIVATE_FEATURE_SESSION_DETAIL'), {
        isAxiosError: true,
        response: { status: 401, data: { error_code: 'SESSION_INVALID' } },
      });
    return serve(url, config);
  });
  mount();

  const status = await screen.findByText(translation.com_ui_whatsapp_session_required);
  expect(status).not.toHaveTextContent('PRIVATE_FEATURE_SESSION_DETAIL');
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
});

test('invalid WhatsApp session gives concise sign-in guidance without a connection Retry', async () => {
  const get = serveAccounts(accounts, true);
  const serve = get.getMockImplementation()!;
  get.mockImplementation(async (url, config) => {
    if (url === `${base}/features`)
      return { data: { connections: true, dailySummary: false, manualSend: false } };
    if (url === `${accountUrl(personal.id)}/connection`)
      throw Object.assign(new Error('PRIVATE_SESSION_DIAGNOSTIC'), {
        isAxiosError: true,
        response: { status: 401, data: { error_code: 'SESSION_INVALID' } },
      });
    return serve(url, config);
  });
  const post = jest.spyOn(axios, 'post');
  mount('/whatsapp');

  const status = await screen.findByText(translation.com_ui_whatsapp_session_required);
  expect(status).toHaveTextContent(translation.com_ui_whatsapp_session_required);
  expect(status).not.toHaveTextContent('PRIVATE_SESSION_DIAGNOSTIC');
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  expect(
    await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) }),
  ).toBeInTheDocument();
  expect(post.mock.calls.some(([url]) => url.endsWith('/send'))).toBe(false);
});

test('an account refresh failure hides stale account choices until retry succeeds', async () => {
  const get = serveAccounts();
  const serve = get.getMockImplementation()!;
  let failed = false;
  get.mockImplementation(async (url, config) => {
    if (url === `${base}/accounts` && failed) throw new Error('ACCOUNTS_TEMPORARILY_UNAVAILABLE');
    return serve(url, config);
  });
  const { client } = mount();
  await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) });
  expect(screen.queryByRole('combobox', { name: 'Personal account' })).not.toBeInTheDocument();

  failed = true;
  await act(async () => {
    await client.refetchQueries({ predicate: (query) => query.queryKey.includes('accounts') });
  });
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(screen.queryByRole('combobox', { name: 'Personal account' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Participation settings' })).not.toBeInTheDocument();
  expect(screen.queryByText(translation.com_ui_whatsapp_select_account)).not.toBeInTheDocument();

  failed = false;
  await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
  await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) });
  expect(screen.queryByRole('combobox', { name: 'Personal account' })).not.toBeInTheDocument();
});

test('the assigned company number takes priority over a remembered personal archive', async () => {
  sessionStorage.setItem('leaf-whatsapp-account:user-A', personal.id);
  serveAccounts({
    accounts: [personal, assignedCompany],
    capabilities: accounts.capabilities,
  });
  mount();

  await userEvent.click(
    await screen.findByRole('button', { name: new RegExp(`${assignedCompany.label} chat`) }),
  );
  expect(
    await screen.findByText(`${assignedCompany.label} latest source message`),
  ).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'WhatsApp account' })).not.toBeInTheDocument();
  expect(screen.getByText(assignedCompany.phoneNumber)).toBeInTheDocument();
  expect(screen.queryByText(`Personal archive · ${personal.label}`)).not.toBeInTheDocument();
  expect(axios.post).not.toHaveBeenCalled();
});

test('a single assigned company number opens automatically without an account picker', async () => {
  serveAccounts({
    accounts: [assignedCompany],
    preferredAccountId: assignedCompany.id,
    capabilities: accounts.capabilities,
  });
  mount();

  expect(
    await screen.findByRole('button', { name: new RegExp(`${assignedCompany.label} chat`) }),
  ).toBeEnabled();
  expect(screen.getByText(assignedCompany.phoneNumber)).toBeInTheDocument();
  expect(
    screen.queryByRole('combobox', { name: 'Company number assigned to you' }),
  ).not.toBeInTheDocument();
  expect(axios.post).not.toHaveBeenCalled();
});

test('disabled connection feature does not read status or start a WhatsApp connection', async () => {
  const get = serveAccounts();
  mount();

  expect(
    await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) }),
  ).toBeEnabled();
  expect(get.mock.calls.some(([url]) => url.endsWith('/connection'))).toBe(false);
  expect(jest.mocked(axios.post).mock.calls.some(([url]) => url.endsWith('/connect'))).toBe(false);
});

test('an assigned company number connects automatically when WhatsApp opens', async () => {
  const companyAccounts = {
    accounts: [assignedCompany],
    preferredAccountId: assignedCompany.id,
    capabilities: accounts.capabilities,
  };
  let connection: TestConnectionState = {
    accountId: assignedCompany.id,
    phase: 'idle' as const,
    desiredRunning: false,
    verifiedConnected: false,
  };
  const get = serveAccounts(companyAccounts);
  const serve = get.getMockImplementation()!;
  const post = jest.mocked(axios.post);
  post.mockImplementation(async (url) => {
    if (url === `${accountUrl(assignedCompany.id)}/connect`) {
      connection = {
        accountId: assignedCompany.id,
        phase: 'pairing',
        desiredRunning: true,
        verifiedConnected: false,
        qrCode: 'company-pairing-qr',
        qrExpiresAt: '2099-01-01T00:00:00.000Z',
      };
      return { data: { connection } };
    }
    throw new Error(`UNEXPECTED_COMPANY_POST:${url}`);
  });
  get.mockImplementation(async (url, config) => {
    if (url === `${base}/features`)
      return { data: { connections: true, dailySummary: false, manualSend: false } };
    if (url === `${accountUrl(assignedCompany.id)}/connection`)
      return { data: { connection } };
    return serve(url, config);
  });

  mount();

  expect(await screen.findByTitle(translation.com_ui_whatsapp_scan_qr)).toBeInTheDocument();
  expect(post.mock.calls.filter(([url]) => url === `${accountUrl(assignedCompany.id)}/connect`))
    .toHaveLength(1);
  expect(post.mock.calls.some(([url]) => url.includes(personal.id))).toBe(false);
  expect(screen.getByText(assignedCompany.phoneNumber)).toBeInTheDocument();
});

test('an accepted connection waits for its QR without starting a duplicate connect', async () => {
  const companyAccounts = {
    accounts: [assignedCompany],
    preferredAccountId: assignedCompany.id,
    capabilities: accounts.capabilities,
  };
  let connection: TestConnectionState = {
    accountId: assignedCompany.id,
    phase: 'idle',
    desiredRunning: false,
    verifiedConnected: false,
  };
  const get = serveAccounts(companyAccounts);
  const serve = get.getMockImplementation()!;
  let statusReads = 0;
  get.mockImplementation(async (url, config) => {
    if (url === `${base}/features`)
      return { data: { connections: true, dailySummary: false, manualSend: false } };
    if (url === `${accountUrl(assignedCompany.id)}/connection`) {
      statusReads += 1;
      if (connection.desiredRunning && statusReads > 1) {
        connection = {
          ...connection,
          phase: 'pairing',
          qrCode: 'delayed-company-qr',
          qrExpiresAt: '2099-01-01T00:00:00.000Z',
        };
      }
      return { data: { connection } };
    }
    return serve(url, config);
  });
  const post = jest.mocked(axios.post);
  let connectAttempts = 0;
  post.mockImplementation(async (url) => {
    if (url === `${accountUrl(assignedCompany.id)}/connect`) {
      connectAttempts += 1;
      connection = { ...connection, desiredRunning: true };
      return { data: { connection } };
    }
    throw new Error(`UNEXPECTED_COMPANY_POST:${url}`);
  });
  mount();

  expect(
    await screen.findByTitle(translation.com_ui_whatsapp_scan_qr, {}, { timeout: 4000 }),
  ).toBeInTheDocument();
  expect(connectAttempts).toBe(1);
  expect(screen.queryByText(translation.com_ui_whatsapp_connect_failed)).not.toBeInTheDocument();
});

test('an invalid WhatsApp session during history sync shows sign-in guidance', async () => {
  const get = serveAccounts();
  const serve = get.getMockImplementation()!;
  get.mockImplementation(async (url, config) => {
    if (url === `${base}/features`)
      return { data: { connections: false, dailySummary: false, manualSend: false } };
    return serve(url, config);
  });
  jest.mocked(axios.post).mockImplementation(async (url) => {
    if (url === `${accountUrl(personal.id)}/sync`)
      throw Object.assign(new Error('PRIVATE_SYNC_SESSION_DETAIL'), {
        isAxiosError: true,
        response: { status: 401, data: { error_code: 'SESSION_INVALID' } },
      });
    throw new Error(`UNEXPECTED_POST:${url}`);
  });
  mount();

  const status = await screen.findByText(translation.com_ui_whatsapp_session_required);
  expect(status).not.toHaveTextContent('PRIVATE_SYNC_SESSION_DETAIL');
});

test('an explicitly stopped WhatsApp connection stays stopped when the page opens', async () => {
  const get = serveAccounts({
    accounts: [assignedCompany],
    preferredAccountId: assignedCompany.id,
    capabilities: accounts.capabilities,
  });
  const serve = get.getMockImplementation()!;
  get.mockImplementation(async (url, config) => {
    if (url === `${base}/features`)
      return { data: { connections: true, dailySummary: false, manualSend: false } };
    if (url === `${accountUrl(assignedCompany.id)}/connection`)
      return {
        data: {
          connection: {
            accountId: assignedCompany.id,
            phase: 'stopped',
            desiredRunning: false,
            verifiedConnected: false,
          },
        },
      };
    return serve(url, config);
  });
  mount();

  expect(
    await screen.findByRole('button', { name: new RegExp(`${assignedCompany.label} chat`) }),
  ).toBeEnabled();
  expect(jest.mocked(axios.post).mock.calls.some(([url]) => url.endsWith('/connect'))).toBe(false);
});

test('a later successful status read restarts auto-connect after transient connect and status failures', async () => {
  jest.useFakeTimers();
  const companyAccounts = {
    accounts: [assignedCompany],
    preferredAccountId: assignedCompany.id,
    capabilities: accounts.capabilities,
  };
  let connection: TestConnectionState = {
    accountId: assignedCompany.id,
    phase: 'idle',
    desiredRunning: false,
    verifiedConnected: false,
  };
  const get = serveAccounts(companyAccounts);
  const serve = get.getMockImplementation()!;
  let statusReads = 0;
  get.mockImplementation(async (url, config) => {
    if (url === `${base}/features`)
      return { data: { connections: true, dailySummary: false, manualSend: false } };
    if (url === `${accountUrl(assignedCompany.id)}/connection`) {
      statusReads += 1;
      if (statusReads === 2 || statusReads === 3) {
        const error = Object.assign(new Error('STATUS_TEMPORARILY_UNAVAILABLE'), {
          isAxiosError: true,
        });
        throw error;
      }
      return { data: { connection } };
    }
    return serve(url, config);
  });
  const post = jest.mocked(axios.post);
  let connectAttempts = 0;
  post.mockImplementation(async (url) => {
    if (url === `${accountUrl(assignedCompany.id)}/connect`) {
      connectAttempts += 1;
      if (connectAttempts === 1) {
        const error = Object.assign(new Error('CONNECT_TEMPORARILY_UNAVAILABLE'), {
          isAxiosError: true,
        });
        throw error;
      }
      connection = {
        ...connection,
        phase: 'pairing',
        desiredRunning: true,
        qrCode: 'recovered-pairing-qr',
        qrExpiresAt: '2099-01-01T00:00:00.000Z',
      };
      return { data: { connection } };
    }
    throw new Error(`UNEXPECTED_COMPANY_POST:${url}`);
  });
  mount();
  await screen.findByRole('button', { name: new RegExp(`${assignedCompany.label} chat`) });
  await screen.findByText(translation.com_ui_whatsapp_connect_failed);
  await waitFor(() => expect(connectAttempts).toBe(1));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(250);
  });
  await waitFor(() => expect(statusReads).toBe(3));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(5500);
  });

  expect(connectAttempts).toBe(2);
  expect(statusReads).toBeGreaterThanOrEqual(4);
  expect(await screen.findByTitle(translation.com_ui_whatsapp_scan_qr)).toBeInTheDocument();
});

test('administrator-visible but unassigned lines do not auto-open as the employee account', async () => {
  const adminVisible = { ...assignedCompany, assignedToCurrentUser: false };
  serveAccounts({ accounts: [adminVisible], capabilities: accounts.capabilities });
  mount();

  expect(
    await screen.findByRole('combobox', { name: 'Company WhatsApp number' }),
  ).toHaveTextContent('Select a company number');
  expect(screen.getByText(translation.com_ui_whatsapp_no_company_number)).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Chats' })).not.toBeInTheDocument();
  expect(axios.post).not.toHaveBeenCalled();
});

test.each([second.id, 'unowned-stale-id'])(
  'server preferred account beats remembered %s on entry, including StrictMode replay',
  async (remembered) => {
    sessionStorage.setItem('leaf-whatsapp-account:user-A', remembered);
    const get = serveAccounts();
    const post = jest.mocked(axios.post);
    mount();
    await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) });
    expect(screen.queryByRole('combobox', { name: 'Personal account' })).not.toBeInTheDocument();
    expect(screen.queryByText(`Personal archive · ${second.label}`)).not.toBeInTheDocument();
    expect(post.mock.calls.map(([url]) => url)).toEqual([`${accountUrl(personal.id)}/sync`]);
    const scopedReads = get.mock.calls
      .map(([url]) => url)
      .filter((url) => url !== `${base}/accounts` && url !== `${base}/features`);
    expect(scopedReads.length).toBeGreaterThan(0);
    expect(scopedReads.every((url) => url.startsWith(`${accountUrl(personal.id)}/`))).toBe(true);
    expect(sessionStorage.getItem('leaf-whatsapp-account:user-A')).toBe(remembered);
  },
);

test('server preferred account selection does not depend on readable sessionStorage', async () => {
  const original = Storage.prototype.getItem;
  const read = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(function (
    this: Storage,
    key,
  ) {
    if (this === sessionStorage && key === 'leaf-whatsapp-account:user-A')
      throw new Error('ACCOUNT_PREFERENCE_READ_FAILED');
    return original.call(this, key);
  });
  serveAccounts();
  mount();
  await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) });
  expect(screen.queryByRole('combobox', { name: 'Personal account' })).not.toBeInTheDocument();
  expect(read.mock.calls.map(([key]) => key)).not.toContain('leaf-whatsapp-account:user-A');
  expect(screen.queryByText('ACCOUNT_PREFERENCE_READ_FAILED')).not.toBeInTheDocument();
  expect(jest.mocked(axios.post).mock.calls.map(([url]) => url)).toEqual([
    `${accountUrl(personal.id)}/sync`,
  ]);
});

test('saving an explicit account choice can fail visibly without reverting to the preferred account', async () => {
  const original = Storage.prototype.setItem;
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (this === sessionStorage && key === 'leaf-whatsapp-account:user-A' && value === second.id)
      throw new Error('ACCOUNT_PREFERENCE_WRITE_FAILED');
    return original.call(this, key, value);
  });
  serveAccounts({ accounts: accounts.accounts, capabilities: accounts.capabilities });
  mount();
  await selectAccount(personal.label);
  await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) });
  await selectAccount(second.label);
  expect(await screen.findByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(screen.queryByText('ACCOUNT_PREFERENCE_WRITE_FAILED')).not.toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    second.label,
  );
  expect(
    await screen.findByRole('button', { name: new RegExp(`${second.label} chat`) }),
  ).toBeEnabled();
  expect(jest.mocked(axios.post).mock.calls.map(([url]) => url)).toEqual([
    `${accountUrl(personal.id)}/sync`,
    `${accountUrl(second.id)}/sync`,
  ]);
});

test.each(['foreign-account', '', null, 123])(
  'invalid preferred account metadata %s fails accounts validation instead of selecting a remembered owner',
  async (preferredAccountId) => {
    sessionStorage.setItem('leaf-whatsapp-account:user-A', second.id);
    const get = jest
      .spyOn(axios, 'get')
      .mockResolvedValue({ data: { ...accounts, preferredAccountId } });
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent(translation.com_ui_whatsapp_error);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.queryByRole('combobox', { name: 'Personal account' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Chats' })).not.toBeInTheDocument();
    expect(screen.queryByText('No personal account is linked.')).not.toBeInTheDocument();
    expect(get.mock.calls.every(([url]) => url === `${base}/accounts`)).toBe(true);
    expect(axios.post).not.toHaveBeenCalled();
  },
);

test('multiple accounts without preferred metadata or a remembered choice remain an explicit selection', async () => {
  const get = serveAccounts({ accounts: accounts.accounts, capabilities: accounts.capabilities });
  mount();
  expect(await screen.findByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    'Select a personal account',
  );
  expect(screen.queryByRole('region', { name: 'Chats' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Participation settings' })).not.toBeInTheDocument();
  expect(get.mock.calls.every(([url]) => url === `${base}/accounts`)).toBe(true);
  expect(axios.post).not.toHaveBeenCalled();
});

test('selected inbox spans both left rows and the compact account toolbar occupies only the right header', async () => {
  serveAccounts();
  mount();
  const chats = await screen.findByRole('region', { name: 'Chats' });
  const main = screen.getByRole('main');
  const header = screen.getByRole('banner');
  const inbox = chats.parentElement?.parentElement;
  expect(main).toHaveClass(
    'grid',
    'grid-rows-[auto_minmax(0,1fr)]',
    'md:grid-cols-[var(--whatsapp-list-width)_minmax(0,1fr)]',
  );
  expect(main.style.getPropertyValue('--whatsapp-list-width')).toBe('352px');
  const separator = screen.getByRole('separator', { name: 'Resize WhatsApp chat list' });
  fireEvent.keyDown(separator, { key: 'ArrowRight' });
  expect(main.style.getPropertyValue('--whatsapp-list-width')).toBe('376px');
  expect(separator).toHaveAttribute('aria-valuenow', '376');
  Object.defineProperty(separator, 'setPointerCapture', { value: jest.fn() });
  Object.defineProperty(separator, 'releasePointerCapture', { value: jest.fn() });
  fireEvent(separator, new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
  fireEvent(separator, new MouseEvent('pointermove', { bubbles: true, clientX: 410 }));
  fireEvent(separator, new MouseEvent('pointerup', { bubbles: true }));
  expect(main.style.getPropertyValue('--whatsapp-list-width')).toBe('410px');
  expect(localStorage.getItem('leaf-whatsapp-list-width:user-A')).toBe('410');
  expect(main.children).toHaveLength(2);
  expect(main.firstElementChild).toBe(header);
  expect(main.lastElementChild).toBe(inbox);
  expect(inbox).toHaveClass('contents');
  expect(header).toHaveClass('md:col-start-2', 'py-1', 'items-center');
  expect(chats.parentElement).toHaveClass('md:col-start-1', 'md:row-start-1', 'md:row-span-2');
  expect(inbox?.lastElementChild).toHaveClass('md:col-start-2', 'md:row-start-2', 'min-h-0');
  expect(
    within(header).queryByRole('combobox', { name: 'Personal account' }),
  ).not.toBeInTheDocument();
  expect(within(header).getByRole('button', { name: 'Participation settings' })).toHaveClass(
    'size-8',
  );
  expect(within(header).getByRole('button', { name: 'Navigation' })).toHaveClass('size-8');
  expect(within(chats).queryByRole('heading', { name: 'Chats' })).not.toBeInTheDocument();
  expect(screen.getAllByRole('heading', { level: 1, name: 'WhatsApp' })).toHaveLength(1);
});

test('switching the preferred account retires its pending chat read and every new account request stays scoped', async () => {
  let finish!: (response: { data: WhatsAppPage<WhatsAppMessage> }) => void;
  const pending = new Promise<{ data: WhatsAppPage<WhatsAppMessage> }>((resolve) => {
    finish = resolve;
  });
  const get = serveAccounts(
    { accounts: accounts.accounts, capabilities: accounts.capabilities },
    false,
    async (id) => {
      if (id === personal.id) return pending;
      return {
        data: {
          items: [
            {
              id: 'latest',
              chatId,
              timestamp,
              fromMe: false,
              text: 'Second account exact message',
            },
          ],
          nextCursor: null,
        },
      };
    },
  );
  const { client } = mount();
  await selectAccount(personal.label);
  await userEvent.click(
    await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) }),
  );
  await waitFor(() =>
    expect(get.mock.calls.some(([url]) => url === messageUrl(personal.id))).toBe(true),
  );
  const retiredSignal = get.mock.calls.find(([url]) => url === messageUrl(personal.id))?.[1]
    ?.signal;
  const beforeSwitch = get.mock.calls.length;
  await selectAccount(second.label);
  expect(retiredSignal?.aborted).toBe(true);
  await userEvent.click(
    await screen.findByRole('button', { name: new RegExp(`${second.label} chat`) }),
  );
  expect(await screen.findByText('Second account exact message')).toBeInTheDocument();
  await act(async () => {
    finish({
      data: {
        items: [
          { id: 'latest', chatId, timestamp, fromMe: false, text: 'Retired private message' },
        ],
        nextCursor: null,
      },
    });
  });
  expect(screen.queryByText('Retired private message')).not.toBeInTheDocument();
  expect(
    JSON.stringify(
      client
        .getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain('Retired private message');
  const newReads = get.mock.calls
    .slice(beforeSwitch)
    .map(([url]) => url)
    .filter((url) => url.startsWith(`${base}/accounts/`));
  expect(newReads.length).toBeGreaterThan(0);
  expect(newReads.every((url) => url.startsWith(`${accountUrl(second.id)}/`))).toBe(true);
  expect(
    get.mock.calls
      .slice(beforeSwitch)
      .map(([url]) => url)
      .filter(
        (url) =>
          url !== `${base}/accounts` &&
          url !== `${base}/features` &&
          !url.startsWith(`${accountUrl(second.id)}/`),
      ),
  ).toEqual([]);
  expect(jest.mocked(axios.post).mock.calls.map(([url]) => url)).toEqual([
    `${accountUrl(personal.id)}/sync`,
    `${accountUrl(second.id)}/sync`,
  ]);
  await act(async () => {
    await client.refetchQueries({ predicate: (query) => query.queryKey.includes('accounts') });
  });
  expect(screen.getByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    second.label,
  );
  expect(screen.getByText('Second account exact message')).toBeInTheDocument();
  expect(axios.post).toHaveBeenCalledTimes(2);
});

test('preferred connected account polls latest heads without automatically fetching available older cursors', async () => {
  jest.useFakeTimers();
  const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
  const get = serveAccounts(accounts, true);
  const serve = get.getMockImplementation()!;
  get.mockImplementation(async (url, config) => {
    if (url === `${base}/features`)
      return { data: { connections: true, dailySummary: false, manualSend: false } };
    return serve(url, config);
  });
  mount();
  await user.click(
    await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) }),
  );
  await screen.findByText(`${personal.label} latest source message`);
  expect(screen.getByRole('button', { name: 'Load more chats' })).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Load earlier messages' })).toBeEnabled();
  const headReads = get.mock.calls.filter(([url]) => url === messageUrl(personal.id)).length;
  await act(async () => {
    await jest.advanceTimersByTimeAsync(3000);
  });
  await waitFor(() =>
    expect(
      get.mock.calls.filter(([url]) => url === messageUrl(personal.id)).length,
    ).toBeGreaterThan(headReads),
  );
  expect(get.mock.calls.some(([url]) => url.includes('cursor='))).toBe(false);
  expect(screen.getByText(`${personal.label} latest source message`)).toBeInTheDocument();
  expect(jest.mocked(axios.post).mock.calls.map(([url]) => url)).toEqual([
    `${accountUrl(personal.id)}/sync`,
  ]);
});
