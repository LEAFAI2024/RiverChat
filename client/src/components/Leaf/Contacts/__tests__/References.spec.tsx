import { StrictMode } from 'react';
import axios from 'axios';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import { I18nextProvider } from 'react-i18next';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PermissionTypes, Permissions, roleDefaults, SystemRoles } from 'librechat-data-provider';
import type { ContextType, ReactNode } from 'react';
import type {
  ContactSourceLink,
  ContactInteractionsPage,
  WhatsAppContact,
} from '../../../../../../packages/data-provider/src/contacts';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import { formatDisplayDateTime } from '~/utils/date';
import { AuthContext } from '~/hooks/AuthContext';
import Detail from '../Detail';
import Page from '../Page';

jest.mock('~/utils', () => ({ cn: jest.requireActual('~/utils/cn').default }));
jest.mock('../../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('@librechat/client', () => {
  const React = jest.requireActual('react');
  return {
    ...jest.requireActual('../../../../../../packages/client/src/components/Alert'),
    ...jest.requireActual('../../../../../../packages/client/src/components/Button'),
    ...jest.requireActual('../../../../../../packages/client/src/components/Input'),
    ...jest.requireActual('../../../../../../packages/client/src/components/Label'),
    ...jest.requireActual('../../../../../../packages/client/src/components/Select'),
    ...jest.requireActual('../../../../../../packages/client/src/components/Textarea'),
    Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? React.createElement('div', { role: 'dialog' }, children) : null,
    DialogContent: ({ children }: { children: ReactNode }) =>
      React.createElement('div', null, children),
    DialogTitle: ({ children }: { children: ReactNode }) =>
      React.createElement('h2', null, children),
  };
});
jest.mock('~/hooks/Nav/useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: jest.fn() }),
}));
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();
const contact: WhatsAppContact = {
  id: '60123456789@s.whatsapp.net',
  accountId: 'personal/a',
  source: 'whatsapp',
  scope: 'personal',
  names: { alias: 'Work supplier', full_name: 'Original full name' },
  displayName: 'Work supplier',
  nameSource: 'alias',
  phone: '+60123456789',
  updatedAt: '2026-10-07T01:00:00Z',
};
const link: ContactSourceLink = {
  contactId: '12345678-1234-4234-8234-123456789abc',
  accountId: contact.accountId,
  jid: contact.id,
  source: 'whatsapp',
  scope: 'personal',
};
const page: ContactInteractionsPage = {
  items: [
    {
      interactionId: '22345678-1234-4234-8234-123456789abc',
      contactId: link.contactId,
      accountId: link.accountId,
      chatId: link.jid,
      messageId: 'actual-source-message',
      timestamp: '2026-10-06T18:30:00+08:00',
      source: 'whatsapp',
      scope: 'personal',
    },
  ],
  nextCursor: 'second/page+1',
};
type TestAuthContext = NonNullable<ContextType<typeof AuthContext>>;
function authContextValue(): TestAuthContext {
  const userRole = roleDefaults[SystemRoles.USER];
  return {
    isAuthenticated: true,
    user: {
      id: 'user-A',
      username: 'leaf-user',
      email: 'leaf-user@example.test',
      name: 'LEAF User',
      avatar: '',
      role: SystemRoles.USER,
      provider: 'leaf',
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    },
    token: 'test-session-token',
    isLoginPending: false,
    isAuthReady: true,
    completeAuthentication: jest.fn(),
    error: undefined,
    login: jest.fn(),
    logout: jest.fn(),
    setError: jest.fn(),
    roles: {
      [SystemRoles.USER]: {
        ...userRole,
        permissions: {
          ...userRole.permissions,
          [PermissionTypes.LEAF_CONTACTS]: {
            ...userRole.permissions[PermissionTypes.LEAF_CONTACTS],
            [Permissions.USE]: true,
            [Permissions.READ]: true,
          },
        },
      },
    },
    recoveryFailed: false,
    retryRecovery: jest.fn(),
    roleLoadFailed: false,
    retryRoles: jest.fn(),
  };
}
function deferred<T>() {
  let complete!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    complete = resolve;
  });
  return { promise, complete };
}
function Location() {
  const location = useLocation();
  return (
    <div data-testid="location">
      {location.pathname}
      {location.search}
    </div>
  );
}
function mount(usePage = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const tree = (value = contact) => (
    <AuthContext.Provider value={authContextValue()}>
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/contacts']}>
            <StrictMode>
              {usePage ? (
                <Page />
              ) : (
                <Detail
                  userId="user-A"
                  contact={value}
                  title={value.displayName!}
                  back={jest.fn()}
                  openChat={jest.fn()}
                />
              )}
            </StrictMode>
            <Location />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>
    </AuthContext.Provider>
  );
  const view = render(tree());
  if (usePage) fireEvent.click(screen.getByRole('button', { name: 'WhatsApp' }));
  return { client, ...view, changeContact: (value: WhatsAppContact) => view.rerender(tree(value)) };
}
function serve(data = page, failFirstResolve = false) {
  let failResolve = failFirstResolve;
  const post = jest.spyOn(axios, 'post').mockImplementation(async (url, payload) => {
    if (String(url).includes('/avatars')) {
      const body = typeof payload === 'string' ? JSON.parse(payload) : payload;
      const ids = (body as { chatIds?: string[] } | undefined)?.chatIds ?? [];
      return {
        data: {
          items: ids.map((chatId) => ({
            chatId,
            errorCode: 'WHATSAPP_AVATAR_CONTACT_UNAVAILABLE',
          })),
        },
      };
    }
    if (String(url).endsWith('/resolve')) {
      if (failResolve) {
        failResolve = false;
        throw new Error('RESOLVE_FAILED');
      }
      return { data: link };
    }
    throw new Error(`UNEXPECTED_POST:${url}`);
  });
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (String(url).includes('/interactions')) return { data };
    if (url === '/api/auth/leaf/whatsapp/accounts')
      return {
        data: {
          accounts: ['personal/a', 'second/b'].map((id) => ({
            id,
            label: id === 'personal/a' ? 'Personal account' : 'Second account',
            kind: 'personal',
            revision: 1,
            settings: {
              mode: 'off',
              dailySummaryEnabled: false,
              voiceTranscriptionEnabled: false,
              summaryTime: '22:00',
              timeZone: 'Asia/Singapore',
            },
          })),
          preferredAccountId: 'personal/a',
          capabilities: {
            autoReply: false,
            dailySummary: false,
            mediaRetrieval: false,
            manualSend: false,
          },
        },
      };
    if (String(url).includes('/contacts?'))
      return {
        data: {
          items: [
            {
              ...contact,
              accountId: String(url).includes('second%2Fb') ? 'second/b' : contact.accountId,
            },
          ],
          nextCursor: null,
          sourceReadAt: '2026-10-07T02:00:00Z',
        },
      };
    throw new Error(`UNEXPECTED_GET:${url}`);
  });
  return { post, get };
}
beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    resources: { en: { translation } },
    interpolation: { escapeValue: false },
  });
  for (const name of ['setPointerCapture', 'releasePointerCapture', 'scrollIntoView'])
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      value: () => undefined,
    });
  Object.defineProperty(HTMLElement.prototype, 'hasPointerCapture', {
    configurable: true,
    value: () => false,
  });
});
beforeEach(() => {
  beginLeafSession('user-A');
});
afterEach(() => {
  cleanup();
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

test('detail gives synchronous name/phone/provenance and loading feedback while resolve is pending', async () => {
  const pending = deferred<{ data: ContactSourceLink }>();
  const { post, get } = serve();
  post.mockReturnValue(pending.promise);
  mount();
  expect(screen.getByRole('heading', { level: 2, name: 'Work supplier' })).toHaveFocus();
  expect(screen.getByText(contact.phone!)).toBeInTheDocument();
  expect(screen.getByText('Original full name')).not.toBeVisible();
  expect(screen.getByText('Original full name').closest('details')).not.toHaveAttribute('open');
  expect(screen.getByText(translation.com_ui_contacts_interactions_loading)).toBeInTheDocument();
  await waitFor(() =>
    expect(post.mock.calls.filter(([url]) => String(url).endsWith('/resolve'))).toHaveLength(1),
  );
  expect(get).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /Approve|Review/ })).not.toBeInTheDocument();
  expect(screen.queryByText(link.contactId)).not.toBeInTheDocument();
  await act(async () => pending.complete({ data: link }));
  await screen.findByText('actual-source-message');
});

