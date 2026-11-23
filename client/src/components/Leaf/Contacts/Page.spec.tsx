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
import type { LeafContext, LeafGroup } from 'librechat-data-provider';
import type { ContextType, ReactNode } from 'react';
import type {
  WhatsAppAccount,
  WhatsAppAccountsResponse,
} from '../../../../../packages/data-provider/src/whatsapp';
import type {
  WhatsAppContact,
  WhatsAppContactsPage,
} from '../../../../../packages/data-provider/src/contacts';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import translation from '~/locales/en/translation.json';
import { AuthContext } from '~/hooks/AuthContext';
import FeatureAccess from '../FeatureAccess';
import ContactsPage from './Page';

jest.mock('~/utils', () => ({ cn: jest.requireActual('~/utils/cn').default }));
jest.mock('../../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('@librechat/client', () => {
  const React = jest.requireActual('react');
  return {
    ...jest.requireActual('../../../../../packages/client/src/components/Alert'),
    ...jest.requireActual('../../../../../packages/client/src/components/Button'),
    ...jest.requireActual('../../../../../packages/client/src/components/Input'),
    ...jest.requireActual('../../../../../packages/client/src/components/Label'),
    ...jest.requireActual('../../../../../packages/client/src/components/Select'),
    ...jest.requireActual('../../../../../packages/client/src/components/Textarea'),
    Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
      open ? React.createElement('div', { role: 'dialog' }, children) : null,
    DialogContent: ({ children }: { children: ReactNode }) =>
      React.createElement('div', null, children),
    DialogTitle: ({ children }: { children: ReactNode }) =>
      React.createElement('h2', null, children),
  };
});
const mockPersonalContacts = {
  items: [] as Array<{
    id: string;
    displayName: string;
    sourceKind: 'manual' | 'business_card';
    sourceImage?: {
      mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'image/avif';
    };
    relationshipRoles: string[];
    phones: Array<{ value: string; label?: string }>;
    emails: Array<{ value: string; label?: string }>;
    addresses: Array<{ value: string; label?: string }>;
    websites: Array<{ value: string; label?: string }>;
    createdAt: string;
    updatedAt: string;
  }>,
  active: true,
  isLoading: false,
  isError: false,
  error: null as Error | null,
  isFetching: false,
  hasNextPage: false,
  isFetchingNextPage: false,
  assertCurrent: jest.fn(),
  refetch: jest.fn(),
  fetchNextPage: jest.fn(),
};
const mockCreatePersonalContact = { isLoading: false, canCreate: true, mutateAsync: jest.fn() };
const mockUpdatePersonalContact = { isLoading: false, canUpdate: true, mutateAsync: jest.fn() };
const mockDeletePersonalContact = { isLoading: false, canDelete: true, mutateAsync: jest.fn() };
const mockCheckPersonalContactDuplicates = { isLoading: false, mutateAsync: jest.fn() };
const mockPersonalContactPhoto = {
  data: undefined as Blob | undefined,
  isLoading: false,
  error: null as Error | null,
  refetch: jest.fn(),
};
jest.mock('~/data-provider/Leaf/personalContacts', () => ({
  usePersonalContacts: () => mockPersonalContacts,
  useCreatePersonalContact: () => mockCreatePersonalContact,
  useUpdatePersonalContact: () => mockUpdatePersonalContact,
  useDeletePersonalContact: () => mockDeletePersonalContact,
  useCheckPersonalContactDuplicates: () => mockCheckPersonalContactDuplicates,
  usePersonalContactSourceImage: () => mockPersonalContactPhoto,
}));
jest.mock('~/hooks/Nav/useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: jest.fn() }),
}));
function groupContext(
  groups: LeafGroup[],
  room: LeafContext['room'] = null,
): Omit<LeafContext, 'cacheKey'> {
  const now = Date.now();
  return {
    accountId: 'user-A',
    groups,
    room,
    cacheMaxAgeMs: 72 * 60 * 60 * 1000,
    sessionExpiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
    servedAt: new Date(now).toISOString(),
  };
}

function group(
  groupId: string,
  state: LeafGroup['state'],
  capturedAt = new Date().toISOString(),
): LeafGroup {
  return {
    groupId,
    name: groupId === '764' ? 'Hillcrest' : `Group ${groupId}`,
    roles: [],
    state,
    lastError: null,
    ...(state === 'SYNC_REQUIRED' || state === 'INVALID' || state === 'REVOKED'
      ? {}
      : {
          snapshot: {
            version: 'v1',
            payloadHash: 'verified-hash',
            capturedAt,
            payload: 'verified-payload',
          },
        }),
  };
}

