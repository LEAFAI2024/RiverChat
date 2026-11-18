import { StrictMode } from 'react';
import i18next from 'i18next';
import { webcrypto } from 'node:crypto';
import axios, { AxiosError } from 'axios';
import { I18nextProvider } from 'react-i18next';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PermissionTypes, Permissions, roleDefaults, SystemRoles } from 'librechat-data-provider';
import type { ContextType } from 'react';
import type {
  CommunityContactsSnapshot,
  ContactProfileDocument,
} from '../../../../../../packages/data-provider/src/communitycontacts';
import {
  beginLeafSession,
  captureLeafSession,
  lockActiveLeafSession,
} from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import { AuthContext } from '~/hooks/AuthContext';
import Community from '../Community';

jest.mock('~/utils', () => ({ cn: jest.requireActual('~/utils/cn').default }));
jest.mock('../../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../../../packages/client/src/components/Alert'),
  ...jest.requireActual('../../../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../../../packages/client/src/components/Input'),
}));
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const english = {
  ...translation,
  com_ui_contacts_community_title: 'Community contacts',
  com_ui_contacts_community_sync: 'Sync community contacts',
  com_ui_contacts_community_syncing: 'Syncing community contacts…',
  com_ui_contacts_community_sync_error:
    'Community sync failed. The source snapshot was not updated.',
  com_ui_contacts_community_synced: 'Community contacts synced.',
  com_ui_contacts_community_select_group: 'Select a group to view community contacts.',
  com_ui_contacts_community_missing: 'No local snapshot. Sync to read community contacts.',
  com_ui_contacts_community_error: 'Could not read the local community snapshot.',
  com_ui_contacts_community_bounded: 'Saved source snapshot, not live. Source limit:',
  com_ui_contacts_community_search: 'Search this community snapshot',
  com_ui_contacts_community_no_results: 'No community contacts match this search.',
  com_ui_contacts_community_empty: 'This source snapshot contains no contacts.',
  com_ui_contacts_community_legal_name: 'Legal name',
  com_ui_contacts_community_email: 'Email',
  com_ui_contacts_community_phone: 'Phone number',
  com_ui_contacts_community_roles: 'Group roles',
  com_ui_contacts_community_not_provided: 'Not provided by the source',
  com_ui_contacts_community_no_roles: 'No roles provided by the source',
  com_ui_contacts_community_wiki_unavailable:
    'Wiki profile access is not available for this account.',
  com_ui_contacts_community_wiki_view: 'View Wiki profile',
  com_ui_contacts_community_wiki_hide: 'Hide Wiki profile',
  com_ui_contacts_community_wiki_loading: 'Loading the verified Wiki profile…',
  com_ui_contacts_community_wiki_missing: 'No verified Wiki profile was found for this contact.',
  com_ui_contacts_community_wiki_error:
    'Could not load the Wiki profile. Access or source verification failed.',
  com_ui_contacts_community_wiki_profile: 'Verified Wiki profile',
};
const snapshot: CommunityContactsSnapshot = {
  sourceTool: 'get_users_by_group',
  groupId: '764',
  sourceReadAt: '2026-10-08T01:00:00.000Z',
  sourceLimit: 100,
  coverage: 'bounded_source_response',
  items: [
    {
      source: 'pms',
      scope: 'community',
      groupId: '764',
      leafUserId: '7',
      legalName: 'Legal Person',
      email: 'legal@example.test',
      phone: '+60 123',
      roles: [{ roleId: '2', name: 'Committee' }],
    },
    {
      source: 'pms',
      scope: 'community',
      groupId: '764',
      leafUserId: '8',
      roles: [],
    },
  ],
};
const profile: ContactProfileDocument = {
  reference: {
    source: 'wiki',
    scope: 'community',
    groupId: '764',
    leafUserId: '7',
    path: 'User_Profile/user-7.md',
    sourceReadAt: '2026-10-08T02:00:00.000Z',
    sha1: 'a'.repeat(40),
    byteLength: new TextEncoder().encode('# User Profile\nVerified Wiki profile fixture.')
      .byteLength,
  },
  markdown: '# User Profile\nVerified Wiki profile fixture.',
};
const clients = new Set<QueryClient>();
const i18n = i18next.createInstance();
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
          [PermissionTypes.LEAF_WIKI]: {
            ...userRole.permissions[PermissionTypes.LEAF_WIKI],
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
function mount(groupId = snapshot.groupId) {
  const client = new QueryClient({
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const tree = (id: string) => (
    <AuthContext.Provider value={authContextValue()}>
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <StrictMode>
            <Community userId="user-A" groupId={id} />
          </StrictMode>
        </QueryClientProvider>
      </I18nextProvider>
    </AuthContext.Provider>
  );
  return { ...render(tree(groupId)), tree, client };
}
beforeAll(async () => {
  await i18n.init({
    lng: 'en',
    fallbackLng: 'en',
    resources: { en: { translation: english } },
    interpolation: { escapeValue: false },
  });
});
beforeEach(() => beginLeafSession('user-A'));
afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  lockActiveLeafSession();
  for (const client of clients) client.clear();
  clients.clear();
  jest.restoreAllMocks();
});

test('focus recheck announces access verification and hides saved contacts after denial', async () => {
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return { height: this.hasAttribute('aria-busy') ? 432 : 0 } as DOMRect;
  });
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: snapshot });
  mount();
  await screen.findByRole('button', { name: /Legal Person/ });
  const residentLookup = screen.getByRole('heading', {
    name: translation.com_ui_contacts_residents_title,
  });
  const managementContacts = screen.getByRole('heading', {
    name: translation.com_ui_contacts_community_management_title,
  });
  expect(
    residentLookup.compareDocumentPosition(managementContacts) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  let deny!: (reason: Error) => void;
  get.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        deny = reject;
      }),
  );
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await screen.findByText(english.com_ui_contacts_community_rechecking);
  expect(managementContacts.closest('section')).toHaveStyle({ minHeight: '432px' });
  expect(residentLookup).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Legal Person/ })).not.toBeInTheDocument();
  expect(screen.queryByText(english.com_ui_contacts_community_empty)).not.toBeInTheDocument();
  const denied = new AxiosError('Forbidden');
  denied.response = { status: 403, data: {} } as AxiosError['response'];
  await act(async () => {
    deny(denied);
  });
  await screen.findByText(english.com_ui_contacts_community_error);
  expect(screen.queryByRole('button', { name: /Legal Person/ })).not.toBeInTheDocument();
  expect(screen.queryByText(english.com_ui_contacts_community_empty)).not.toBeInTheDocument();
});

