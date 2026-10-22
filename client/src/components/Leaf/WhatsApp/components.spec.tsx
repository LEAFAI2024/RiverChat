import { StrictMode } from 'react';
import axios from 'axios';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { AxiosError, AxiosHeaders } from 'axios';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  WhatsAppAccountsResponse,
  WhatsAppAccount,
  WhatsAppChat,
  WhatsAppConnectionState,
  WhatsAppMessage,
  WhatsAppSyncResponse,
} from 'librechat-data-provider';
import type { ReactNode } from 'react';
import type { WhatsAppPreferredChat } from '../../../../../packages/data-provider/src/whatsapp';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import { Message } from './Conversation';
import Workspace from './Workspace';
import Settings from './Settings';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const mockAuth = { isAuthenticated: true, user: { id: 'user-A', provider: 'leaf' } };
const mockSetSidebarOpen = jest.fn();
jest.mock('~/hooks/AuthContext', () => ({
  ...jest.requireActual('~/hooks/AuthContext'),
  useAuthContext: () => mockAuth,
}));
jest.mock('~/hooks/Nav/useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: mockSetSidebarOpen }),
}));
jest.mock('~/utils', () => jest.requireActual('../../../../../packages/client/src/utils/utils'));
jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('../../../../../packages/client/src/components/Tooltip.css', () => ({}));
jest.mock('librechat-data-provider/react-query', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../packages/client/src/components/Alert'),
  ...jest.requireActual('../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../../packages/client/src/components/Label'),
  ...jest.requireActual('../../../../../packages/client/src/components/Textarea'),
  ...jest.requireActual('../../../../../packages/client/src/svgs'),
  ...jest.requireActual('../../../../../packages/client/src/components/Select'),
  ...jest.requireActual('../../../../../packages/client/src/components/Switch'),
  ...jest.requireActual('../../../../../packages/client/src/components/Tooltip'),
}));