const mockCommunityContext: {
  locked: boolean;
  isLoading: boolean;
  isError: boolean;
  error: null;
  refetch: jest.Mock;
  data: Omit<LeafContext, 'cacheKey'>;
} = {
  locked: false,
  isLoading: false,
  isError: false,
  error: null,
  refetch: jest.fn(),
  data: groupContext([group('764', 'FRESH')]),
};
jest.mock('~/data-provider/Leaf/hooks', () => ({ useLeafContext: () => mockCommunityContext }));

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

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const i18n = i18next.createInstance();
const clients = new Set<QueryClient>();
const personal: WhatsAppAccount = {
  id: 'personal/a',
  label: 'Personal account',
  kind: 'personal',
  revision: 1,
  settings: {
    mode: 'off',
    dailySummaryEnabled: false,
    voiceTranscriptionEnabled: false,
    summaryTime: '22:00',
    timeZone: 'Asia/Singapore',
  },
};
const second: WhatsAppAccount = { ...personal, id: 'second/b', label: 'Second account' };
const accounts: WhatsAppAccountsResponse = {
  accounts: [personal, second],
  preferredAccountId: personal.id,
  capabilities: { autoReply: false, dailySummary: false, mediaRetrieval: false, manualSend: false },
};
const contact: WhatsAppContact = {
  id: '60123456789@s.whatsapp.net',
  accountId: personal.id,
  source: 'whatsapp',
  scope: 'personal',
  names: { alias: 'Work supplier', full_name: 'Original full name', push_name: 'Original profile' },
  displayName: 'Work supplier',
  nameSource: 'alias',
  phone: '+60123456789',
  updatedAt: '2026-10-07T01:00:00Z',
};
const page: WhatsAppContactsPage = {
  items: [contact],
  nextCursor: null,
  sourceReadAt: '2026-10-07T02:00:00Z',
};
function Location() {
  const location = useLocation();
  return (
    <div data-testid="location">
      {location.pathname}
      {location.search}
    </div>
  );
}
function mount({
  source = 'whatsapp',
  area = 'personal',
}: {
  source?: 'saved' | 'whatsapp';
  area?: 'personal' | 'riverchat';
} = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  clients.add(client);
  const view = render(
    <AuthContext.Provider value={authContextValue()}>
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/contacts']}>
            <StrictMode>
              <FeatureAccess permissionType={PermissionTypes.LEAF_CONTACTS} leafOnly>
                <ContactsPage />
              </FeatureAccess>
            </StrictMode>
            <Location />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>
    </AuthContext.Provider>,
  );
  if (area === 'riverchat') fireEvent.click(screen.getByRole('button', { name: 'LEAF' }));
  if (source === 'whatsapp')
    fireEvent.click(
      screen.getByRole('button', {
        name: area === 'riverchat' ? 'Company WhatsApp' : 'WhatsApp',
      }),
    );
  return {
    client,
    ...view,
  };
}
function serve(data = page, authorized = accounts) {
  return jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url === '/api/auth/leaf/whatsapp/accounts') return { data: authorized };
    const parsed = new URL(String(url), 'https://local.test');
    if (parsed.pathname === '/api/auth/leaf/contacts/personal')
      return { data: { items: [], nextCursor: null } };
    if (parsed.pathname === '/api/auth/leaf/whatsapp/accounts/personal%2Fa/contacts')
      return { data };
    if (parsed.pathname === '/api/auth/leaf/whatsapp/accounts/second%2Fb/contacts')
      return {
        data: {
          ...page,
          items: [
            {
              ...contact,
              accountId: second.id,
              names: { alias: 'Second account person' },
              displayName: 'Second account person',
            },
          ],
        },
      };
    throw new Error(`UNEXPECTED_GET:${url}`);
  });
}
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
  beginLeafSession('user-A');
  mockCommunityContext.data = groupContext([group('764', 'FRESH')]);
  mockPersonalContacts.items = [];
  mockPersonalContacts.active = true;
  mockPersonalContacts.isLoading = false;
  mockPersonalContacts.isError = false;
  mockPersonalContacts.error = null;
  mockPersonalContacts.isFetching = false;
  mockPersonalContacts.hasNextPage = false;
  mockPersonalContacts.isFetchingNextPage = false;
  mockPersonalContacts.assertCurrent.mockReset();
  mockPersonalContacts.refetch.mockReset();
  mockPersonalContacts.fetchNextPage.mockReset();
  mockCreatePersonalContact.mutateAsync.mockReset();
  mockUpdatePersonalContact.mutateAsync.mockReset();
  mockDeletePersonalContact.mutateAsync.mockReset();
  mockCheckPersonalContactDuplicates.mutateAsync.mockReset();
  mockPersonalContactPhoto.data = undefined;
  mockPersonalContactPhoto.isLoading = false;
  mockPersonalContactPhoto.error = null;
  mockPersonalContactPhoto.refetch.mockReset();
  jest.spyOn(axios, 'post').mockImplementation(async (url, payload) => {
    if (String(url).includes('/avatars')) {
      const body = typeof payload === 'string' ? JSON.parse(payload) : payload;
      const ids = (body as { chatIds?: string[] } | undefined)?.chatIds ?? [];
      return {
        data: {
          items: ids.map((chatId) => ({ chatId, dataUrl: 'data:image/png;base64,AAAA' })),
        },
      };
    }
    throw new Error('NO_WRITE_ALLOWED');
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

test('selected contact scope and source buttons expose visible selected styling', () => {
  serve();
  mount({ source: 'saved' });

  const personalScope = screen.getByRole('button', { name: 'Personal' });
  const savedSource = screen.getByRole('button', { name: 'My contacts' });
  expect(personalScope).toHaveAttribute('aria-pressed', 'true');
  expect(personalScope).toHaveClass('aria-pressed:bg-accent-primary/10');
  expect(savedSource).toHaveAttribute('aria-pressed', 'true');
  expect(savedSource).toHaveClass('aria-pressed:bg-accent-primary/10');
});

test('personal contacts save only after explicit confirmation and keep source separate from relationship role', async () => {
  serve();
  const user = userEvent.setup();
  mockCheckPersonalContactDuplicates.mutateAsync.mockResolvedValue({ matches: [] });
  mockCreatePersonalContact.mutateAsync.mockResolvedValue({ id: 'new-contact' });
  mount({ source: 'saved' });

  await user.click(await screen.findByRole('button', { name: 'Add contact' }));
  await user.type(screen.getByLabelText('Name'), 'Casey Tan');
  await user.type(screen.getByLabelText('Company or organization'), 'Acme');
  await user.type(screen.getByLabelText('Phone numbers (one per line)'), '+60123456789');
  await user.type(
    screen.getByLabelText('Contact type or relationship (comma separated)'),
    'customer',
  );
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(mockCreatePersonalContact.mutateAsync).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Add contact' }));
  await user.type(screen.getByLabelText('Name'), 'Casey Tan');
  await user.type(screen.getByLabelText('Company or organization'), 'Acme');
  await user.type(screen.getByLabelText('Phone numbers (one per line)'), '+60123456789');
  await user.type(
    screen.getByLabelText('Contact type or relationship (comma separated)'),
    'customer',
  );
  const saveButton = screen.getByRole('button', { name: 'Save contact' });
  expect(saveButton).not.toBeDisabled();
  expect(saveButton).toHaveAttribute('type', 'submit');
  expect(saveButton.closest('form')).not.toBeNull();
  await user.click(saveButton);
  expect(mockPersonalContacts.assertCurrent).toHaveBeenCalled();
  await waitFor(() => expect(mockCheckPersonalContactDuplicates.mutateAsync).toHaveBeenCalled());
  await waitFor(() =>
    expect(mockCreatePersonalContact.mutateAsync).toHaveBeenCalledWith({
      displayName: 'Casey Tan',
      organization: 'Acme',
      jobTitle: undefined,
      phones: [{ value: '+60123456789' }],
      emails: [],
      addresses: [],
      websites: [],
      relationshipRoles: ['customer'],
      sourceKind: 'manual',
    }),
  );
});

test('personal contact details show its relationship and retained original business card photo', async () => {
  serve();
  mockPersonalContacts.items = [
    {
      id: 'fd6d2a73-7758-4a46-a87f-c41f7b276f83',
      displayName: 'Casey Tan',
      sourceKind: 'business_card',
      sourceImage: { mimeType: 'image/jpeg' },
      relationshipRoles: ['customer'],
      phones: [],
      emails: [],
      addresses: [],
      websites: [],
      createdAt: '2026-11-17T01:02:03.123Z',
      updatedAt: '2026-11-17T01:02:03.123Z',
    },
  ];
  mockPersonalContactPhoto.data = new Blob(['saved card photo'], { type: 'image/jpeg' });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: jest.fn(() => 'blob:business-card'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() });
  mount({ source: 'saved' });

  const row = await screen.findByRole('button', { name: /Casey Tan/ });
  fireEvent.click(row);
  await waitFor(() =>
    expect(screen.getByRole('heading', { level: 2, name: 'Casey Tan' })).toHaveFocus(),
  );
  expect(screen.getByText(/Contact type or relationship/)).toBeInTheDocument();
  expect(screen.getByText('customer')).toBeInTheDocument();
  expect(screen.getByText('Original business card')).toBeInTheDocument();
  expect(screen.getByRole('img', { name: 'Original business card' })).toHaveAttribute(
    'src',
    'blob:business-card',
  );
  fireEvent.click(screen.getByRole('button', { name: 'Back to contacts' }));
  await waitFor(() => expect(row).toHaveFocus());
});

test('personal contact card image exposes loading and retry when saved photo is unavailable', async () => {
  serve();
  mockPersonalContacts.items = [
    {
      id: 'fd6d2a73-7758-4a46-a87f-c41f7b276f83',
      displayName: 'Casey Tan',
      sourceKind: 'business_card',
      sourceImage: { mimeType: 'image/jpeg' },
      relationshipRoles: ['customer'],
      phones: [],
      emails: [],
      addresses: [],
      websites: [],
      createdAt: '2026-11-17T01:02:03.123Z',
      updatedAt: '2026-11-17T01:02:03.123Z',
    },
  ];
  mockPersonalContactPhoto.isLoading = true;
  mockPersonalContactPhoto.error = new Error('unavailable');
  mount({ source: 'saved' });

  fireEvent.click(await screen.findByRole('button', { name: /Casey Tan/ }));
  expect(await screen.findByRole('status')).toHaveTextContent('Loading the card photo');
  expect(screen.getByText('Could not load the saved card photo.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(mockPersonalContactPhoto.refetch).toHaveBeenCalled();
});

test('a possible duplicate requires confirmation and cancellation does not create another record', async () => {
  serve();
  const user = userEvent.setup();
  mockCheckPersonalContactDuplicates.mutateAsync.mockResolvedValue({
    matches: [
      { id: 'existing-contact', displayName: 'Existing contact', matchedFields: ['email'] },
    ],
  });
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
  mount({ source: 'saved' });

  await user.click(await screen.findByRole('button', { name: 'Add contact' }));
  await user.type(screen.getByLabelText('Name'), 'New contact');
  await user.type(screen.getByLabelText('Email addresses (one per line)'), 'person@example.com');
  await user.click(screen.getByRole('button', { name: 'Save contact' }));

  await waitFor(() =>
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Existing contact')),
  );
  expect(mockCreatePersonalContact.mutateAsync).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

test('shows loading on mount, actual source/phone/raw names, detail focus, back focus and exact Open WhatsApp link', async () => {
  const get = serve();
  mount();
  expect(screen.getByRole('heading', { level: 1, name: 'Contacts' })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('Loading contacts');
  const list = await screen.findByRole('list', { name: 'WhatsApp contacts' });
  const row = await within(list).findByRole('button', { name: /Work supplier/ });
  expect(row).toHaveTextContent('+60123456789');
  expect(row).toHaveTextContent('WhatsApp · Personal');
  expect(get.mock.calls.filter(([url]) => String(url).includes('/contacts?'))).toHaveLength(1);
  fireEvent.click(row);
  const detail = screen.getByRole('region', { name: 'Work supplier' });
  expect(within(detail).getByRole('heading', { level: 2 })).toHaveFocus();
  expect(detail).toHaveTextContent('Original full name');
  expect(detail).toHaveTextContent('Original profile');
  expect(detail).toHaveTextContent('Displayed name source');
  expect(detail).toHaveTextContent('Alias');
  expect(within(detail).getByText(contact.id)).toBeInTheDocument();
  expect(within(detail).getByText('Original full name').closest('dd')).toBeInTheDocument();
  fireEvent.click(within(detail).getByRole('button', { name: 'Back to contacts' }));
  await waitFor(() => expect(row).toHaveFocus());
  fireEvent.click(row);
  fireEvent.click(screen.getByRole('button', { name: 'Open WhatsApp' }));
  const path = new URL(screen.getByTestId('location').textContent!, 'https://local.test');
  expect(path.pathname).toBe('/whatsapp');
  expect(path.searchParams.get('accountId')).toBe(personal.id);
  expect(path.searchParams.get('chatId')).toBe(contact.id);
  expect(
    jest.mocked(axios.post).mock.calls.filter(([url]) => !String(url).includes('/avatars')),
  ).toHaveLength(0);
});

test.each([
  { ...contact, names: {}, displayName: undefined, nameSource: undefined },
  { ...contact, names: {}, displayName: undefined, nameSource: undefined, phone: undefined },
  {
    ...contact,
    names: { full_name: contact.id },
    displayName: undefined,
    nameSource: undefined,
  },
])(
  'phone-addressed contacts use their source number instead of a missing-name label %#',
  async (value) => {
    serve({ ...page, items: [value] });
    mount();
    const list = await screen.findByRole('list');
    const expected = value.phone ?? `+${value.id.split('@')[0]}`;
    const row = await within(list).findByRole('button', {
      name: new RegExp(expected.replace('+', '\\+')),
    });
    expect(row).not.toHaveTextContent(value.id);
    fireEvent.click(row);
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(expected);
    expect(
      within(screen.getByRole('region', { name: expected })).getAllByText(expected),
    ).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Open WhatsApp' }));
    expect(
      new URL(screen.getByTestId('location').textContent!, 'https://local.test').searchParams.get(
        'chatId',
      ),
    ).toBe(value.id);
  },
);

test('JID-valued raw alias remains as provenance and the next actual human name identifies the contact', async () => {
  serve({
    ...page,
    items: [
      {
        ...contact,
        names: { alias: contact.id, full_name: 'Actual human name' },
        displayName: 'Actual human name',
        nameSource: 'full_name',
      },
    ],
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /Actual human name/ }));
  const detail = screen.getByRole('region', { name: 'Actual human name' });
  expect(
    within(detail).getByText(contact.id, { selector: '.whitespace-pre-wrap' }),
  ).toBeInTheDocument();
  expect(within(detail).getAllByText('Full name')).toHaveLength(2);
  expect(screen.getByRole('heading', { level: 2 })).not.toHaveTextContent(contact.id);
});

test('account switch removes prior detail/cache and only reads selected authorized account', async () => {
  const user = userEvent.setup();
  const get = serve();
  const { client } = mount();
  fireEvent.click(await screen.findByRole('button', { name: /Work supplier/ }));
  expect(screen.getByRole('button', { name: 'Open WhatsApp' })).toBeInTheDocument();
  const picker = screen.getByRole('combobox', { name: 'WhatsApp account' });
  expect(picker.closest('header')).toBe(
    screen.getByRole('heading', { name: 'Contacts' }).closest('header'),
  );
  await user.click(picker);
  await user.click(await screen.findByRole('option', { name: 'Second account' }));
  expect(screen.queryByRole('button', { name: 'Open WhatsApp' })).not.toBeInTheDocument();
  expect(screen.queryByText('Original full name')).not.toBeInTheDocument();
  await screen.findByRole('button', { name: /Second account person/ });
  expect(
    client
      .getQueryCache()
      .findAll(['leaf-contacts'])
      .some((query) => query.queryKey[3] === personal.id),
  ).toBe(false);
  expect(get.mock.calls.filter(([url]) => String(url).includes('/contacts?'))).toHaveLength(2);
});

test('search gives immediate feedback and server results after debounce; Clear search reuses fresh cached head', async () => {
  const get = serve();
  mount();
  await screen.findByRole('button', { name: /Work supplier/ });
  jest.useFakeTimers();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'supplier & 60' } });
  expect(screen.getByRole('status')).toHaveTextContent('Searching contacts');
  expect(screen.queryByRole('button', { name: /Work supplier/ })).not.toBeInTheDocument();
  const contactReads = () => get.mock.calls.filter(([url]) => String(url).includes('/contacts?'));
  expect(contactReads()).toHaveLength(1);
  await act(async () => {
    await jest.advanceTimersByTimeAsync(200);
  });
  expect(contactReads()).toHaveLength(2);
  expect(
    new URL(String(contactReads()[1][0]), 'https://local.test').searchParams.get('query'),
  ).toBe('supplier & 60');
  await screen.findByRole('button', { name: /Work supplier/ });
  jest.useRealTimers();
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
  expect(screen.getByRole('searchbox')).toHaveValue('');
  expect(screen.getByRole('searchbox')).toHaveFocus();
  await screen.findByRole('button', { name: /Work supplier/ });
  expect(contactReads()).toHaveLength(2);
});

test('Load more keeps cursor pagination available beyond 100 rows and does not auto-fetch', async () => {
  const first = Array.from({ length: 100 }, (_, index) => ({
    ...contact,
    id: `${1000 + index}@s.whatsapp.net`,
    names: { alias: `Person ${index}` },
    displayName: `Person ${index}`,
  }));
  const get = serve({ ...page, items: first, nextCursor: 'next/contact' });
  mount();
  const list = await screen.findByRole('list');
  await within(list).findByRole('button', { name: /Person 99/ });
  expect(within(list).getAllByRole('button')).toHaveLength(100);
  expect(get.mock.calls.filter(([url]) => String(url).includes('/contacts?'))).toHaveLength(1);
  get.mockResolvedValueOnce({ data: page });
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  await within(list).findByRole('button', { name: /Work supplier/ });
  expect(within(list).getAllByRole('button')).toHaveLength(101);
  expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
});

test.each(['source-error', 'invalid-payload'])(
  '%s shows error/retry and never empty success',
  async (kind) => {
    const get = serve();
    get.mockImplementation(async (url) => {
      if (url === '/api/auth/leaf/whatsapp/accounts') return { data: accounts };
      if (kind === 'source-error') throw new Error('SOURCE_UNAVAILABLE');
      return { data: { ...page, items: [{ ...contact, accountId: 'unowned' }] } };
    });
    mount();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load contacts from WhatsApp',
    );
    expect(screen.queryByText(translation.com_ui_contacts_empty)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Work supplier/ })).not.toBeInTheDocument();
    get.mockResolvedValueOnce({ data: page });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('button', { name: /Work supplier/ });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  },
);