test('does not reveal a cached Group snapshot while the new Group permission check is pending or denied', async () => {
  const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: snapshot });
  const { client, rerender, tree } = mount();
  await screen.findByRole('button', { name: /Legal Person/ });
  const otherGroupSnapshot: CommunityContactsSnapshot = {
    ...snapshot,
    groupId: '765',
    items: snapshot.items.map((item) => ({
      ...item,
      groupId: '765',
      ...(item.legalName ? { legalName: 'Other Group Person' } : {}),
    })),
  };
  const session = captureLeafSession('user-A');
  client.setQueryData(
    ['leaf-community-contacts', 'user-A', session.generation, '765'],
    otherGroupSnapshot,
  );
  let deny!: (reason: Error) => void;
  get.mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        deny = reject;
      }),
  );
  rerender(tree('765'));
  await screen.findByText(english.com_ui_contacts_community_rechecking);
  expect(
    screen.queryByRole('button', { name: /Legal Person|Other Group Person/ }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText(english.com_ui_contacts_community_empty)).not.toBeInTheDocument();
  const forbidden = new AxiosError('Forbidden');
  forbidden.response = { status: 403, data: {} } as AxiosError['response'];
  await act(async () => {
    deny(forbidden);
  });
  await screen.findByText(english.com_ui_contacts_community_error);
  expect(
    screen.queryByRole('button', { name: /Legal Person|Other Group Person/ }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText(english.com_ui_contacts_community_empty)).not.toBeInTheDocument();
});

