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
      useToastContext: () => ({ showToast: jest.fn() }),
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
  label: 'Assigned company number',
  kind: 'company',
  phoneNumber: '+12025550123',
  assignedToCurrentUser: true,
  receivingEnabled: true,
  revision: 7,
  settings: {
    mode: 'off',
    dailySummaryEnabled: false,
    voiceTranscriptionEnabled: false,
    summaryTime: '22:00',
    timeZone: 'Asia/Singapore',
  },
};
const second: WhatsAppAccount = {
  id: 'second/b',
  label: 'Historical personal archive',
  kind: 'personal',
  revision: 1,
  settings: personal.settings,
};
const assignedCompany: WhatsAppAccount = {
  id: 'company/assigned',
  label: 'Taiwan office',
  kind: 'company',
  phoneNumber: '+886912345678',
  assignedToCurrentUser: true,
  receivingEnabled: false,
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

test('reading an Unread chat and changing filters preserve the open conversation until Back', async () => {
  let read = false;
  const get = serveAccounts();
  const serve = get.getMockImplementation()!;
  get.mockImplementation(async (url, config) => {
    const parsed = new URL(url, 'http://synthetic.invalid');
    if (parsed.pathname === `${accountUrl(personal.id)}/chats/preferred`) {
      return {
        data: {
          items:
            read && parsed.searchParams.get('unread') === 'true'
              ? []
              : [
                  {
                    id: chatId,
                    title: `${personal.label} chat`,
                    lastMessageAt: timestamp,
                    mode: null,
                    preferences: {
                      chatId,
                      pinned: false,
                      dailySummaryEnabled: false,
                      readPosition: read ? { messageId: 'latest', timestamp } : null,
                      unreadCount: read ? 0 : 1,
                      unreadScope: 'captured_history',
                    },
                  },
                ],
          nextCursor: null,
        },
      };
    }
    return serve(url, config);
  });
  const patch = jest.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
    if (url !== `${accountUrl(personal.id)}/chats/${encodeURIComponent(chatId)}/preferences`)
      throw new Error('UNEXPECTED_READ_PATCH');
    const input = JSON.parse(body as string);
    expect(input).toEqual({ readPosition: { messageId: 'latest', timestamp } });
    read = true;
    return {
      data: {
        chatId,
        pinned: false,
        dailySummaryEnabled: false,
        readPosition: input.readPosition,
        unreadCount: 0,
        unreadScope: 'captured_history',
      },
    };
  });
  jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200);
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    bottom: 200,
    left: 0,
    right: 400,
    width: 400,
    height: 200,
    toJSON: () => ({}),
  });
  mount();
  await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) });
  await userEvent.click(screen.getByRole('button', { name: 'Unread' }));
  await userEvent.click(
    await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) }),
  );
  const message = await screen.findByText(`${personal.label} latest source message`);
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name: new RegExp(`${personal.label} chat`) }),
    ).not.toBeInTheDocument(),
  );
  expect(message).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'All' }));
  expect(screen.getByRole('button', { name: 'Unread' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByText(`${personal.label} latest source message`)).toBe(message);
  await userEvent.click(screen.getByRole('button', { name: 'Groups' }));
  expect(screen.getByText(`${personal.label} latest source message`)).toBe(message);
  await userEvent.click(screen.getByRole('button', { name: 'Back to chats' }));
  expect(screen.queryByText(`${personal.label} latest source message`)).not.toBeInTheDocument();
  expect(axios.post).not.toHaveBeenCalled();
});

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
  const header = screen.getByRole('button', { name: 'Navigation' }).closest('header');
  expect(header).toHaveClass('md:hidden');
  expect(screen.queryByText(second.label)).not.toBeInTheDocument();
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
  await screen.findByText(translation.com_ui_whatsapp_company_setup_ambiguous);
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
      const connectionQuery = client.getQueryCache().findAll({
        predicate: (query) => query.queryKey.includes('connection'),
      })[0];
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
    expect(axios.post).not.toHaveBeenCalled();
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