test('confirmed empty results are explicit and never display other-source contacts', async () => {
  serve({ ...page, items: [] });
  mount();
  expect(await screen.findByText(translation.com_ui_contacts_empty)).toBeInTheDocument();
  expect(screen.queryByText(/Google/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Community' })).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});

test('Community uses the active Group and reads its local snapshot without syncing PMS', async () => {
  const get = serve();
  mockCommunityContext.data = groupContext([group('764', 'FRESH')], {
    type: 'single',
    groupIds: ['764'],
    state: 'READY',
    updatedAt: new Date().toISOString(),
  });
  get.mockImplementation(async (url) => {
    if (url === '/api/auth/leaf/whatsapp/accounts') return { data: accounts };
    if (url === '/api/auth/leaf/contacts/groups/764')
      return {
        data: {
          sourceTool: 'get_users_by_group',
          groupId: '764',
          sourceReadAt: '2026-10-08T01:00:00.000Z',
          sourceLimit: 200,
          coverage: 'bounded_source_response',
          items: [
            {
              source: 'pms',
              scope: 'community',
              groupId: '764',
              leafUserId: '7',
              legalName: 'Synthetic community person',
              roles: [],
            },
          ],
        },
      };
    return { data: page };
  });
  const post = jest.spyOn(axios, 'post');
  mount();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Community' }));
  expect(screen.getByText('Hillcrest')).toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Group' })).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'WhatsApp account' })).not.toBeInTheDocument();
  expect(
    await screen.findByRole('button', { name: 'Synthetic community person' }),
  ).toBeInTheDocument();
  expect(post).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Personal' }));
  expect(screen.queryByText('Synthetic community person')).not.toBeInTheDocument();
});

test('Community uses only the active single Group and does not offer a separate Group picker', async () => {
  const user = userEvent.setup();
  serve();
  mockCommunityContext.data = groupContext(
    [
      group('764', 'FRESH'),
      group('765', 'CACHED', new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()),
      group('766', 'STALE', new Date(Date.now() - 73 * 60 * 60 * 1000).toISOString()),
      group('767', 'REVOKED'),
      group('768', 'SYNC_REQUIRED'),
    ],
    {
      type: 'single',
      groupIds: ['764'],
      state: 'READY',
      updatedAt: new Date().toISOString(),
    },
  );
  mount();
  await user.click(screen.getByRole('button', { name: 'Community' }));
  expect(screen.getByText('Hillcrest')).toBeInTheDocument();
  expect(screen.queryByText('Group 765')).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Group' })).not.toBeInTheDocument();
});

test.each([
  ['no selected Group', null],
  [
    'all-Group room',
    {
      type: 'all-group' as const,
      groupIds: ['764', '765'],
      state: 'READY' as const,
      updatedAt: new Date().toISOString(),
    },
  ],
])('Community asks for a single active Group when the room is %s', async (_name, room) => {
  const user = userEvent.setup();
  const get = serve();
  mockCommunityContext.data = groupContext([group('764', 'FRESH'), group('765', 'FRESH')], room);
  mount();
  await user.click(screen.getByRole('button', { name: 'Community' }));
  expect(
    await screen.findByText(translation.com_ui_contacts_active_group_required),
  ).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('combobox', { name: 'Group' })).not.toBeInTheDocument();
  expect(get.mock.calls.some(([url]) => String(url).includes('/contacts/groups/'))).toBe(false);
});

test('Community does not fetch when the active Group snapshot is unavailable', async () => {
  const user = userEvent.setup();
  const get = serve();
  mockCommunityContext.data = groupContext([group('764', 'STALE')], {
    type: 'single',
    groupIds: ['764'],
    state: 'STALE',
    updatedAt: new Date().toISOString(),
  });
  mount();
  await user.click(screen.getByRole('button', { name: 'Community' }));
  expect(
    await screen.findByText(translation.com_ui_contacts_active_group_unavailable),
  ).toHaveAttribute('role', 'status');
  expect(get.mock.calls.some(([url]) => String(url).includes('/contacts/groups/'))).toBe(false);
});

test.each(['REVOKED', 'STALE', 'SYNC_REQUIRED'] as const)(
  'Community does not fetch with a fresh snapshot when the active room is %s',
  async (roomState) => {
    const user = userEvent.setup();
    const get = serve();
    mockCommunityContext.data = groupContext([group('764', 'FRESH')], {
      type: 'single',
      groupIds: ['764'],
      state: roomState,
      updatedAt: new Date().toISOString(),
    });
    mount();
    await user.click(screen.getByRole('button', { name: 'Community' }));
    expect(
      await screen.findByText(translation.com_ui_contacts_active_group_unavailable),
    ).toHaveAttribute('role', 'status');
    expect(get.mock.calls.some(([url]) => String(url).includes('/contacts/groups/'))).toBe(false);
  },
);

test.each(['none', 'choose', 'accounts-error', 'locked'])(
  'account state %s has visible feedback and no contact read',
  async (kind) => {
    const authorized = {
      ...accounts,
      preferredAccountId: undefined,
      accounts: kind === 'none' ? [] : accounts.accounts,
    };
    const get = serve(page, authorized);
    if (kind === 'accounts-error') get.mockRejectedValue(new Error('ACCOUNTS_UNAVAILABLE'));
    if (kind === 'locked') lockActiveLeafSession();
    mount();
    if (kind === 'none') await screen.findByText(translation.com_ui_contacts_no_account);
    if (kind === 'choose') await screen.findByRole('status', { name: '' });
    if (kind === 'accounts-error') await screen.findByRole('alert');
    if (kind === 'locked')
      expect(screen.getByRole('alert')).toHaveTextContent(
        translation.com_ui_contacts_session_locked,
      );
    await waitFor(() =>
      expect(screen.queryByText(translation.com_ui_contacts_loading)).not.toBeInTheDocument(),
    );
    expect(get.mock.calls.filter(([url]) => String(url).includes('/contacts?'))).toHaveLength(0);
  },
);

test('logout hides list/detail immediately and cannot reuse contacts on a fresh generation', async () => {
  const get = serve();
  const { client } = mount();
  fireEvent.click(await screen.findByRole('button', { name: /Work supplier/ }));
  act(() => lockActiveLeafSession());
  expect(screen.getByRole('alert')).toHaveTextContent(translation.com_ui_contacts_session_locked);
  expect(screen.queryByRole('button', { name: 'Open WhatsApp' })).not.toBeInTheDocument();
  expect(client.getQueryCache().findAll(['leaf-contacts'])).toHaveLength(0);
  act(() => beginLeafSession('user-A'));
  await screen.findByRole('button', { name: /Work supplier/ });
  expect(get.mock.calls.filter(([url]) => String(url).includes('/contacts?'))).toHaveLength(2);
});

test('loads the assigned private number when several accounts have no preferred account', async () => {
  const assignedPrivate: WhatsAppAccount = { ...personal, assignedToCurrentUser: true };
  const get = serve(page, {
    ...accounts,
    accounts: [second, assignedPrivate],
    preferredAccountId: undefined,
  });
  mount();

  expect(await screen.findByRole('button', { name: /Work supplier/ })).toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'WhatsApp account' })).toHaveTextContent(
    personal.label,
  );
  expect(
    get.mock.calls.filter(([url]) => String(url).includes('/contacts?')).map(([url]) => url),
  ).toEqual([expect.stringContaining('/accounts/personal%2Fa/contacts?')]);
});