const account: WhatsAppAccount = {
  id: 'personal',
  label: 'Personal account',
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
const capabilities: WhatsAppAccountsResponse['capabilities'] = {
  autoReply: false,
  dailySummary: false,
  mediaRetrieval: false,
  manualSend: false,
};
const message: WhatsAppMessage = {
  id: 'm1',
  chatId: 'room',
  timestamp: '2026-10-06T01:00:00Z',
  fromMe: false,
  text: '<img src=x onerror=alert(1)>\n  original text',
};
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();
const mediaVisibility = new Map<Element, () => void>();
const intersectionObserver = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver');
const syncResult: WhatsAppSyncResponse = {
  captured: 0,
  reconciled: 0,
  sourceCursor: 1,
  source: 'local_wacli_store',
};

beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
  Object.defineProperty(globalThis, 'IntersectionObserver', {
    configurable: true,
    value: class implements IntersectionObserver {
      readonly root = null;
      readonly rootMargin = '0px';
      readonly thresholds = [0];
      readonly targets = new Set<Element>();

      constructor(private readonly callback: IntersectionObserverCallback) {}

      observe(target: Element) {
        this.targets.add(target);
        mediaVisibility.set(target, () => {
          this.callback(
            [
              {
                target,
                isIntersecting: true,
                intersectionRatio: 1,
                time: performance.now(),
                boundingClientRect: target.getBoundingClientRect(),
                intersectionRect: target.getBoundingClientRect(),
                rootBounds: null,
              },
            ],
            this,
          );
        });
      }

      unobserve(target: Element) {
        this.targets.delete(target);
        mediaVisibility.delete(target);
      }

      disconnect() {
        for (const target of this.targets) this.unobserve(target);
      }

      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
    },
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
afterAll(() => {
  if (intersectionObserver)
    Object.defineProperty(globalThis, 'IntersectionObserver', intersectionObserver);
  else Reflect.deleteProperty(globalThis, 'IntersectionObserver');
});
beforeEach(() => {
  jest.restoreAllMocks();
  sessionStorage.clear();
  mockSetSidebarOpen.mockClear();
  mockAuth.isAuthenticated = true;
  mockAuth.user = { id: 'user-A', provider: 'leaf' };
  beginLeafSession('user-A');
  jest.spyOn(axios, 'post').mockImplementation(async (url) => {
    if (['personal', 'second'].some((id) => url === `/api/auth/leaf/whatsapp/accounts/${id}/sync`))
      return { data: syncResult };
    throw new Error(`UNEXPECTED_WORKSPACE_POST:${url}`);
  });
});
afterEach(() => {
  cleanup();
  mediaVisibility.clear();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function mount(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  return {
    ...render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <MemoryRouter>{children}</MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    ),
    client,
  };
}

function personalArchiveOption(label: string) {
  return translation.com_ui_whatsapp_personal_archive_option.replace('{{label}}', label);
}

async function select(label: string, option: string) {
  await userEvent.click(screen.getByRole('combobox', { name: label }));
  await userEvent.click(await screen.findByRole('option', { name: personalArchiveOption(option) }));
}

function mockWorkspaceAccounts(
  owned = [account, { ...account, id: 'second', label: 'Second account' }],
) {
  return jest.spyOn(axios, 'get').mockImplementation(async (url) => workspaceResponse(url, owned));
}

function workspaceResponse(url: string, owned: WhatsAppAccount[]) {
  if (url === '/api/auth/leaf/whatsapp/accounts')
    return { data: { accounts: owned, capabilities } };
  if (url === '/api/auth/leaf/whatsapp/features')
    return { data: { connections: false, dailySummary: false, manualSend: false } };
  for (const selected of owned) {
    const root = `/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(selected.id)}`;
    if (url === `${root}/chats/preferred`) return { data: { items: [], nextCursor: null } };
    if (url === `${root}/connection`)
      return {
        data: {
          connection: {
            accountId: selected.id,
            phase: 'stopped',
            desiredRunning: false,
            verifiedConnected: false,
          },
        },
      };
  }
  throw new Error(`UNEXPECTED_WORKSPACE_GET:${url}`);
}

function preferredChat(chat: WhatsAppChat, unreadCount: number): WhatsAppPreferredChat {
  return {
    ...chat,
    preferences: {
      chatId: chat.id,
      pinned: false,
      dailySummaryEnabled: false,
      readPosition: null,
      unreadCount,
      unreadScope: 'captured_history',
    },
  };
}

function expectSyncOverlay(feedback: HTMLElement, variant: 'success' | 'neutral') {
  const header = screen.getByRole('banner');
  const overlay = feedback.closest('.absolute');
  const variantClasses =
    variant === 'success'
      ? ['border-status-success-border', 'bg-status-success-subtle', 'text-status-success']
      : ['border-status-neutral-border', 'bg-status-neutral-subtle', 'text-status-neutral'];
  expect(header).toHaveClass('relative');
  expect(overlay).toHaveClass('absolute', 'top-full', 'z-20');
  expect(overlay?.parentElement?.closest('.relative')).toBe(header);
  expect(overlay?.firstElementChild).toHaveClass('relative', 'shadow-xs', ...variantClasses);
  expect(within(header).getByRole('button', { name: 'Close' })).toBeEnabled();
}

test('multiple accounts require explicit selection and the compact header has no manual Sync button', async () => {
  mockWorkspaceAccounts();
  const post = jest.spyOn(axios, 'post');
  mount(<Workspace />);
  const selector = await screen.findByRole('combobox', { name: 'Personal account' });
  expect(selector).toHaveTextContent('Select a personal account');
  expect(screen.getByText('Personal account', { selector: 'label' })).toHaveClass('sr-only');
  expect(screen.queryByRole('button', { name: 'Sync captured messages' })).not.toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
  await select('Personal account', 'Personal account');
  const header = screen.getByRole('banner');
  expect(
    within(header).queryByRole('button', { name: 'Sync captured messages' }),
  ).not.toBeInTheDocument();
  const settings = within(header).getByRole('button', { name: 'Participation settings' });
  expect(settings).toHaveAttribute('aria-expanded', 'false');
  await userEvent.hover(settings);
  fireEvent.mouseMove(settings, { screenX: 1, screenY: 1 });
  expect(await screen.findByRole('tooltip')).toHaveTextContent(
    translation.com_ui_whatsapp_settings,
  );
  await userEvent.unhover(settings);
  await userEvent.click(screen.getByRole('button', { name: 'Navigation' }));
  expect(mockSetSidebarOpen).toHaveBeenCalledWith(true);
  expect(selector).toHaveClass('min-w-0', 'h-8', 'w-44', 'sm:w-48');
  expect(selector.parentElement).toHaveClass('ml-auto', 'flex', 'min-w-0', 'items-center');
  expect(header).toHaveClass('md:col-start-2', 'py-1');
  const main = screen.getByRole('main');
  expect(main).toHaveClass('grid', 'md:grid-cols-[var(--whatsapp-list-width)_minmax(0,1fr)]');
  expect(main.style.getPropertyValue('--whatsapp-list-width')).toBe('352px');
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls[0][0]).toBe('/api/auth/leaf/whatsapp/accounts/personal/sync');
  expect(sessionStorage.getItem('leaf-whatsapp-account:user-A')).toBe('personal');
});

test('automatic sync shows pending and actual counts without consuming inbox height or duplicating on rerender', async () => {
  mockWorkspaceAccounts();
  let resolveSync: (value: { data: WhatsAppSyncResponse }) => void;
  const post = jest.spyOn(axios, 'post').mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveSync = resolve;
      }),
  );
  const view = mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  await select('Personal account', 'Personal account');
  await screen.findByText('No chats have been captured for this account.');
  const main = screen.getByRole('main');
  const inbox = screen.getByRole('region', { name: 'Chats' }).parentElement?.parentElement;
  expect(main.children).toHaveLength(2);
  expect(main.lastElementChild).toBe(inbox);
  expect(inbox).toHaveClass('contents');
  expect(screen.getByRole('region', { name: 'Chats' }).parentElement).toHaveClass(
    'md:col-start-1',
    'md:row-start-1',
    'md:row-span-2',
  );
  expect(screen.queryByRole('button', { name: 'Sync captured messages' })).not.toBeInTheDocument();
  expect(
    screen.getByRole('banner').querySelector('svg.motion-safe\\:animate-spin'),
  ).toBeInTheDocument();
  const pending = await screen.findByText('Syncing…');
  expect(pending).toHaveAttribute('role', 'status');
  expect(pending).toHaveClass('sr-only');
  expect(pending.closest('header')).toBe(screen.getByRole('banner'));
  expect(main.children).toHaveLength(2);
  expect(main.lastElementChild).toBe(inbox);
  expect(screen.queryByText(/Captured:/)).not.toBeInTheDocument();
  view.rerender(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={view.client}>
        <MemoryRouter>
          <Workspace />
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  expect(post).toHaveBeenCalledTimes(1);
  await act(async () => {
    resolveSync({
      data: { captured: 17, reconciled: 3, sourceCursor: 20, source: 'local_wacli_store' },
    });
  });
  const result = await screen.findByText('Captured: 17. Reconciled: 3.');
  expect(result.closest('[role="status"]')).toHaveClass('bg-status-success-subtle');
  expect(screen.getAllByText('Captured: 17. Reconciled: 3.')).toHaveLength(1);
  expectSyncOverlay(result, 'success');
  expect(main.children).toHaveLength(2);
  expect(main.lastElementChild).toBe(inbox);
  expect(screen.queryByText('Syncing…')).not.toBeInTheDocument();
  expect(
    screen.getByRole('banner').querySelector('svg.motion-safe\\:animate-spin'),
  ).not.toBeInTheDocument();
  expect(post).toHaveBeenCalledWith(
    '/api/auth/leaf/whatsapp/accounts/personal/sync',
    '{}',
    expect.any(Object),
  );
  await select('Personal account', 'Second account');
  expect(await screen.findByText('Syncing…')).toBeInTheDocument();
  expect(screen.queryByText(/Captured:/)).not.toBeInTheDocument();
  await act(async () => {
    resolveSync({
      data: { captured: 0, reconciled: 1, sourceCursor: 21, source: 'local_wacli_store' },
    });
  });
  const nextResult = await screen.findByText('Captured: 0. Reconciled: 1.');
  expectSyncOverlay(nextResult, 'success');
  await userEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByText(/Captured:/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
  expect(main.children).toHaveLength(2);
  expect(main.lastElementChild).toBe(
    screen.getByRole('region', { name: 'Chats' }).parentElement?.parentElement,
  );
  expect(post).toHaveBeenCalledTimes(2);
  await select('Personal account', 'Personal account');
  expect(await screen.findByText('Syncing…')).toHaveClass('sr-only');
  await act(async () => {
    resolveSync({
      data: { captured: 4, reconciled: 2, sourceCursor: 25, source: 'local_wacli_store' },
    });
  });
  expectSyncOverlay(await screen.findByText('Captured: 4. Reconciled: 2.'), 'success');
  expect(post).toHaveBeenCalledTimes(3);
});

test('account switch drops pending feedback and late results, resets settings, and scopes the next sync', async () => {
  mockWorkspaceAccounts();
  let resolveFirst: (value: { data: WhatsAppSyncResponse }) => void;
  const post = jest.spyOn(axios, 'post').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFirst = resolve;
      }),
  );
  post.mockResolvedValue({
    data: { captured: 2, reconciled: 0, sourceCursor: 2, source: 'local_wacli_store' },
  });
  mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  await select('Personal account', 'Personal account');
  const settings = screen.getByRole('button', { name: 'Participation settings' });
  await userEvent.click(settings);
  expect(settings).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('region', { name: 'Participation settings' })).toBeInTheDocument();
  await userEvent.click(settings);
  expect(settings).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('region', { name: 'Participation settings' })).not.toBeInTheDocument();
  await userEvent.click(settings);
  await select('Personal account', 'Second account');
  expect(screen.getByRole('button', { name: 'Participation settings' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  expect(screen.queryByRole('region', { name: 'Participation settings' })).not.toBeInTheDocument();
  await act(async () => {
    resolveFirst({
      data: { captured: 999, reconciled: 0, sourceCursor: 999, source: 'local_wacli_store' },
    });
  });
  expect(screen.queryByText('Captured: 999. Reconciled: 0.')).not.toBeInTheDocument();
  expect(await screen.findByText('Captured: 2. Reconciled: 0.')).toBeInTheDocument();
  expect(post.mock.calls[1][0]).toBe('/api/auth/leaf/whatsapp/accounts/second/sync');
  await select('Personal account', 'Personal account');
  await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
});

test('account switch removes the previous sync error without hiding a new account failure', async () => {
  mockWorkspaceAccounts();
  const post = jest
    .spyOn(axios, 'post')
    .mockRejectedValueOnce(new Error('FIRST_ACCOUNT_SYNC_FAILED'));
  mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  await select('Personal account', 'Personal account');
  const firstFailure = await screen.findByText(translation.com_ui_whatsapp_sync_error);
  expect(firstFailure.closest('[role="status"]')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(firstFailure).not.toHaveTextContent('FIRST_ACCOUNT_SYNC_FAILED');
  post.mockRejectedValueOnce(new Error('SECOND_ACCOUNT_SYNC_FAILED'));
  await select('Personal account', 'Second account');
  const secondFailure = await screen.findByText(translation.com_ui_whatsapp_sync_error);
  expect(secondFailure.closest('[role="status"]')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(secondFailure).not.toHaveTextContent('SECOND_ACCOUNT_SYNC_FAILED');
  expect(firstFailure).not.toBeInTheDocument();
  expect(screen.queryByText('FIRST_ACCOUNT_SYNC_FAILED')).not.toBeInTheDocument();
  expect(screen.queryByText(/Captured:/)).not.toBeInTheDocument();
});

test('a late sync failure cannot replace the current account success overlay', async () => {
  mockWorkspaceAccounts();
  let rejectFirst!: (error: Error) => void;
  const post = jest.spyOn(axios, 'post').mockImplementationOnce(
    () =>
      new Promise((_resolve, reject) => {
        rejectFirst = reject;
      }),
  );
  post.mockResolvedValue({
    data: { captured: 8, reconciled: 5, sourceCursor: 13, source: 'local_wacli_store' },
  });
  mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  await select('Personal account', 'Personal account');
  expect(await screen.findByText('Syncing…')).toHaveClass('sr-only');
  await select('Personal account', 'Second account');
  const current = await screen.findByText('Captured: 8. Reconciled: 5.');
  await act(async () => {
    rejectFirst(new Error('RETIRED_ACCOUNT_SYNC_FAILED'));
  });
  expect(current).toBeInTheDocument();
  expectSyncOverlay(current, 'success');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByText('RETIRED_ACCOUNT_SYNC_FAILED')).not.toBeInTheDocument();
  expect(post).toHaveBeenCalledTimes(2);
  await select('Personal account', 'Personal account');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  await waitFor(() => expect(post).toHaveBeenCalledTimes(3));
});

test('dismissing a sync failure preserves the inbox and a new sync exposes its own error', async () => {
  mockWorkspaceAccounts();
  const post = jest
    .spyOn(axios, 'post')
    .mockRejectedValueOnce(new Error('DISMISSED_SYNC_FAILED'))
    .mockRejectedValueOnce(new Error('NEXT_SYNC_FAILED'));
  mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  await select('Personal account', 'Personal account');
  await screen.findByText('No chats have been captured for this account.');
  const main = screen.getByRole('main');
  const inbox = main.lastElementChild;
  const failure = await screen.findByText(translation.com_ui_whatsapp_sync_error);
  expect(failure).not.toHaveTextContent('DISMISSED_SYNC_FAILED');
  expectSyncOverlay(failure, 'neutral');
  expect(main.children).toHaveLength(2);
  expect(main.lastElementChild).toBe(inbox);
  await userEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
  expect(main.children).toHaveLength(2);
  expect(main.lastElementChild).toBe(inbox);
  expect(post).toHaveBeenCalledTimes(1);
  await select('Personal account', 'Second account');
  const nextFailure = await screen.findByText(translation.com_ui_whatsapp_sync_error);
  expect(nextFailure).not.toHaveTextContent('NEXT_SYNC_FAILED');
  expectSyncOverlay(nextFailure, 'neutral');
  expect(screen.queryByText('DISMISSED_SYNC_FAILED')).not.toBeInTheDocument();
  expect(post).toHaveBeenCalledTimes(2);
});

test.each([
  { captured: undefined, reconciled: 3, sourceCursor: 20, source: 'local_wacli_store' },
  { captured: 17, reconciled: undefined, sourceCursor: 20, source: 'local_wacli_store' },
  { captured: 17, reconciled: 3, sourceCursor: undefined, source: 'local_wacli_store' },
  { captured: -1, reconciled: 3, sourceCursor: 20, source: 'local_wacli_store' },
])('invalid sync response %# shows an error overlay instead of invented counts', async (data) => {
  mockWorkspaceAccounts();
  jest.spyOn(axios, 'post').mockResolvedValue({ data });
  mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  await select('Personal account', 'Personal account');
  const failure = await screen.findByText(translation.com_ui_whatsapp_sync_error);
  expect(failure).not.toHaveTextContent('WHATSAPP_SYNC_INVALID');
  expectSyncOverlay(failure, 'neutral');
  expect(screen.queryByText(/Captured:/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Retry sync' })).toBeEnabled();
});

test('one owned account auto-selects and syncs once through StrictMode effect replay', async () => {
  mockWorkspaceAccounts([account]);
  let finish!: (response: { data: WhatsAppSyncResponse }) => void;
  const post = jest.spyOn(axios, 'post').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { client } = mount(
    <StrictMode>
      <Workspace />
    </StrictMode>,
  );
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  await act(async () => {
    finish({ data: syncResult });
  });
  expect(await screen.findByText('Captured: 0. Reconciled: 0.')).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    personalArchiveOption('Personal account'),
  );
  expect(post.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/leaf/whatsapp/accounts/personal/sync',
  ]);
  await act(async () => {
    await client.refetchQueries({ predicate: (query) => query.queryKey.includes('accounts') });
  });
  expect(post).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Sync captured messages' })).not.toBeInTheDocument();
});

test('page remount restores the owned remembered account and starts one new automatic sync', async () => {
  mockWorkspaceAccounts();
  const post = jest.spyOn(axios, 'post');
  const first = mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  await select('Personal account', 'Second account');
  await screen.findByText('Captured: 0. Reconciled: 0.');
  expect(sessionStorage.getItem('leaf-whatsapp-account:user-A')).toBe('second');
  first.unmount();
  mount(<Workspace />);
  await screen.findByText('Captured: 0. Reconciled: 0.');
  expect(screen.getByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    personalArchiveOption('Second account'),
  );
  expect(post.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/leaf/whatsapp/accounts/second/sync',
    '/api/auth/leaf/whatsapp/accounts/second/sync',
  ]);
});

test.each([
  { scenario: 'first pairing', phase: 'idle' as const },
  {
    scenario: 'reconnect after a stop',
    phase: 'stopped' as const,
    lastConnectedAt: '2026-10-22T10:00:00.000Z',
  },
])(
  'opening an eligible WhatsApp account starts $scenario and displays its QR inline',
  async ({ phase, lastConnectedAt }) => {
    const connectableAccounts: WhatsAppAccountsResponse = {
      accounts: [account],
      preferredAccountId: account.id,
      capabilities: { ...capabilities, manualSend: true },
    };
    let connectionState: WhatsAppConnectionState = {
      accountId: account.id,
      phase,
      desiredRunning: false,
      verifiedConnected: false,
      ...(lastConnectedAt ? { lastConnectedAt } : {}),
    };
    const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (url === '/api/auth/leaf/whatsapp/accounts') return { data: connectableAccounts };
      if (url === '/api/auth/leaf/whatsapp/features')
        return { data: { connections: true, dailySummary: false, manualSend: true } };
      if (url === '/api/auth/leaf/whatsapp/accounts/personal/connection')
        return { data: { connection: connectionState } };
      return workspaceResponse(url, connectableAccounts.accounts);
    });
    const post = jest.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (url === '/api/auth/leaf/whatsapp/accounts/personal/sync') return { data: syncResult };
      if (url === '/api/auth/leaf/whatsapp/accounts/personal/connect') {
        expect(body).toBe(JSON.stringify({ consent: true }));
        connectionState = {
          accountId: account.id,
          phase: 'pairing',
          desiredRunning: true,
          verifiedConnected: false,
          qrCode: 'test-pairing-qr',
          qrExpiresAt: '2099-01-01T00:00:00.000Z',
        };
        return { data: { connection: connectionState } };
      }
      throw new Error(`UNEXPECTED_AUTO_CONNECT_POST:${url}`);
    });

    mount(<Workspace />);

    expect(await screen.findByTitle(translation.com_ui_whatsapp_scan_qr)).toBeInTheDocument();
    await waitFor(() =>
      expect(
        post.mock.calls.filter(
          ([url]) => url === '/api/auth/leaf/whatsapp/accounts/personal/connect',
        ),
      ).toHaveLength(1),
    );
    expect(get).toHaveBeenCalledWith(
      '/api/auth/leaf/whatsapp/accounts/personal/connection',
      expect.anything(),
    );
  },
);