test('hides cached unit residents until the community permission recheck succeeds', async () => {
  const residentLookup = {
    groupId: '764',
    houseId: '123',
    unitId: 'A-4-2',
    sourceReadAt: snapshot.sourceReadAt,
    sourceLimit: 50,
    coverage: 'bounded_source_response',
    items: [
      {
        memberId: '456',
        houseId: '123',
        name: 'Resident Example',
        phone: '0123456789',
        isOwner: true,
        isTenant: false,
      },
    ],
  };
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => ({
    data: String(url).includes('/residents/groups/') ? residentLookup : snapshot,
  }));
  const { client } = mount();
  await screen.findByRole('button', { name: /Legal Person/ });
  fireEvent.change(
    screen.getByRole('textbox', { name: translation.com_ui_contacts_residents_unit }),
    {
      target: { value: 'A-4-2' },
    },
  );
  fireEvent.click(
    screen.getByRole('button', { name: translation.com_ui_contacts_residents_search }),
  );
  await screen.findByText('Resident Example');

  let deny!: (reason: Error) => void;
  get.mockImplementation((url) => {
    if (String(url).includes('/residents/groups/'))
      return Promise.resolve({ data: residentLookup });
    return new Promise((_resolve, reject) => {
      deny = reject;
    });
  });
  const session = captureLeafSession('user-A');
  let recheck!: Promise<void>;
  act(() => {
    recheck = client.refetchQueries({
      queryKey: ['leaf-community-contacts', 'user-A', session.generation, snapshot.groupId],
      exact: true,
    });
  });
  await screen.findByText(english.com_ui_contacts_community_rechecking);
  expect(screen.queryByText('Resident Example')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Legal Person/ })).not.toBeInTheDocument();

  const forbidden = new AxiosError('Forbidden');
  forbidden.response = { status: 403, data: {} } as AxiosError['response'];
  await act(async () => {
    deny(forbidden);
    await recheck;
  });
  await screen.findByText(english.com_ui_contacts_community_error);
  expect(screen.queryByText('Resident Example')).not.toBeInTheDocument();
  expect(screen.queryByText(english.com_ui_contacts_community_empty)).not.toBeInTheDocument();
});

test('renders community contacts and loads an exact Wiki profile only after the user requests it', async () => {
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => ({
    data: String(url).includes('/profiles/') ? profile : snapshot,
  }));
  const post = jest.spyOn(axios, 'post');
  mount();
  const person = await screen.findByRole('button', { name: /Legal Person/ });
  expect(screen.getByText(/Saved source snapshot, not live/)).toHaveTextContent('100');
  expect(document.querySelector('time')).toHaveAttribute('datetime', snapshot.sourceReadAt);
  expect(screen.queryByText('secret-id')).not.toBeInTheDocument();
  expect(screen.queryByText('role-id')).not.toBeInTheDocument();
  fireEvent.click(person);
  expect(screen.getByText('Legal name').nextElementSibling).toHaveTextContent('Legal Person');
  expect(screen.getByText('Email').nextElementSibling).toHaveTextContent('legal@example.test');
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  const profileCalls = () => get.mock.calls.filter(([url]) => String(url).includes('/profiles/'));
  expect(profileCalls()).toHaveLength(0);
  const viewProfile = screen.getByRole('button', {
    name: english.com_ui_contacts_community_wiki_view,
  });
  fireEvent.click(viewProfile);
  expect(await screen.findByText(/Verified Wiki profile fixture/)).toBeInTheDocument();
  expect(profileCalls()).toHaveLength(1);
  expect(String(profileCalls()[0][0])).toContain('/contacts/groups/764/profiles/7');
  fireEvent.click(
    screen.getByRole('button', { name: english.com_ui_contacts_community_wiki_hide }),
  );
  expect(screen.queryByText(/Verified Wiki profile fixture/)).not.toBeInTheDocument();
  const search = screen.getByRole('searchbox');
  for (const query of ['committee', 'LEGAL@', '+60']) {
    fireEvent.change(search, { target: { value: query } });
    expect(screen.getByRole('button', { name: /Legal Person/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Name not available' })).not.toBeInTheDocument();
  }
  fireEvent.change(search, { target: { value: 'secret-id' } });
  expect(screen.getByText(english.com_ui_contacts_community_no_results)).toBeInTheDocument();
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Name not available' }));
  expect(screen.getAllByText(english.com_ui_contacts_community_not_provided)).toHaveLength(3);
  expect(screen.getByText(english.com_ui_contacts_community_no_roles)).toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
  expect(get.mock.calls.every(([url]) => !String(url).includes('sync'))).toBe(true);
});

test('loading then 404 displays no snapshot and never auto-syncs; click gives immediate progress and success', async () => {
  let rejectRead!: (error: Error) => void;
  jest.spyOn(axios, 'get').mockImplementation(
    () =>
      new Promise((_resolve, reject) => {
        rejectRead = reject;
      }),
  );
  let finish!: (value: { data: CommunityContactsSnapshot }) => void;
  const post = jest.spyOn(axios, 'post').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mount();
  expect(screen.getByText(translation.com_ui_contacts_loading)).toBeInTheDocument();
  const missing = new AxiosError('No snapshot');
  missing.response = {
    status: 404,
    data: { error_code: 'CONTACTS_COMMUNITY_NOT_FOUND' },
  } as AxiosError['response'];
  await act(async () => {
    rejectRead(missing);
  });
  await screen.findByText(english.com_ui_contacts_community_missing);
  expect(post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: english.com_ui_contacts_community_sync }));
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: english.com_ui_contacts_community_syncing }),
    ).toBeDisabled(),
  );
  expect(
    screen.getByText(english.com_ui_contacts_community_syncing, { selector: 'p' }),
  ).toHaveAttribute('role', 'status');
  await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  await act(async () => {
    finish({ data: snapshot });
  });
  await screen.findByText(english.com_ui_contacts_community_synced);
  expect(screen.queryByText(english.com_ui_contacts_community_missing)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Legal Person/ })).toBeInTheDocument();
});