test('company contacts keep the exact chat when one contact belongs to two chats', async () => {
  const company: WhatsAppAccount = {
    ...personal,
    id: 'company/a',
    label: 'Company line',
    kind: 'company',
    phoneNumber: '+60123456789',
    assignedToCurrentUser: true,
    receivingEnabled: false,
    revision: 0,
  };
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url === '/api/auth/leaf/whatsapp/accounts') {
      return { data: { ...accounts, accounts: [company], preferredAccountId: company.id } };
    }
    const parsed = new URL(String(url), 'https://local.test');
    if (parsed.pathname === '/api/auth/leaf/whatsapp/accounts/company%2Fa/contacts') {
      return {
        data: {
          items: ['first@g.us', 'second@g.us'].map((chatId) => ({
            chatId,
            contactId: 'shared@s.whatsapp.net',
            observedName: 'Shared person',
            firstSeenAt: '2026-10-07T01:00:00Z',
            lastSeenAt: '2026-10-07T02:00:00Z',
            lastSourceMessageId: 'message-1',
          })),
          nextCursor: null,
        },
      };
    }
    throw new Error(`UNEXPECTED_GET:${url}`);
  });
  mount({ area: 'riverchat' });
  const rows = await screen.findAllByRole('button', { name: /Shared person/ });
  expect(rows).toHaveLength(2);
  fireEvent.click(rows[1]);
  expect(screen.getByTestId('location')).toHaveTextContent(
    '/whatsapp?accountId=company%2Fa&chatId=second%40g.us',
  );
  expect(
    get.mock.calls.some(([url]) => String(url).includes('/contacts/shared%40s.whatsapp.net/chat')),
  ).toBe(false);
});