test.each(['foreign-account', ''])(
  'an unowned remembered ID %s cannot select or sync when multiple accounts require a choice',
  async (remembered) => {
    sessionStorage.setItem('leaf-whatsapp-account:user-A', remembered);
    const persist = jest.spyOn(Storage.prototype, 'setItem');
    mockWorkspaceAccounts();
    const post = jest.spyOn(axios, 'post');
    mount(<Workspace />);
    expect(await screen.findByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
      'Select a personal account',
    );
    expect(screen.queryByRole('region', { name: 'Chats' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Participation settings' }),
    ).not.toBeInTheDocument();
    expect(post).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  },
);

test('single account restoration uses only the owned ID and ignores an unowned saved preference', async () => {
  sessionStorage.setItem('leaf-whatsapp-account:user-A', 'foreign-account');
  const persist = jest.spyOn(Storage.prototype, 'setItem');
  mockWorkspaceAccounts([account]);
  const post = jest.spyOn(axios, 'post');
  mount(<Workspace />);
  await screen.findByText('Captured: 0. Reconciled: 0.');
  expect(screen.getByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    personalArchiveOption('Personal account'),
  );
  expect(post.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/leaf/whatsapp/accounts/personal/sync',
  ]);
  expect(persist).not.toHaveBeenCalled();
  expect(sessionStorage.getItem('leaf-whatsapp-account:user-A')).toBe('foreign-account');
});

test('remembered account preferences are scoped to the authenticated user', async () => {
  sessionStorage.setItem('leaf-whatsapp-account:user-A', 'second');
  mockAuth.user = { id: 'user-B', provider: 'leaf' };
  beginLeafSession('user-B');
  mockWorkspaceAccounts();
  const post = jest.spyOn(axios, 'post');
  mount(<Workspace />);
  expect(await screen.findByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    'Select a personal account',
  );
  expect(post).not.toHaveBeenCalled();
});

test.each([
  { authenticated: false, provider: 'leaf' },
  { authenticated: true, provider: 'openid' },
])(
  'unauthenticated or non-Leaf user cannot issue account reads or automatic sync %#',
  async ({ authenticated, provider }) => {
    mockAuth.isAuthenticated = authenticated;
    mockAuth.user = { id: 'user-A', provider };
    const get = mockWorkspaceAccounts([account]);
    const post = jest.spyOn(axios, 'post');
    mount(<Workspace />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    expect(screen.queryByRole('main')).not.toBeInTheDocument();
  },
);

test('locked session does not restore a remembered account or issue automatic sync', async () => {
  sessionStorage.setItem('leaf-whatsapp-account:user-A', 'personal');
  act(() => lockActiveLeafSession());
  const get = mockWorkspaceAccounts([account]);
  const post = jest.spyOn(axios, 'post');
  mount(<Workspace />);
  expect(screen.getByRole('alert')).toHaveTextContent(translation.com_ui_leaf_session_locked);
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('failed background accounts read retires selected actions and cannot reauthorize cached ownership', async () => {
  const get = mockWorkspaceAccounts([account]);
  const post = jest.spyOn(axios, 'post');
  const { client } = mount(<Workspace />);
  await screen.findByText('Captured: 0. Reconciled: 0.');
  get.mockRejectedValueOnce(new Error('OWNERSHIP_REFRESH_FAILED'));
  await act(async () => {
    await client.refetchQueries({ predicate: (query) => query.queryKey.includes('accounts') });
  });
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(alert).not.toHaveTextContent('OWNERSHIP_REFRESH_FAILED');
  expect(screen.queryByRole('button', { name: 'Participation settings' })).not.toBeInTheDocument();
  expect(screen.queryByRole('region', { name: 'Chats' })).not.toBeInTheDocument();
  expect(post).toHaveBeenCalledTimes(1);
});

test('sessionStorage read errors remain visible and cannot silently auto-select', async () => {
  const getItem = Storage.prototype.getItem;
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
    if (this === sessionStorage && key === 'leaf-whatsapp-account:user-A')
      throw new Error('ACCOUNT_PREFERENCE_READ_FAILED');
    return getItem.call(this, key);
  });
  mockWorkspaceAccounts([account]);
  const post = jest.spyOn(axios, 'post');
  mount(<Workspace />);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(alert).not.toHaveTextContent('ACCOUNT_PREFERENCE_READ_FAILED');
  expect(screen.getByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    'Select a personal account',
  );
  expect(post).not.toHaveBeenCalled();
});

test('sessionStorage write failure is visible while explicit selection still syncs only the owned account', async () => {
  const setItem = Storage.prototype.setItem;
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
    if (this === sessionStorage && key === 'leaf-whatsapp-account:user-A')
      throw new Error('ACCOUNT_PREFERENCE_WRITE_FAILED');
    return setItem.call(this, key, value);
  });
  mockWorkspaceAccounts();
  const post = jest.spyOn(axios, 'post');
  mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  await select('Personal account', 'Second account');
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(alert).not.toHaveTextContent('ACCOUNT_PREFERENCE_WRITE_FAILED');
  await screen.findByText('Captured: 0. Reconciled: 0.');
  expect(post.mock.calls.map(([url]) => url)).toEqual([
    '/api/auth/leaf/whatsapp/accounts/second/sync',
  ]);
});

