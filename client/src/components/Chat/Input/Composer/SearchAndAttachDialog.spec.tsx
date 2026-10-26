import { useEffect, useRef } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SelectedReference } from '../../Selection/work';
import { WorkSelectionProvider, useWorkSelection } from '../../Selection/context';
import SearchAndAttachDialog from './SearchAndAttachDialog';

const mockContacts = jest.fn();
const mockTasks = jest.fn();
const mockAccounts = jest.fn();
const mockChats = jest.fn();
const mockLifecycle = jest.fn();

jest.mock('../../../../hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));
jest.mock('../../../../hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'user-1' } }),
}));
jest.mock('../../../../data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () => mockLifecycle(),
}));
jest.mock('../../../../data-provider/Leaf/context', () => ({
  currentContext: () => ({ room: { state: 'READY', type: 'single', groupIds: ['764'] } }),
}));
jest.mock('../../../../data-provider/Leaf/hooks', () => ({
  useLeafConversationRoom: () => ({ data: undefined, error: undefined }),
}));
jest.mock('../../../../data-provider/Leaf/communityContacts', () => ({
  useCommunityContacts: (...args: unknown[]) => mockContacts(...args),
}));
jest.mock('../../../../data-provider/Leaf/work', () => ({
  useLeafWorkTasks: (...args: unknown[]) => mockTasks(...args),
}));
jest.mock('../../../../data-provider/Leaf/whatsapp', () => ({
  useWhatsAppAccounts: (...args: unknown[]) => mockAccounts(...args),
  useWhatsAppChats: (...args: unknown[]) => mockChats(...args),
}));

function SelectionSummary() {
  const selection = useWorkSelection();
  return <output data-testid="selected-references">{JSON.stringify(selection?.references)}</output>;
}

function SeedSelection({ references }: { references?: SelectedReference[] }) {
  const selection = useWorkSelection();
  const seeded = useRef(false);
  useEffect(() => {
    if (!references?.length || seeded.current) return;
    seeded.current = true;
    references.forEach((reference) => selection?.toggle(reference));
  }, [references, selection]);
  return null;
}

function setup(seed?: SelectedReference | SelectedReference[]) {
  const onOpenChange = jest.fn();
  let references: SelectedReference[] | undefined;
  if (Array.isArray(seed)) references = seed;
  else if (seed) references = [seed];
  const view = render(
    <WorkSelectionProvider>
      <SearchAndAttachDialog open onOpenChange={onOpenChange} />
      <SeedSelection references={references} />
      <SelectionSummary />
    </WorkSelectionProvider>,
  );
  return { ...view, onOpenChange };
}

beforeEach(() => {
  mockLifecycle.mockReturnValue({
    accountId: 'leaf-account-1',
    context: { data: {}, locked: false },
  });
  mockContacts.mockReturnValue({ data: { items: [], sourceLimit: 100 }, isLoading: false });
  mockTasks.mockReturnValue({ isLoading: false, data: { tasks: [], page: { hasMore: false } } });
  mockAccounts.mockReturnValue({
    isLoading: false,
    data: {
      preferredAccountId: 'personal-1',
      accounts: [
        { id: 'personal-1', kind: 'personal', label: 'My WhatsApp' },
        { id: 'community-1', kind: 'community', label: 'Community' },
      ],
    },
  });
  mockChats.mockReturnValue({
    isLoading: false,
    data: { pages: [{ items: [{ id: '60123456789@s.whatsapp.net', title: 'Aaron' }] }] },
    hasNextPage: false,
  });
});

afterEach(() => jest.clearAllMocks());