test('personal contacts stay visible when an unrelated company account is removed', async () => {
  const company: WhatsAppAccount = {
    ...personal,
    id: 'company/a',
    label: 'Company line',
    kind: 'company',
    phoneNumber: '+60123456789',
    assignedToCurrentUser: true,
    receivingEnabled: false,
    revision: 0,
  };
  let available: WhatsAppAccount[] = [personal, company];
  let preferredAccountId = personal.id;
  const get = jest.spyOn(axios, 'get').mockImplementation(async (url) => {
    if (url === '/api/auth/leaf/whatsapp/accounts') {
      return { data: { ...accounts, accounts: available, preferredAccountId } };
    }
    const parsed = new URL(String(url), 'https://local.test');
    if (parsed.pathname === '/api/auth/leaf/whatsapp/accounts/personal%2Fa/contacts') {
      return { data: page };
    }
    if (parsed.pathname === '/api/auth/leaf/whatsapp/accounts/company%2Fa/contacts') {
      return { data: { items: [], nextCursor: null } };
    }
    throw new Error(`UNEXPECTED_GET:${url}`);
  });
  const { client } = mount();
  expect(await screen.findByRole('button', { name: /Work supplier/ })).toBeInTheDocument();
  const companyReads = () =>
    get.mock.calls.filter(([url]) => String(url).includes('/accounts/company%2Fa/contacts'));
  const readsBeforeRevocation = companyReads().length;
  available = [personal];
  preferredAccountId = personal.id;
  const accountsQuery = client
    .getQueryCache()
    .findAll()
    .find((query) => query.queryKey.at(-1) === 'accounts');
  expect(accountsQuery).toBeDefined();
  await act(async () => {
    await client.invalidateQueries(accountsQuery?.queryKey, { exact: true });
  });
  expect(await screen.findByRole('button', { name: /Work supplier/ })).toBeInTheDocument();
  expect(companyReads()).toHaveLength(readsBeforeRevocation);
});