test('success overlay remains through 2999ms and automatically dismisses at 3000ms', async () => {
  jest.useFakeTimers();
  mockWorkspaceAccounts([account]);
  let finish!: (response: { data: WhatsAppSyncResponse }) => void;
  jest.spyOn(axios, 'post').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mount(<Workspace />);
  await screen.findByText('Syncing…');
  await act(async () => {
    finish({ data: syncResult });
    await jest.advanceTimersByTimeAsync(0);
  });
  const success = screen.getByText('Captured: 0. Reconciled: 0.');
  expectSyncOverlay(success, 'success');
  const inbox = screen.getByRole('main').lastElementChild;
  await act(async () => {
    await jest.advanceTimersByTimeAsync(2999);
  });
  expect(success).toBeInTheDocument();
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1);
  });
  expect(success).not.toBeInTheDocument();
  expect(screen.getByRole('main').lastElementChild).toBe(inbox);
});

test('sync errors remain after more than three seconds with explicit Retry and no automatic retry loop', async () => {
  jest.useFakeTimers();
  mockWorkspaceAccounts([account]);
  const post = jest.spyOn(axios, 'post').mockRejectedValueOnce(new Error('PERSISTENT_SYNC_FAILED'));
  mount(<Workspace />);
  const failure = await screen.findByText(translation.com_ui_whatsapp_sync_error);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(6000);
  });
  expect(failure).not.toHaveTextContent('PERSISTENT_SYNC_FAILED');
  expect(screen.getByRole('button', { name: 'Retry sync' })).toBeEnabled();
  expect(post).toHaveBeenCalledTimes(1);
});