test('searches community contacts in the active conversation group and attaches the exact source reference', async () => {
  mockContacts.mockReturnValue({
    data: {
      sourceLimit: 100,
      items: [
        {
          groupId: '764',
          leafUserId: '162088',
          legalName: 'Aaron Tan',
          email: 'aaron@example.test',
          phone: '+60123456789',
          roles: [{ name: 'Leaf Staff' }],
        },
      ],
    },
    isLoading: false,
  });
  setup();

  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'aaron' } });
  const contact = await screen.findByRole('button', { name: /Aaron Tan/ });
  expect(mockContacts).toHaveBeenCalledWith('user-1', '764');
  fireEvent.click(contact);

  expect(screen.getByTestId('selected-references')).toHaveTextContent(
    '"kind":"group_user","groupId":"764","id":162088,"sourceId":"162088"',
  );
});

test('shows loading, empty, and error states for contact search', () => {
  mockContacts.mockReturnValue({ isLoading: true });
  setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'aaron' } });
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');

  mockContacts.mockReturnValue({ data: { items: [], sourceLimit: 100 }, isLoading: false });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' }));
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_search_no_results');

  mockContacts.mockReturnValue({ error: new Error('contact read failed'), isLoading: false });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' }));
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_search_failed');
});

test('requires an explicit action before syncing a missing contact snapshot', () => {
  const startSync = jest.fn();
  mockContacts.mockReturnValue({ missing: true, isSyncing: false, startSync });
  setup();

  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'aaron' } });

  expect(screen.getByRole('status')).toHaveTextContent('com_ui_contacts_community_missing');
  expect(startSync).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_contacts_community_sync' }));
  expect(startSync).toHaveBeenCalledTimes(1);
});

test('searches captured Tasks with group provenance and preserves their capture reference', async () => {
  mockTasks.mockReturnValue({
    isLoading: false,
    data: {
      tasks: [{ capture_id: 'capture-2032', group_id: '764', task_id: 2032, name: 'Inspect lift' }],
      page: { hasMore: false, total: 1 },
    },
  });
  setup();

  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lift' } });
  fireEvent.click(await screen.findByRole('button', { name: /Inspect lift/ }));

  expect(mockTasks).toHaveBeenCalledWith('leaf-account-1', '764', 'lift', 0);
  expect(screen.getByTestId('selected-references')).toHaveTextContent(
    '"kind":"task","groupId":"764","id":2032,"sourceId":"capture-2032"',
  );
});

test('shows loading, empty, and error states for Task search', () => {
  mockTasks.mockReturnValue({ isLoading: true });
  setup();
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lift' } });
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');

  mockTasks.mockReturnValue({ isLoading: false, data: { tasks: [], page: { hasMore: false } } });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' }));
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_search_no_results');

  mockTasks.mockReturnValue({ error: new Error('Task read failed'), isLoading: false });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' }));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_search_failed');
});

test('limits WhatsApp search to personal accounts and attaches the chosen chat identity', async () => {
  const { onOpenChange } = setup();

  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Aaron' } });
  fireEvent.click(await screen.findByRole('button', { name: /Aaron/ }));

  await waitFor(() =>
    expect(mockChats).toHaveBeenCalledWith('user-1', 'personal-1', false, 'Aaron'),
  );
  expect(screen.getByTestId('selected-references')).toHaveTextContent(
    '"kind":"whatsapp_chat","accountId":"personal-1","chatId":"60123456789@s.whatsapp.net"',
  );
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test('keeps the dialog open and reports the WhatsApp recipient limit when a new chat is rejected', async () => {
  const seededChats: SelectedReference[] = Array.from({ length: 20 }, (_, index) => ({
    kind: 'whatsapp_chat',
    accountId: 'personal-1',
    chatId: `selected-${index}@s.whatsapp.net`,
    label: `Selected chat ${index + 1}`,
  }));
  mockChats.mockReturnValue({
    isLoading: false,
    data: { pages: [{ items: [{ id: 'new-chat@s.whatsapp.net', title: 'New chat' }] }] },
    hasNextPage: false,
  });
  const { onOpenChange } = setup(seededChats);

  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'New' } });
  fireEvent.click(await screen.findByRole('button', { name: /New chat/ }));

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_whatsapp_recipient_limit');
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(screen.getByTestId('selected-references')).not.toHaveTextContent('new-chat@');
  expect(onOpenChange).not.toHaveBeenCalledWith(false);
});