test('sync failure shows an alert and does not announce success or advance source time', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: snapshot });
  jest.spyOn(axios, 'post').mockRejectedValue(new Error('SOURCE_FAILED'));
  mount();
  await screen.findByRole('button', { name: /Legal Person/ });
  fireEvent.click(screen.getByRole('button', { name: english.com_ui_contacts_community_sync }));
  expect(await screen.findByText(english.com_ui_contacts_community_sync_error)).toBeInTheDocument();
  expect(screen.queryByText(english.com_ui_contacts_community_synced)).not.toBeInTheDocument();
  expect(document.querySelector('time')).toHaveAttribute('datetime', snapshot.sourceReadAt);
});

test('local errors support retry and empty snapshots are distinct from missing snapshots', async () => {
  const get = jest.spyOn(axios, 'get').mockRejectedValue(new Error('LOCAL_FAILED'));
  mount();
  await screen.findByText(english.com_ui_contacts_community_error);
  get.mockResolvedValue({ data: { ...snapshot, items: [] } });
  fireEvent.click(screen.getByRole('button', { name: translation.com_ui_contacts_retry }));
  await screen.findByText(english.com_ui_contacts_community_empty);
  expect(screen.queryByText(english.com_ui_contacts_community_missing)).not.toBeInTheDocument();
});

test('group changes and relogin clear search and selection; logout removes contacts and disables sync', async () => {
  jest.spyOn(axios, 'get').mockResolvedValue({ data: snapshot });
  const { rerender, tree } = mount();
  await screen.findByRole('button', { name: /Legal Person/ });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'committee' } });
  fireEvent.click(screen.getByRole('button', { name: /Legal Person/ }));
  act(() => beginLeafSession('user-A'));
  await waitFor(() => expect(screen.getByRole('searchbox')).toHaveValue(''));
  expect(screen.queryByText('Legal name')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Legal Person/ }));
  rerender(tree(''));
  expect(screen.getByText(english.com_ui_contacts_community_select_group)).toBeInTheDocument();
  expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: english.com_ui_contacts_community_sync }),
  ).toBeDisabled();
  rerender(tree(snapshot.groupId));
  await screen.findByRole('button', { name: /Legal Person/ });
  act(() => lockActiveLeafSession());
  expect(screen.getByText(translation.com_ui_contacts_session_locked)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Legal Person/ })).not.toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: english.com_ui_contacts_community_sync }),
  ).toBeDisabled();
});

test('finds residents by exact unit only on request and labels the bounded result', async () => {
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => ({
    data: String(url).includes('/residents/groups/')
      ? {
          groupId: '764',
          houseId: '123',
          unitId: 'A-1',
          sourceReadAt: snapshot.sourceReadAt,
          sourceLimit: 50,
          coverage: 'bounded_source_response',
          items: [
            {
              memberId: '456',
              houseId: '123',
              name: 'Resident Example',
              phone: '0123456789',
              isOwner: true,
              isTenant: false,
            },
          ],
        }
      : snapshot,
  }));
  mount();
  await screen.findByRole('button', { name: /Legal Person/ });
  expect(get.mock.calls.every(([url]) => !String(url).includes('/residents/groups/'))).toBe(true);
  fireEvent.change(
    screen.getByRole('textbox', { name: translation.com_ui_contacts_residents_unit }),
    { target: { value: 'A-1' } },
  );
  fireEvent.click(
    screen.getByRole('button', { name: translation.com_ui_contacts_residents_search }),
  );
  expect(await screen.findByText('Resident Example')).toBeInTheDocument();
  expect(
    screen.getByText(`${translation.com_ui_contacts_residents_bounded} 50`),
  ).toBeInTheDocument();
  expect(get.mock.calls.some(([url]) => String(url).includes('unitId=A-1'))).toBe(true);
  act(() => window.dispatchEvent(new Event('focus')));
  await waitFor(() => expect(screen.queryByText('Resident Example')).not.toBeInTheDocument());
});