test('account switch retires an old success timer so it cannot dismiss the new account feedback', async () => {
  jest.useFakeTimers();
  mockWorkspaceAccounts();
  const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
  mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  await user.click(screen.getByRole('combobox', { name: 'Personal account' }));
  await user.click(
    await screen.findByRole('option', { name: personalArchiveOption('Personal account') }),
  );
  await screen.findByText('Captured: 0. Reconciled: 0.');
  await act(async () => {
    await jest.advanceTimersByTimeAsync(2000);
  });
  await user.click(screen.getByRole('combobox', { name: 'Personal account' }));
  await user.click(
    await screen.findByRole('option', { name: personalArchiveOption('Second account') }),
  );
  const success = await screen.findByText('Captured: 0. Reconciled: 0.');
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1100);
  });
  expect(success).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Personal account' })).toHaveTextContent(
    personalArchiveOption('Second account'),
  );
});

test.each([false, true])(
  'accounts background refetch with cached data has no loading row (empty=%s)',
  async (empty) => {
    const data: WhatsAppAccountsResponse = { accounts: empty ? [] : [account], capabilities };
    const get = mockWorkspaceAccounts(data.accounts);
    const { client } = mount(<Workspace />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    if (empty) await screen.findByText(translation.com_ui_whatsapp_no_account);
    else {
      await screen.findByRole('combobox', { name: 'Personal account' });
      await select('Personal account', 'Personal account');
      await screen.findByText('No chats have been captured for this account.');
      await screen.findByText('Captured: 0. Reconciled: 0.');
      await waitFor(() => expect(client.isFetching()).toBe(0));
    }
    const main = screen.getByRole('main');
    const content = main.lastElementChild;
    const childCount = main.children.length;
    let finish!: (response: { data: WhatsAppAccountsResponse }) => void;
    const response = new Promise<{ data: WhatsAppAccountsResponse }>((resolve) => {
      finish = resolve;
    });
    get.mockImplementation((url) => {
      if (url !== '/api/auth/leaf/whatsapp/accounts')
        throw new Error(`UNEXPECTED_BACKGROUND_REQUEST: ${url}`);
      return response;
    });
    let pending!: Promise<void>;
    act(() => {
      pending = client.refetchQueries({
        predicate: (query) => query.queryKey.includes('accounts'),
      });
    });
    await waitFor(() => expect(client.isFetching()).toBe(1));
    const queries = client.getQueryCache().findAll({
      predicate: (query) => query.queryKey.includes('accounts'),
    });
    expect(queries).toHaveLength(1);
    expect(queries[0].state.data).toEqual(data);
    expect(queries[0].state.fetchStatus).toBe('fetching');
    expect(screen.queryByText('Loading')).not.toBeInTheDocument();
    expect(main.children).toHaveLength(childCount);
    expect(main.lastElementChild).toBe(content);
    await act(async () => {
      finish({ data });
      await pending;
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByText('Loading')).not.toBeInTheDocument();
    expect(main.children).toHaveLength(childCount);
    expect(main.lastElementChild).toBe(content);
  },
);

test('renders original source text safely and attachment metadata without preview media', () => {
  const { container } = mount(
    <Message
      message={{
        ...message,
        media: {
          type: 'image',
          filename: 'source.jpg',
          caption: '<b>original caption</b>',
          mimeType: 'image/jpeg',
        },
      }}
    />,
  );
  const text = screen.getByText(/original text/);
  expect(text.textContent).toBe(message.text);
  expect(screen.getByText('<b>original caption</b>')).toBeInTheDocument();
  expect(screen.getByRole('article', { name: 'Incoming' })).toHaveClass('mr-auto');
  expect(screen.queryByText('Incoming')).not.toBeInTheDocument();
  expect(screen.getByText('source.jpg')).toBeInTheDocument();
  expect(screen.getByText('Attachment processing is not connected')).toBeInTheDocument();
  expect(container.querySelector('img, audio, video, iframe, script')).toBeNull();
});

test('renders outbound audio metadata explicitly without fake playback', () => {
  const { container } = mount(
    <Message
      message={{
        ...message,
        fromMe: true,
        text: undefined,
        media: { type: 'audio', mimeType: 'audio/ogg' },
      }}
    />,
  );
  expect(screen.getByRole('article', { name: 'Outgoing' })).toHaveClass('ml-auto');
  expect(screen.queryByText('Outgoing')).not.toBeInTheDocument();
  expect(screen.getByText('Attachment: audio')).toBeInTheDocument();
  expect(screen.getByText('Attachment processing is not connected')).toBeInTheDocument();
  expect(container.querySelector('audio, source')).toBeNull();
});

test.each([
  { type: 'image', playable: true },
  { type: 'audio', playable: true },
  { type: 'video', playable: true },
  { type: 'gif', playable: true },
  { type: 'sticker', playable: true },
  { type: 'document', playable: true },
])(
  'owned $type preserves source metadata and suppresses only playable attachment labels',
  async ({ type, playable }) => {
    const get = jest.spyOn(axios, 'get').mockRejectedValue(new Error('OWNED_MEDIA_SOURCE_FAILED'));
    const post = jest.spyOn(axios, 'post');
    const { container } = mount(
      <Message
        mediaOwner={{ userId: 'user-A', accountId: 'personal' }}
        message={{
          ...message,
          media: { type, filename: 'original.bin', caption: '<b>original caption</b>' },
        }}
      />,
    );
    expect(screen.getByText(/original text/).textContent).toBe(message.text);
    expect(screen.getByText('<b>original caption</b>')).toBeInTheDocument();
    expect(screen.getByText('original.bin')).toBeInTheDocument();
    if (type === 'document') expect(screen.queryByText('Attachment details')).toBeNull();
    else
      expect(screen.getByText('Attachment details').closest('details')).not.toHaveAttribute('open');
    if (type === 'audio') {
      expect(
        screen.getByRole('button', { name: translation.com_ui_whatsapp_media_play }),
      ).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Transcribe' })).toBeNull();
      expect(get).not.toHaveBeenCalled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } else if (playable) {
      act(() => {
        for (const show of mediaVisibility.values()) show();
      });
      expect(await screen.findByRole('button', { name: 'Retry' })).toBeEnabled();
      expect(screen.queryByText(`Attachment: ${type}`)).not.toBeInTheDocument();
      expect(screen.queryByText('Attachment processing is not connected')).not.toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(
        translation.com_ui_whatsapp_media_unavailable,
      );
      expect(screen.queryByText('OWNED_MEDIA_SOURCE_FAILED')).not.toBeInTheDocument();
      expect(get).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledWith(
        '/api/auth/leaf/whatsapp/accounts/personal/chats/room/messages/m1/media',
        {
          responseType: 'blob',
          timeout: 50_000,
          signal: expect.any(AbortSignal),
        },
      );
    } else {
      expect(screen.getByText('Attachment: document')).toBeInTheDocument();
      expect(screen.getByText('Attachment processing is not connected')).toBeInTheDocument();
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(get).not.toHaveBeenCalled();
    }
    expect(
      container.querySelector('img, audio, video, source, iframe, object, embed, [src]'),
    ).toBeNull();
    expect(post).not.toHaveBeenCalled();
  },
);

test.each([
  { caption: 'Original https://example.com/caption', duplicate: true },
  { caption: 'Original https://example.com/caption ', duplicate: false },
  { caption: 'Original https://example.com/caption\n', duplicate: false },
  { caption: 'Different caption https://example.com/other', duplicate: false },
])(
  'deduplicates only an exactly identical caption and preserves other caption text %#',
  ({ caption, duplicate }) => {
    const text = 'Original https://example.com/caption';
    mount(<Message message={{ ...message, text, media: { type: 'image', caption } }} />);
    const article = screen.getByRole('article', { name: 'Incoming' });
    expect(
      Array.from(article.querySelectorAll('p.whitespace-pre-wrap')).map((item) => item.textContent),
    ).toEqual(duplicate ? [text] : [text, caption]);
    expect(within(article).getAllByRole('link')).toHaveLength(duplicate ? 2 : 3);
    expect(screen.getByText('Attachment processing is not connected')).toBeInTheDocument();
    expect(article.querySelector('img, video, audio, source, iframe, object, embed')).toBeNull();
  },
);

test.each([
  { text: 'Photo', count: 2 },
  { text: 'https://user:secret@example.com/private', count: 2 },
  { text: 'Body https://example.com/body', count: 3 },
])('caption creates one URL card only when the body has no safe URL %#', ({ text, count }) => {
  const { container } = mount(
    <Message
      message={{
        ...message,
        text,
        media: { type: 'image', caption: 'https://example.com/caption' },
      }}
    />,
  );
  expect(screen.getAllByRole('link')).toHaveLength(count);
  expect(container.querySelectorAll('p.whitespace-pre-wrap')[0].textContent).toBe(text);
  expect(
    screen.getByRole('link', { name: count === 2 ? 'example.com /caption' : 'example.com /body' }),
  ).toBeInTheDocument();
  expect(container.querySelector('img, iframe, [src]')).toBeNull();
});

test('attachment details start collapsed and reveal literal filename and MIME without requesting media', async () => {
  const filename = '<img src=https://example.com/private.jpg> original.jpg';
  const mimeType = 'image/jpeg';
  const get = jest.spyOn(axios, 'get');
  const post = jest.spyOn(axios, 'post');
  const { container } = mount(
    <Message
      message={{
        ...message,
        text: undefined,
        media: {
          type: 'image',
          filename,
          mimeType,
          caption: 'Original caption https://example.com/source.jpg',
        },
      }}
    />,
  );
  const summary = screen.getByText('Attachment details');
  const details = summary.closest('details');
  expect(details).not.toHaveAttribute('open');
  expect(screen.getByText(filename).textContent).toBe(filename);
  expect(screen.getByText(filename)).not.toBeVisible();
  expect(screen.getByText(mimeType)).not.toBeVisible();
  expect(screen.getByRole('link', { name: 'https://example.com/source.jpg' })).toHaveAttribute(
    'href',
    'https://example.com/source.jpg',
  );
  expect(screen.getAllByRole('link')).toHaveLength(2);
  expect(screen.getByText('Attachment processing is not connected')).toBeVisible();
  await userEvent.click(summary);
  expect(details).toHaveAttribute('open');
  expect(screen.getByText(filename)).toBeVisible();
  expect(screen.getByText(mimeType)).toBeVisible();
  expect(
    container.querySelector('img, video, audio, source, iframe, object, embed, [src]'),
  ).toBeNull();
  expect(get).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

test('no operator binding is an empty state and performs no pairing or sync', async () => {
  mockWorkspaceAccounts([]);
  const post = jest.spyOn(axios, 'post');
  mount(<Workspace />);
  expect(screen.getByRole('status')).toHaveTextContent('Loading');
  expect(await screen.findByText(translation.com_ui_whatsapp_no_account)).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
});

test('failed accounts are shown with retry and never shown as unlinked', async () => {
  const get = mockWorkspaceAccounts([]).mockRejectedValueOnce(
    new Error('WHATSAPP_DATABASE_UNAVAILABLE'),
  );
  mount(<Workspace />);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent(translation.com_ui_whatsapp_error);
  expect(alert).not.toHaveTextContent('WHATSAPP_DATABASE_UNAVAILABLE');
  expect(screen.queryByText(translation.com_ui_whatsapp_no_account)).not.toBeInTheDocument();
  get.mockResolvedValueOnce({ data: { accounts: [], capabilities } });
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText(translation.com_ui_whatsapp_no_account)).toBeInTheDocument();
});

test('settings save account-scoped voice transcription alongside participation preferences', async () => {
  const patch = jest.spyOn(axios, 'patch').mockResolvedValue({
    data: {
      ...account,
      settings: { ...account.settings, mode: 'draft', voiceTranscriptionEnabled: true },
      revision: 8,
    },
  });
  mount(<Settings userId="user-A" account={account} reload={jest.fn()} />);
  expect(screen.getByRole('combobox', { name: 'Mode' })).toHaveTextContent('Off');
  expect(screen.getByLabelText('Account time zone')).toHaveValue(account.settings.timeZone);
  expect(screen.getByText(/Draft generation is not connected/)).toBeInTheDocument();
  expect(screen.queryByText(/summaries cannot be enabled here/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Save preference' })).toBeDisabled();
  await userEvent.click(screen.getByRole('combobox', { name: 'Mode' }));
  expect(screen.getByRole('option', { name: 'Auto (unavailable)' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await userEvent.click(screen.getByRole('option', { name: 'Draft' }));
  await userEvent.click(
    screen.getByRole('switch', { name: 'Enable voice transcription for this account' }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Save preference' }));
  await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
  expect(patch.mock.calls[0][1]).toBe(
    JSON.stringify({
      settings: { ...account.settings, mode: 'draft', voiceTranscriptionEnabled: true },
      expectedRevision: 7,
    }),
  );
  expect(await screen.findByText('Preference saved.')).toBeInTheDocument();
});

test('conversation has responsive single-pane navigation and resets when the account changes', async () => {
  const owned = [account, { ...account, id: 'second', label: 'Second account' }];
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url === '/api/auth/leaf/whatsapp/accounts/personal/chats/room/messages')
      return { data: { items: [message], nextCursor: null } };
    if (
      owned.some(
        (item) =>
          url === `/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(item.id)}/chats/preferred`,
      )
    )
      return {
        data: {
          items: [
            preferredChat(
              { id: 'room', title: 'Source chat', lastMessageAt: message.timestamp, mode: null },
              1,
            ),
          ],
          nextCursor: null,
        },
      };
    return workspaceResponse(url, owned);
  });
  mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  await select('Personal account', 'Personal account');
  await userEvent.click(await screen.findByRole('button', { name: /Source chat/ }));
  expect((await screen.findByText(/original text/)).textContent).toBe(message.text);
  const back = screen.getByRole('button', { name: 'Back to chats' });
  expect(back).toHaveClass('md:hidden');
  expect(screen.getByRole('region', { name: 'Chats' }).parentElement).toHaveClass(
    'hidden',
    'md:flex',
    'md:row-span-2',
  );
  await userEvent.click(back);
  expect(screen.queryByText(/original text/)).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Chats' }).parentElement).toHaveClass('flex');
  await select('Personal account', 'Second account');
  await waitFor(() =>
    expect(get).toHaveBeenCalledWith(
      '/api/auth/leaf/whatsapp/accounts/second/chats/preferred',
      expect.any(Object),
    ),
  );
  expect(screen.queryByRole('button', { name: 'Back to chats' })).not.toBeInTheDocument();
});

test('unsupported sync schema is actionable and does not retry strict empty-object requests', async () => {
  mockWorkspaceAccounts([account]);
  const post = jest.spyOn(axios, 'post').mockRejectedValue(
    new AxiosError(
      'Request failed with status code 503',
      'ERR_BAD_RESPONSE',
      undefined,
      undefined,
      {
        status: 503,
        statusText: 'Service Unavailable',
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: {
          success: false,
          error_code: 'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED',
          write_allowed: false,
        },
      },
    ),
  );
  mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  await select('Personal account', 'Personal account');
  const schemaFailure = await screen.findByText(translation.com_ui_whatsapp_sync_error);
  expect(schemaFailure).not.toHaveTextContent('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
  expect(await screen.findByText(translation.com_ui_whatsapp_schema_error)).toBeInTheDocument();
  expectSyncOverlay(schemaFailure, 'neutral');
  const main = screen.getByRole('main');
  const inbox = screen.getByRole('region', { name: 'Chats' }).parentElement?.parentElement;
  expect(main.children).toHaveLength(2);
  expect(main.lastElementChild).toBe(inbox);
  expect(screen.queryByText(/Captured: 0/)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry sync' })).not.toBeInTheDocument();
  expect(main.children).toHaveLength(2);
  expect(main.lastElementChild).toBe(inbox);
  expect(post).toHaveBeenCalledTimes(1);
  expect(post.mock.calls.every((call) => call[1] === '{}')).toBe(true);
});

test('logout removes original messages and account controls synchronously', async () => {
  mockWorkspaceAccounts([account]);
  mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  act(() => lockActiveLeafSession());
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(translation.com_ui_leaf_session_locked);
});

test('chat and message load-more buttons follow real cursors and disappear at the last page', async () => {
  const chat: WhatsAppChat = {
    id: 'room',
    title: 'Source chat',
    lastMessageAt: message.timestamp,
    mode: null,
  };
  const root = '/api/auth/leaf/whatsapp/accounts/personal';
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url === `${root}/chats/room/messages`)
      return { data: { items: [message], nextCursor: 'older/+1' } };
    if (url === `${root}/chats/room/messages?cursor=older%2F%2B1`)
      return {
        data: {
          items: [
            {
              ...message,
              id: 'older',
              timestamp: '2026-10-05T01:00:00Z',
              text: 'Earlier source message',
              fromMe: true,
            },
          ],
          nextCursor: null,
        },
      };
    if (url === `${root}/chats/preferred`)
      return { data: { items: [preferredChat(chat, 1)], nextCursor: 'chats/+1' } };
    if (url === `${root}/chats/preferred?cursor=chats%2F%2B1`)
      return {
        data: {
          items: [preferredChat({ ...chat, id: 'second-room', title: 'Second chat' }, 0)],
          nextCursor: null,
        },
      };
    return workspaceResponse(url, [account]);
  });
  mount(<Workspace />);
  await screen.findByRole('combobox', { name: 'Personal account' });
  await select('Personal account', 'Personal account');
  await userEvent.click(await screen.findByRole('button', { name: 'Load more chats' }));
  expect(await screen.findByRole('button', { name: /Second chat/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Load more chats' })).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledWith(
    '/api/auth/leaf/whatsapp/accounts/personal/chats/preferred?cursor=chats%2F%2B1',
    expect.any(Object),
  );
  await userEvent.click(screen.getByRole('button', { name: /Source chat/ }));
  await userEvent.click(await screen.findByRole('button', { name: 'Load earlier messages' }));
  expect(await screen.findByText('Earlier source message')).toBeInTheDocument();
  const incoming = screen.getByRole('article', { name: 'Incoming' });
  expect(incoming.closest('ol')?.parentElement).toHaveClass('bg-surface-primary-alt');
  expect(screen.getByRole('article', { name: 'Outgoing' })).toHaveClass(
    'ml-auto',
    'bg-accent-primary/15',
  );
  expect(incoming).toHaveClass('mr-auto', 'bg-surface-primary');
  expect(screen.getByText('5 Oct 2026')).toBeInTheDocument();
  expect(screen.getByText('6 Oct 2026')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Load earlier messages' })).not.toBeInTheDocument();
  expect(get).toHaveBeenCalledWith(
    '/api/auth/leaf/whatsapp/accounts/personal/chats/room/messages?cursor=older%2F%2B1',
    expect.any(Object),
  );
});

test('compact bubbles hide direct-chat IDs, preserve group senders and never fabricate delivery', () => {
  const { rerender, container } = mount(
    <Message message={{ ...message, senderId: 'sender@s.whatsapp.net' }} />,
  );
  const received = screen.getByRole('article', { name: 'Incoming' });
  expect(received).toHaveClass('mr-auto', 'text-sm', 'py-2', 'bg-surface-primary');
  expect(screen.queryByText('sender@s.whatsapp.net')).not.toBeInTheDocument();
  expect(received.querySelector('time')).toHaveAttribute('dateTime', message.timestamp);
  expect(received.querySelector('time')).toHaveAttribute('title');
  expect(container.querySelector('input, textarea')).toBeNull();
  rerender(
    <I18nextProvider i18n={i18n}>
      <Message message={{ ...message, chatId: 'group@g.us', senderId: 'sender@s.whatsapp.net' }} />
    </I18nextProvider>,
  );
  expect(screen.getByText('sender@s.whatsapp.net')).toBeInTheDocument();
  expect(container.querySelector('img, svg[data-delivery], audio')).toBeNull();
});