test('allows removing an already selected WhatsApp chat when the recipient limit is full', async () => {
  const seededChats: SelectedReference[] = [
    {
      kind: 'whatsapp_chat',
      accountId: 'personal-1',
      chatId: '60123456789@s.whatsapp.net',
      label: 'Aaron',
    },
    ...Array.from({ length: 19 }, (_, index) => ({
      kind: 'whatsapp_chat' as const,
      accountId: 'personal-1',
      chatId: `selected-${index}@s.whatsapp.net`,
      label: `Selected chat ${index + 1}`,
    })),
  ];
  const { onOpenChange } = setup(seededChats);

  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Aaron' } });
  fireEvent.click(await screen.findByRole('button', { name: /Aaron/ }));

  const references = JSON.parse(screen.getByTestId('selected-references').textContent ?? '[]');
  expect(references).toHaveLength(19);
  expect(screen.getByTestId('selected-references')).not.toHaveTextContent('60123456789@');
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test('supports selecting among personal WhatsApp accounts and excludes community accounts', async () => {
  mockAccounts.mockReturnValue({
    isLoading: false,
    data: {
      preferredAccountId: 'personal-1',
      accounts: [
        { id: 'personal-1', kind: 'personal', label: 'Personal One' },
        { id: 'personal-2', kind: 'personal', label: 'Personal Two' },
        { id: 'community-1', kind: 'community', label: 'Community' },
      ],
    },
  });
  setup();

  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Aaron' } });
  const accountPicker = screen.getByRole('combobox');
  expect(accountPicker).toHaveDisplayValue('Personal One');
  expect(screen.queryByRole('option', { name: 'Community' })).not.toBeInTheDocument();
  fireEvent.change(accountPicker, { target: { value: 'personal-2' } });
  fireEvent.click(await screen.findByRole('button', { name: /Aaron/ }));

  expect(mockChats).toHaveBeenCalledWith('user-1', 'personal-2', false, 'Aaron');
  expect(screen.getByTestId('selected-references')).toHaveTextContent(
    '"kind":"whatsapp_chat","accountId":"personal-2","chatId":"60123456789@s.whatsapp.net"',
  );
});

test('shows loading, empty, and error states for WhatsApp search', () => {
  mockAccounts.mockReturnValue({ isLoading: true });
  setup();
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Aaron' } });
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');

  mockAccounts.mockReturnValue({ isLoading: false, data: { accounts: [] } });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_search_no_results');

  mockAccounts.mockReturnValue({
    isLoading: false,
    data: { accounts: [{ id: 'personal-1', kind: 'personal', label: 'My WhatsApp' }] },
  });
  mockChats.mockReturnValue({ error: new Error('WhatsApp read failed'), isLoading: false });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_search_failed');
});

test('rejects a contact from another group without replacing the existing selection', async () => {
  mockContacts.mockReturnValue({
    data: {
      sourceLimit: 100,
      items: [
        {
          groupId: '764',
          leafUserId: '162088',
          legalName: 'Aaron Tan',
          email: null,
          phone: null,
          roles: [],
        },
      ],
    },
    isLoading: false,
  });
  setup({
    kind: 'task',
    groupId: '999',
    id: 77,
    sourceId: 'capture-existing',
    label: 'Existing task',
  });

  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'aaron' } });
  fireEvent.click(await screen.findByRole('button', { name: /Aaron Tan/ }));

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_search_scope_conflict');
  expect(screen.getByTestId('selected-references')).toHaveTextContent('"groupId":"999"');
  expect(screen.getByTestId('selected-references')).not.toHaveTextContent('162088');
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

test('moves focus and selection across search tabs with arrow keys', () => {
  setup();

  const contactsTab = screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' });
  contactsTab.focus();
  fireEvent.keyDown(contactsTab, { key: 'ArrowRight' });

  expect(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' })).toHaveFocus();
  expect(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});