test('shows friendly history rows with actual timestamps and collapsed source references; supports load more', async () => {
  const { post, get } = serve();
  mount();
  const history = screen.getByRole('region', { name: 'Recorded interactions' });
  await within(history).findByText('actual-source-message');
  const timestamp = page.items[0].timestamp;
  const time = within(history).getByText(formatDisplayDateTime(new Date(timestamp)));
  expect(time).toHaveAttribute('dateTime', timestamp);
  const message = within(history).getByText('actual-source-message');
  expect(message).not.toBeVisible();
  expect(within(history).getByText(contact.id)).not.toBeVisible();
  const sourceDetails = message.closest('details');
  expect(sourceDetails).not.toHaveAttribute('open');
  const row = message.closest('li')!;
  expect(within(row).getByText('WhatsApp · Personal')).toBeVisible();
  expect(within(row).getByRole('button', { name: 'Open WhatsApp' })).toBeVisible();
  fireEvent.click(within(row).getByText('Recorded source reference'));
  expect(sourceDetails).toHaveAttribute('open');
  expect(message).toBeVisible();
  expect(within(row).getByText(contact.id)).toBeVisible();
  fireEvent.click(within(row).getByText('Recorded source reference'));
  expect(message).not.toBeVisible();
  expect(history).toHaveTextContent(translation.com_ui_contacts_interactions_help);
  expect(screen.getByRole('heading', { level: 2 })).not.toHaveTextContent(link.contactId);
  expect(get).toHaveBeenCalledTimes(1);
  get.mockResolvedValueOnce({
    data: {
      items: [
        {
          ...page.items[0],
          interactionId: '32345678-1234-4234-8234-123456789abc',
          messageId: 'second-source-message',
        },
      ],
      nextCursor: null,
    },
  });
  fireEvent.click(within(history).getByRole('button', { name: 'Load more' }));
  await within(history).findByText('second-source-message');
  expect(within(history).getByText('actual-source-message')).toBeInTheDocument();
  expect(within(history).queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  expect(get.mock.calls[1][0]).toContain('?cursor=second%2Fpage%2B1');
  expect(post.mock.calls.filter(([url]) => String(url).endsWith('/resolve'))).toHaveLength(1);
});

test('contact source ID and raw names remain traceable only after expanding Source details and collapse on selection change', async () => {
  const { post } = serve({ items: [], nextCursor: null });
  const view = mount();
  const sourceId = screen.getByText(contact.id);
  const rawName = screen.getByText('Original full name');
  const details = sourceId.closest('details');
  expect(details).not.toHaveAttribute('open');
  expect(sourceId).not.toBeVisible();
  expect(rawName).not.toBeVisible();
  expect(screen.getByText('Displayed name source')).not.toBeVisible();
  fireEvent.click(screen.getByText('Source details'));
  expect(details).toHaveAttribute('open');
  expect(sourceId).toBeVisible();
  expect(rawName).toBeVisible();
  expect(screen.getByText('Displayed name source')).toBeVisible();
  const other = { ...contact, id: '1098765432@lid', displayName: 'Other contact' };
  post.mockResolvedValue({ data: { ...link, jid: other.id } });
  view.changeContact(other);
  expect(screen.getByText(other.id).closest('details')).not.toHaveAttribute('open');
  expect(screen.getByText(other.id)).not.toBeVisible();
  expect(screen.getByText('Original full name')).not.toBeVisible();
  await screen.findByText(translation.com_ui_contacts_interactions_empty);
});

test.each(['resolve', 'history'])(
  '%s failure shows error and explicit Retry, never confirmed empty',
  async (stage) => {
    const { post, get } = serve({ items: [], nextCursor: null }, stage === 'resolve');
    if (stage === 'history') get.mockRejectedValueOnce(new Error('HISTORY_FAILED'));
    mount();
    const alert = await screen.findByRole('alert');
    expect(alert).toBeVisible();
    expect(alert).toHaveTextContent(
      stage === 'resolve'
        ? translation.com_ui_contacts_interactions_source_error
        : translation.com_ui_contacts_interactions_error,
    );
    expect(
      screen.queryByText(translation.com_ui_contacts_interactions_empty),
    ).not.toBeInTheDocument();
    expect(post.mock.calls.filter(([url]) => String(url).endsWith('/resolve'))).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(translation.com_ui_contacts_interactions_empty);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(post.mock.calls.filter(([url]) => String(url).endsWith('/resolve'))).toHaveLength(
      stage === 'resolve' ? 2 : 1,
    );
  },
);

test('paging failure hides unconfirmed rows and Retry reloads recorded history', async () => {
  const { get } = serve();
  mount();
  await screen.findByText('actual-source-message');
  get.mockRejectedValueOnce(new Error('PAGE_FAILED'));
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await screen.findByRole('alert');
  expect(screen.queryByText('actual-source-message')).not.toBeInTheDocument();
  expect(
    screen.queryByText(translation.com_ui_contacts_interactions_empty),
  ).not.toBeInTheDocument();
  get.mockResolvedValue({ data: { ...page, nextCursor: null } });
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText('actual-source-message');
});

test('contact A to B to A rejects old history and only shows the latest source record', async () => {
  const old = deferred<{ data: ContactInteractionsPage }>();
  const { post, get } = serve();
  get.mockReturnValueOnce(old.promise);
  const view = mount();
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1));
  const other = { ...contact, id: '1098765432@lid', displayName: 'Other contact' };
  post
    .mockResolvedValueOnce({ data: { ...link, jid: other.id } })
    .mockResolvedValueOnce({ data: link });
  get
    .mockResolvedValueOnce({
      data: {
        items: [{ ...page.items[0], chatId: other.id, messageId: 'other-record' }],
        nextCursor: null,
      },
    })
    .mockResolvedValueOnce({
      data: { items: [{ ...page.items[0], messageId: 'latest-record' }], nextCursor: null },
    });
  view.changeContact(other);
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('Other contact');
  await screen.findByText('other-record');
  view.changeContact(contact);
  await screen.findByText('latest-record');
  await act(async () => old.complete({ data: page }));
  expect(screen.queryByText('actual-source-message')).not.toBeInTheDocument();
  expect(screen.getByText('latest-record')).toBeInTheDocument();
});