test.each([
  ['idle', true, false, 'com_ui_whatsapp_connection_connecting', false],
  ['pairing', false, false, 'com_ui_whatsapp_connection_connecting', false],
  ['connected', true, true, 'com_ui_whatsapp_connection_connected_short', true],
  ['reconnecting', true, false, 'com_ui_whatsapp_connection_reconnecting_short', false],
  ['stopped', true, false, 'com_ui_whatsapp_connection_reconnecting_short', false],
  ['stopped', false, false, 'com_ui_whatsapp_connection_disconnected', false],
] as const)(
  'shows %s connection phase accurately without labeling pending states as disconnected',
  async (phase, desiredRunning, verifiedConnected, copyKey, connected) => {
    const get = serveAccounts(accounts, true);
    const serve = get.getMockImplementation()!;
    get.mockImplementation(async (url, config) => {
      if (url === `${base}/features`)
        return { data: { connections: true, dailySummary: false, manualSend: true } };
      if (url === `${accountUrl(personal.id)}/connection`)
        return {
          data: {
            connection: {
              accountId: personal.id,
              phase,
              desiredRunning,
              verifiedConnected,
            },
          },
        };
      return serve(url, config);
    });
    mount();

    const text = await screen.findByText(translation[copyKey]);
    const status = text.closest('[role="status"]');
    expect(status).toBeInTheDocument();
    expect(status).toHaveTextContent(translation[copyKey]);
    expect(text).toHaveClass('sr-only');
    expect(status?.parentElement).toContainElement(
      screen.getByRole('heading', { name: translation.com_ui_whatsapp_title }),
    );
    const disconnected = phase === 'stopped' && !desiredRunning;
    if (!disconnected)
      expect(status).not.toHaveTextContent(translation.com_ui_whatsapp_connection_disconnected);
    const dot = status?.querySelector('[aria-hidden="true"]');
    if (connected) expect(dot).toHaveClass('bg-status-success-strong', 'dark:bg-status-success');
    else if (disconnected) expect(dot).toHaveClass('bg-text-destructive');
    else expect(dot).toHaveClass('bg-text-secondary');
  },
);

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
    accounts: [second, assignedCompany],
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

test.each([false, true])(
  'selects the right verified account when company assignment is %s',
  async (companyAssigned) => {
    const privateNumber: WhatsAppAccount = {
      ...second,
      id: 'private/assigned',
      label: 'My private number',
      assignedToCurrentUser: true,
    };
    serveAccounts({
      accounts: [
        second,
        { ...assignedCompany, assignedToCurrentUser: companyAssigned },
        privateNumber,
      ],
      capabilities: accounts.capabilities,
    });
    mount();
    const selectedName = companyAssigned ? assignedCompany.label : privateNumber.label;
    expect(
      await screen.findByRole('button', { name: new RegExp(`${selectedName} chat`) }),
    ).toBeEnabled();
    expect(
      screen.queryByText(translation.com_ui_whatsapp_no_company_number),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Historical personal archive chat/ }),
    ).not.toBeInTheDocument();
    expect(axios.post).not.toHaveBeenCalled();
  },
);

test('disabled connection feature does not read status or start a WhatsApp connection', async () => {
  const get = serveAccounts();
  mount();

  expect(
    await screen.findByRole('button', { name: new RegExp(`${personal.label} chat`) }),
  ).toBeEnabled();
  expect(get.mock.calls.some(([url]) => url.endsWith('/connection'))).toBe(false);
  expect(jest.mocked(axios.post).mock.calls.some(([url]) => url.endsWith('/connect'))).toBe(false);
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

test('administrator-visible but unassigned lines do not auto-open as the employee account', async () => {
  const adminVisible = { ...assignedCompany, assignedToCurrentUser: false };
  serveAccounts({ accounts: [adminVisible], capabilities: accounts.capabilities });
  mount();

  expect(
    screen.queryByRole('combobox', { name: 'Company WhatsApp number' }),
  ).not.toBeInTheDocument();
  expect(
    await screen.findByText(translation.com_ui_whatsapp_no_company_number),
  ).toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Chats' })).not.toBeInTheDocument();
  expect(axios.post).not.toHaveBeenCalled();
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
  expect(within(header).getByRole('button', { name: 'Daily summary' })).toBeInTheDocument();
  expect(within(header).getByRole('button', { name: 'Navigation' })).toHaveClass('size-8');
  expect(within(chats).queryByRole('heading', { name: 'Chats' })).not.toBeInTheDocument();
  expect(screen.getAllByRole('heading', { level: 1, name: 'WhatsApp' })).toHaveLength(1);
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
  expect(axios.post).not.toHaveBeenCalled();
});