test.each(['logout', 'unmount'])(
  '%s rejects late resolve with no history GET and clears every owned cache row',
  async (kind) => {
    const pending = deferred<{ data: ContactSourceLink }>();
    const { post, get } = serve();
    post.mockReturnValue(pending.promise);
    const view = mount();
    await waitFor(() =>
      expect(post.mock.calls.filter(([url]) => String(url).endsWith('/resolve'))).toHaveLength(1),
    );
    if (kind === 'logout') act(() => lockActiveLeafSession());
    else view.unmount();
    await act(async () => pending.complete({ data: link }));
    expect(get).not.toHaveBeenCalled();
    // Retired observers may briefly create disabled, data-free query shells.
    // Data must be absent immediately; cacheTime: 0 garbage collection is async.
    expect(
      view.client
        .getQueryCache()
        .findAll(['leaf-contact-references'])
        .every((query) => query.state.data === undefined),
    ).toBe(true);
    await waitFor(() =>
      expect(view.client.getQueryCache().findAll(['leaf-contact-references'])).toHaveLength(0),
    );
    expect(screen.queryByText('actual-source-message')).not.toBeInTheDocument();
    if (kind === 'logout')
      expect(screen.getByRole('alert')).toHaveTextContent(
        translation.com_ui_contacts_session_locked,
      );
  },
);

test('Page selection integrates local resolve while keeping exact WhatsApp navigation and existing detail immediate', async () => {
  const { post } = serve({ ...page, nextCursor: null });
  mount(true);
  const row = await screen.findByRole('button', { name: /Work supplier/ });
  expect(post.mock.calls.filter(([url]) => String(url).endsWith('/resolve'))).toHaveLength(0);
  fireEvent.click(row);
  expect(screen.getByRole('heading', { level: 2, name: 'Work supplier' })).toBeInTheDocument();
  expect(screen.getByText(translation.com_ui_contacts_interactions_loading)).toBeInTheDocument();
  await screen.findByText('actual-source-message');
  const history = screen.getByRole('region', { name: 'Recorded interactions' });
  fireEvent.click(within(history).getByRole('button', { name: 'Open WhatsApp' }));
  const path = new URL(screen.getByTestId('location').textContent!, 'http://local');
  expect(path.pathname).toBe('/whatsapp');
  expect(path.searchParams.get('accountId')).toBe(contact.accountId);
  expect(path.searchParams.get('chatId')).toBe(contact.id);
  const resolveCalls = post.mock.calls.filter(([url]) => String(url).endsWith('/resolve'));
  expect(resolveCalls).toHaveLength(1);
  expect(resolveCalls[0][0]).toMatch(/\/resolve$/);
  expect(resolveCalls[0][1]).toBe('{}');
});

test('Page account switch removes detail and ignores its late history response', async () => {
  const user = userEvent.setup();
  const pending = deferred<{ data: ContactInteractionsPage }>();
  const { get, post } = serve();
  get.mockImplementation(async (url) => {
    if (String(url).includes('/interactions')) return pending.promise;
    if (url === '/api/auth/leaf/whatsapp/accounts')
      return {
        data: {
          accounts: ['personal/a', 'second/b'].map((id) => ({
            id,
            label: id === 'personal/a' ? 'Personal account' : 'Second account',
            kind: 'personal',
            revision: 1,
            settings: {
              mode: 'off',
              dailySummaryEnabled: false,
              voiceTranscriptionEnabled: false,
              summaryTime: '22:00',
              timeZone: 'Asia/Singapore',
            },
          })),
          preferredAccountId: 'personal/a',
          capabilities: {
            autoReply: false,
            dailySummary: false,
            mediaRetrieval: false,
            manualSend: false,
          },
        },
      };
    return {
      data: {
        items: [
          {
            ...contact,
            accountId: String(url).includes('second%2Fb') ? 'second/b' : contact.accountId,
          },
        ],
        nextCursor: null,
        sourceReadAt: '2026-10-07T02:00:00Z',
      },
    };
  });
  const view = mount(true);
  fireEvent.click(await screen.findByRole('button', { name: /Work supplier/ }));
  await waitFor(() =>
    expect(get.mock.calls.some(([url]) => String(url).includes('/interactions'))).toBe(true),
  );
  await user.click(screen.getByRole('combobox', { name: 'WhatsApp account' }));
  await user.click(await screen.findByRole('option', { name: 'Second account' }));
  expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument();
  await act(async () => pending.complete({ data: page }));
  expect(screen.queryByText('actual-source-message')).not.toBeInTheDocument();
  expect(view.client.getQueryCache().findAll(['leaf-contact-references'])).toHaveLength(0);
  expect(post.mock.calls.filter(([url]) => String(url).endsWith('/resolve'))).toHaveLength(1);
});
