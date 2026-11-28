import { useEffect, useRef } from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SelectedReference } from '../../Selection/work';
import { WorkSelectionProvider, useWorkSelection } from '../../Selection/context';
import SearchAndAttachDialog from './SearchAndAttachDialog';

const mockContacts = jest.fn();
const mockResidents = jest.fn();
const mockTasks = jest.fn();
const mockOrders = jest.fn();
const mockAccounts = jest.fn();
const mockChats = jest.fn();
const mockWhatsAppContacts = jest.fn();
const mockWhatsAppCompanyContacts = jest.fn();
const mockLifecycle = jest.fn();
const mockAuth = jest.fn();

jest.mock('../../../../hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));
jest.mock('../../../../hooks/AuthContext', () => ({
  useAuthContext: () => mockAuth(),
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
jest.mock('../../../../data-provider/Leaf/communityResidents', () => ({
  useCommunityResidents: (...args: unknown[]) => mockResidents(...args),
}));
jest.mock('../../../../data-provider/Leaf/system', () => ({
  useLeafSystemWorkTasks: (...args: unknown[]) => mockTasks(...args),
}));
jest.mock('../../../../data-provider/Leaf/workorders', () => ({
  useWorkOrderSearch: (...args: unknown[]) => mockOrders(...args),
}));
jest.mock('../../../../data-provider/Leaf/session', () => ({
  ...jest.requireActual('../../../../data-provider/Leaf/session'),
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => true,
}));
jest.mock('../../../../data-provider/Leaf/whatsapp', () => ({
  useWhatsAppAccounts: (...args: unknown[]) => mockAccounts(...args),
  useWhatsAppChats: (...args: unknown[]) => mockChats(...args),
}));
jest.mock('../../../../data-provider/Leaf/contacts', () => ({
  useWhatsAppContacts: (...args: unknown[]) => mockWhatsAppContacts(...args),
}));
jest.mock('../../../../data-provider/Leaf/companyContacts', () => ({
  useWhatsAppCompanyContacts: (...args: unknown[]) => mockWhatsAppCompanyContacts(...args),
}));
jest.mock('./EmailSearch', () => ({
  __esModule: true,
  default: ({ query }: { query: string }) => <output data-testid="email-query">{query}</output>,
}));

jest.mock('./SearchSourcePreview', () => ({
  __esModule: true,
  default: ({
    reference,
    onClose,
    onOpenSource,
  }: {
    reference: SelectedReference;
    onClose: () => void;
    onOpenSource: () => void;
  }) => (
    <>
      <button type="button" data-testid="source-preview" onClick={onClose}>
        {reference.kind}
      </button>
      <button type="button" onClick={onOpenSource}>
        {'Open source'}
      </button>
    </>
  ),
}));

jest.mock('./FilexFilePicker', () => ({
  __esModule: true,
  default: ({ onSelect }: { onSelect: (text: string) => void }) => (
    <button type="button" onClick={() => onSelect('[report.pdf](</files/open?projectId=764>)')}>
      {'Select FileX file'}
    </button>
  ),
}));

function LocationSummary() {
  const { pathname, search } = useLocation();
  return (
    <output data-testid="location">
      {pathname}
      {search}
    </output>
  );
}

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
  const onReferencesSelected = jest.fn();
  const onTextSelected = jest.fn();
  let references: SelectedReference[] | undefined;
  if (Array.isArray(seed)) references = seed;
  else if (seed) references = [seed];
  const view = render(
    <MemoryRouter>
      <WorkSelectionProvider>
        <SearchAndAttachDialog
          open
          onOpenChange={onOpenChange}
          onReferencesSelected={onReferencesSelected}
          onTextSelected={onTextSelected}
        />
        <SeedSelection references={references} />
        <SelectionSummary />
        <LocationSummary />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  return { ...view, onOpenChange, onReferencesSelected, onTextSelected };
}

it('inserts a selected FileX link into the composer and closes the picker', () => {
  const { onOpenChange, onTextSelected, onReferencesSelected } = setup();
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_filex_files' }));
  fireEvent.click(screen.getByRole('button', { name: 'Select FileX file' }));

  expect(onTextSelected).toHaveBeenCalledWith('[report.pdf](</files/open?projectId=764>)');
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(onReferencesSelected).not.toHaveBeenCalled();
});

it('offers a more-categories control only while tabs extend beyond the visible area', () => {
  setup();
  const tabs = screen.getByRole('tablist');
  Object.defineProperty(tabs, 'clientWidth', { configurable: true, value: 200 });
  Object.defineProperty(tabs, 'scrollWidth', { configurable: true, value: 400 });
  Object.defineProperty(tabs, 'scrollLeft', { configurable: true, writable: true, value: 0 });
  const scrollBy = jest.fn();
  Object.defineProperty(tabs, 'scrollBy', { configurable: true, value: scrollBy });

  fireEvent.scroll(tabs);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_search_more_categories' }));
  expect(scrollBy).toHaveBeenCalledWith({ left: 180 });

  tabs.scrollLeft = 200;
  fireEvent.scroll(tabs);
  expect(screen.queryByRole('button', { name: 'com_ui_leaf_search_more_categories' })).toBeNull();
});

beforeEach(() => {
  mockAuth.mockReturnValue({ user: { id: 'user-1' } });
  mockLifecycle.mockReturnValue({
    accountId: 'leaf-account-1',
    context: { data: {}, locked: false },
  });
  mockContacts.mockReturnValue({ data: { items: [], sourceLimit: 100 }, isLoading: false });
  mockResidents.mockReturnValue({
    search: jest.fn(),
    isSearching: false,
    data: undefined,
    error: null,
  });
  mockTasks.mockReturnValue({ isLoading: false, data: { tasks: [], page: { hasMore: false } } });
  mockOrders.mockReturnValue({ isLoading: false, data: { orders: [], page: { hasMore: false } } });
  mockAccounts.mockReturnValue({
    isLoading: false,
    data: {
      preferredAccountId: 'personal-1',
      accounts: [{ id: 'personal-1', kind: 'personal', label: 'My WhatsApp' }],
    },
  });
  mockChats.mockReturnValue({
    isLoading: false,
    data: { pages: [{ items: [{ id: '60123456789@s.whatsapp.net', title: 'Aaron' }] }] },
    hasNextPage: false,
  });
  mockWhatsAppContacts.mockReturnValue({
    isLoading: false,
    isSearchPending: false,
    data: { pages: [{ items: [] }] },
    hasNextPage: false,
  });
  mockWhatsAppCompanyContacts.mockReturnValue({
    isLoading: false,
    isSearchPending: false,
    data: { pages: [{ items: [] }] },
    hasNextPage: false,
  });
});

afterEach(() => jest.clearAllMocks());

test('finds and selects a community resident by exact unit', async () => {
  const search = jest.fn();
  mockResidents.mockReturnValue({
    search,
    isSearching: false,
    error: null,
    data: {
      groupId: '764',
      houseId: '120',
      unitId: 'A-101',
      sourceReadAt: '2026-11-19T00:00:00.000Z',
      sourceLimit: 50,
      coverage: 'bounded_source_response',
      items: [
        {
          memberId: '51',
          houseId: '120',
          name: 'Alice Lim',
          phone: '0123456789',
          isOwner: true,
          isTenant: false,
        },
      ],
    },
  });
  const { onReferencesSelected } = setup();

  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_contacts_residents_unit' }), {
    target: { value: 'A-101' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_contacts_residents_search' }));

  expect(search).toHaveBeenCalledWith('A-101');
  fireEvent.click(await screen.findByText('Alice Lim'));
  expect(onReferencesSelected).toHaveBeenCalledWith([
    expect.objectContaining({
      kind: 'resident',
      groupId: '764',
      id: 51,
      houseId: 120,
      sourceId: '51',
      label: 'Alice Lim · A-101 · com_ui_contacts_residents_owner',
    }),
  ]);
});

test('selects a work order from the authorized group search', async () => {
  mockOrders.mockReturnValue({
    isLoading: false,
    data: {
      orders: [{ id: 1201, groupId: '764', title: 'Door repair', status: 'pending' }],
      page: { hasMore: false, snapshotToken: 'a'.repeat(64) },
    },
  });
  const { onReferencesSelected } = setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Door' } });
  fireEvent.click(await screen.findByText('Door repair'));
  expect(screen.getByTestId('selected-references')).toHaveTextContent('system:work_order:1201');
  expect(onReferencesSelected).toHaveBeenCalledWith([
    expect.objectContaining({ kind: 'work_order', id: 1201, label: 'Door repair' }),
  ]);
});

test('passes the snapshot token to the next page and restarts after a changed snapshot', async () => {
  const token = 'a'.repeat(64);
  mockOrders.mockImplementation((_user, _group, _query, offset) =>
    offset === 0
      ? {
          isLoading: false,
          data: {
            orders: [{ id: 1201, groupId: '764', title: 'Door repair', status: 'pending' }],
            page: { hasMore: true, snapshotToken: token },
          },
        }
      : {
          isLoading: false,
          error: {
            isAxiosError: true,
            response: { status: 409, data: { error_code: 'WORK_ORDER_SEARCH_SNAPSHOT_CHANGED' } },
          },
        },
  );
  setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Door' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_select Door repair' }));
  expect(screen.getByRole('button', { name: /com_ui_add/ })).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_next' }));
  expect(await screen.findByText('com_ui_leaf_work_order_search_changed')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /com_ui_add/ })).toBeNull();
  expect(mockOrders).toHaveBeenCalledWith('leaf-account-1', '764', 'Door', 25, token, 'all');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_order_search_restart' }));
  expect(mockOrders).toHaveBeenLastCalledWith('leaf-account-1', '764', 'Door', 0, undefined, 'all');
});

test('opens a work order preview and returns to the same search', async () => {
  mockOrders.mockReturnValue({
    isLoading: false,
    data: {
      orders: [{ id: 1201, groupId: '764', title: 'Door repair', status: 'pending' }],
      sourceCompleteness: 'complete',
      page: { hasMore: false, snapshotToken: 'a'.repeat(64) },
    },
  });
  setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Door' } });
  fireEvent.click(
    await screen.findByRole('button', { name: 'com_ui_leaf_search_preview_source: Door repair' }),
  );
  expect(screen.getByTestId('source-preview')).toHaveTextContent('work_order');
  fireEvent.click(screen.getByTestId('source-preview'));
  expect(screen.getByRole('searchbox')).toHaveValue('Door');
});

test('keeps the work order page and snapshot when returning from preview', async () => {
  const token = 'b'.repeat(64);
  mockOrders.mockImplementation((_user, _group, _query, offset) => ({
    isLoading: false,
    data: {
      orders: [
        {
          id: offset === 0 ? 1201 : 1202,
          groupId: '764',
          title: offset === 0 ? 'Door repair' : 'Door replacement',
          status: 'pending',
        },
      ],
      sourceCompleteness: 'complete',
      page: { hasMore: offset === 0, snapshotToken: token },
    },
  }));
  setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Door' } });
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_next' }));
  fireEvent.click(
    await screen.findByRole('button', {
      name: 'com_ui_leaf_search_preview_source: Door replacement',
    }),
  );
  fireEvent.click(screen.getByTestId('source-preview'));
  expect(await screen.findByText('Door replacement')).toBeInTheDocument();
  expect(mockOrders).toHaveBeenLastCalledWith('leaf-account-1', '764', 'Door', 25, token, 'all');
});

test('clears pending references when the LEAF session is locked', async () => {
  mockOrders.mockReturnValue({
    isLoading: false,
    data: {
      orders: [{ id: 1201, groupId: '764', title: 'Door repair' }],
      page: { hasMore: false },
    },
  });
  const { onReferencesSelected } = setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Door' } });
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_select Door repair' }));
  expect(screen.getByRole('button', { name: /com_ui_add/ })).toBeInTheDocument();
  fireEvent(window, new Event('leaf:lock'));
  expect(screen.queryByRole('button', { name: /com_ui_add/ })).toBeNull();
  expect(screen.getByTestId('selected-references')).not.toHaveTextContent('system:work_order:1201');
  expect(onReferencesSelected).not.toHaveBeenCalled();
});

test('passes checked results to the draft together only after confirmation', async () => {
  mockOrders.mockReturnValue({
    isLoading: false,
    data: {
      orders: [
        { id: 1201, groupId: '764', title: 'Door repair' },
        { id: 1202, groupId: '764', title: 'Door replacement' },
      ],
      page: { hasMore: false },
    },
  });
  const { onReferencesSelected } = setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Door' } });
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_select Door repair' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_select Door replacement' }));
  expect(onReferencesSelected).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_add (2)' }));
  expect(onReferencesSelected).toHaveBeenCalledTimes(1);
  expect(onReferencesSelected).toHaveBeenCalledWith([
    expect.objectContaining({ id: 1201 }),
    expect.objectContaining({ id: 1202 }),
  ]);
});

test('keeps the task page when returning from preview', async () => {
  mockTasks.mockImplementation((_user, _group, _query, offset) => ({
    isLoading: false,
    data: {
      tasks: [
        {
          group_id: '764',
          task_id: offset + 1,
          name: offset ? 'Second task' : 'First task',
        },
      ],
      page: { hasMore: offset === 0 },
    },
  }));
  setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'task' } });
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_next' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'com_ui_leaf_search_preview_source: Second task' }),
  );
  fireEvent.click(screen.getByTestId('source-preview'));
  expect(await screen.findByText('Second task')).toBeInTheDocument();
  expect(mockTasks).toHaveBeenLastCalledWith('leaf-account-1', '764', 'task', 25, undefined, 'all');
});

test('can return from an empty task page after results shrink', async () => {
  mockTasks.mockImplementation((_user, _group, _query, offset) => ({
    isLoading: false,
    data: {
      tasks: offset ? [] : [{ group_id: '764', task_id: 1, name: 'First task' }],
      page: { hasMore: offset === 0 },
    },
  }));
  setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'task' } });
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_next' }));
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_previous' }));
  expect(await screen.findByText('First task')).toBeInTheDocument();
  expect(mockTasks).toHaveBeenLastCalledWith('leaf-account-1', '764', 'task', 0, undefined, 'all');
});

test('searches a single-digit work order ID', async () => {
  mockOrders.mockReturnValue({
    isLoading: false,
    data: {
      orders: [{ id: 1, groupId: '764', title: 'Door repair', status: 'pending' }],
      sourceCompleteness: 'complete',
      page: { hasMore: false, snapshotToken: 'a'.repeat(64) },
    },
  });
  setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '1' } });
  expect(await screen.findByText('Door repair')).toBeInTheDocument();
  expect(mockOrders).toHaveBeenLastCalledWith('leaf-account-1', '764', '1', 0, undefined, 'all');
});

test('reports incomplete captured work orders when there are no matches', async () => {
  mockOrders.mockReturnValue({
    isLoading: false,
    data: { orders: [], sourceCompleteness: 'not_established', page: { hasMore: false } },
  });
  setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Door' } });
  expect(await screen.findByText('com_ui_leaf_work_order_search_incomplete')).toBeInTheDocument();
});

test.each([
  ['Aaron Tan', 'aaron'],
  ['林小明', '林'],
  ['賴珍慧', '賴'],
  ['Ａａｒｏｎ Tan', 'Aaron'],
  ['Aaron Tan', 'Ａａｒｏｎ'],
  ['Aaron Tan', '60123456789'],
  ['Aaron Tan', '+60 (12) 345-6789'],
  ['Aaron Tan', '６０１２３４５６７８９'],
])('finds contact %s by %s and attaches its exact group reference', async (legalName, query) => {
  mockContacts.mockReturnValue({
    data: {
      sourceLimit: 100,
      items: [
        {
          groupId: '764',
          leafUserId: '162088',
          legalName,
          email: 'aaron@example.test',
          phone: '+60 (12) 345-6789',
          roles: [{ name: 'Leaf Staff' }],
        },
      ],
    },
    isLoading: false,
  });
  setup();

  fireEvent.change(screen.getByRole('searchbox'), { target: { value: query } });
  const contact = await screen.findByText(legalName);
  expect(mockContacts).toHaveBeenCalledWith('user-1', '764');
  fireEvent.click(contact);

  expect(screen.getByTestId('selected-references')).toHaveTextContent(
    '"kind":"group_user","groupId":"764","id":162088,"sourceId":"162088"',
  );
});

test('shows loading, empty, and retryable error states for contact search', () => {
  const retry = jest.fn();
  mockContacts.mockReturnValue({ isLoading: true });
  setup();
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'aaron' } });
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');

  mockContacts.mockReturnValue({ data: { items: [], sourceLimit: 100 }, isLoading: false });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' }));
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_leaf_search_no_results');
  expect(screen.getByText('com_ui_contacts_community_bounded 100')).toBeVisible();

  mockContacts.mockReturnValue({
    error: new Error('contact read failed'),
    isLoading: false,
    retry,
  });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' }));
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_search_failed');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(retry).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('searchbox')).toHaveValue('aaron');
});

test('requires an explicit action before syncing a missing contact snapshot', () => {
  const startSync = jest.fn();
  mockContacts.mockReturnValue({ missing: true, isSyncing: false, startSync });
  setup();
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));

  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'aaron' } });

  expect(screen.getByRole('status')).toHaveTextContent('com_ui_contacts_community_missing');
  expect(startSync).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_contacts_community_sync' }));
  expect(startSync).toHaveBeenCalledTimes(1);
});

test('searches shared Group Tasks and attaches their system reference', async () => {
  mockTasks.mockReturnValue({
    isLoading: false,
    data: {
      tasks: [{ group_id: '764', task_id: 2032, name: 'Inspect lift' }],
      page: { hasMore: false, total: 1 },
    },
  });
  setup();

  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lift' } });
  fireEvent.click(await screen.findByText('Inspect lift'));

  expect(mockTasks).toHaveBeenCalledWith('leaf-account-1', '764', 'lift', 0, undefined, 'all');
  expect(screen.getByTestId('selected-references')).toHaveTextContent(
    '"kind":"task","groupId":"764","id":2032,"sourceId":"system:task:2032","scope":"authorized_group_system_captures"',
  );
});

test('shows loading, empty, and error states for Task search', () => {
  mockTasks.mockReturnValue({ isLoading: true });
  setup();
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'lift' } });
  expect(screen.getByText('com_ui_loading')).toHaveAttribute('role', 'status');

  mockTasks.mockReturnValue({ isLoading: false, data: { tasks: [], page: { hasMore: false } } });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' }));
  expect(screen.getAllByText('com_ui_leaf_search_no_results').length).toBeGreaterThan(0);

  mockTasks.mockReturnValue({ error: new Error('Task read failed'), isLoading: false });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' }));
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' }));
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_search_failed');
});

test('limits WhatsApp search to personal accounts and attaches the chosen chat identity', async () => {
  const { onOpenChange } = setup();

  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Aaron' } });
  fireEvent.click(await screen.findByText('Aaron'));

  await waitFor(() =>
    expect(mockChats).toHaveBeenCalledWith('user-1', 'personal-1', false, 'Aaron'),
  );
  expect(screen.getByTestId('selected-references')).toHaveTextContent(
    '"kind":"whatsapp_chat","accountId":"personal-1","chatId":"60123456789@s.whatsapp.net"',
  );
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test('previews a WhatsApp search result without attaching it and opens its exact source', async () => {
  setup();
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Aaron' } });
  const preview = await screen.findByRole('button', {
    name: 'com_ui_leaf_search_preview_source: Aaron',
  });
  const results = screen.getByRole('tabpanel');
  results.scrollTop = 40;
  fireEvent.click(preview);
  expect(screen.getByTestId('source-preview')).toHaveTextContent('whatsapp_chat');
  expect(screen.getByTestId('selected-references')).toHaveTextContent('[]');
  expect(results).toBeInTheDocument();
  expect(results).not.toBeVisible();
  fireEvent.click(screen.getByTestId('source-preview'));
  expect(screen.getByRole('searchbox')).toHaveValue('Aaron');
  expect(screen.getByRole('tabpanel')).toBe(results);
  expect(results.scrollTop).toBe(40);
  const restoredPreview = await screen.findByRole('button', {
    name: 'com_ui_leaf_search_preview_source: Aaron',
  });
  await waitFor(() => expect(restoredPreview).toHaveFocus());
  fireEvent.click(restoredPreview);
  fireEvent.click(screen.getByRole('button', { name: 'Open source' }));
  expect(screen.getByTestId('location')).toHaveTextContent(
    '/whatsapp?accountId=personal-1&chatId=60123456789%40s.whatsapp.net&source=chat',
  );
});

test('finds and attaches a personal WhatsApp contact when chat-title search has no match', async () => {
  mockChats.mockReturnValue({
    isLoading: false,
    isSearchPending: false,
    data: { pages: [{ items: [] }] },
    hasNextPage: false,
  });
  mockWhatsAppContacts.mockReturnValue({
    isLoading: false,
    isSearchPending: false,
    data: {
      pages: [
        {
          items: [
            {
              id: '60123456789@s.whatsapp.net',
              displayName: 'Lai Chen Fei',
              phone: '60123456789',
            },
          ],
        },
      ],
    },
    hasNextPage: false,
  });
  setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Lai' } });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  fireEvent.click(await screen.findByText('Lai Chen Fei'));

  expect(mockWhatsAppContacts).toHaveBeenCalledWith('user-1', 'personal-1', 'Lai');
  expect(screen.getByTestId('selected-references')).toHaveTextContent(
    '"kind":"whatsapp_chat","accountId":"personal-1","chatId":"60123456789@s.whatsapp.net","label":"Lai Chen Fei"',
  );
});

test('searches all server-authorized WhatsApp accounts, including admin-readable company lines', async () => {
  mockAccounts.mockReturnValue({
    isLoading: false,
    data: {
      preferredAccountId: 'company-assigned',
      accounts: [
        { id: 'personal-1', kind: 'personal', label: 'My WhatsApp' },
        {
          id: 'company-assigned',
          kind: 'company',
          label: 'LEAF Support',
          assignedToCurrentUser: true,
        },
        {
          id: 'company-admin-read',
          kind: 'company',
          label: 'Admin-readable line',
          assignedToCurrentUser: false,
        },
        { id: 'community-1', kind: 'community', label: 'Community' },
      ],
    },
  });
  setup();

  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '93' } });

  await waitFor(() =>
    expect(mockChats).toHaveBeenCalledWith('user-1', 'company-assigned', false, '93'),
  );
  expect(screen.getByRole('combobox')).toHaveDisplayValue('com_ui_leaf_search_all_accounts');
  expect(screen.getByRole('option', { name: 'Admin-readable line' })).toBeInTheDocument();
  expect(screen.queryByRole('option', { name: 'Community' })).not.toBeInTheDocument();
  expect(mockChats).toHaveBeenCalledWith('user-1', 'company-admin-read', false, '93');
  expect(mockWhatsAppCompanyContacts).toHaveBeenCalledWith('user-1', 'company-admin-read', '93');
});

test('keeps company WhatsApp member matches distinct from direct conversations', async () => {
  mockAccounts.mockReturnValue({
    isLoading: false,
    data: {
      preferredAccountId: 'company-admin-read',
      accounts: [
        {
          id: 'company-admin-read',
          kind: 'company',
          label: 'Management line',
          assignedToCurrentUser: false,
        },
      ],
    },
  });
  mockChats.mockReturnValue({
    isLoading: false,
    isSearchPending: false,
    data: { pages: [{ items: [] }] },
    hasNextPage: false,
  });
  mockWhatsAppCompanyContacts.mockReturnValue({
    isLoading: false,
    isSearchPending: false,
    data: {
      pages: [
        {
          items: ['60123456789@s.whatsapp.net', 'titled-room@g.us', 'untitled-room@g.us'].map(
            (chatId) => ({
              chatId,
              ...(chatId === 'titled-room@g.us' ? { chatTitle: 'Facilities team' } : {}),
              contactId: '60123456789@s.whatsapp.net',
              observedName: '陳怡君',
              firstSeenAt: '2026-11-03T00:00:00.000Z',
              lastSeenAt: '2026-11-03T00:00:00.000Z',
              lastSourceMessageId: 'message-1',
            }),
          ),
        },
      ],
    },
    hasNextPage: false,
  });
  setup();

  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '陳怡君' } });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  expect(screen.getAllByText('陳怡君')).toHaveLength(1);
  fireEvent.click(screen.getByText('陳怡君'));
  fireEvent.click(screen.getByText('Facilities team'));
  fireEvent.click(
    screen.getByRole('button', {
      name: 'com_ui_leaf_search_whatsapp · com_ui_group',
    }),
  );

  expect(mockWhatsAppCompanyContacts).toHaveBeenCalledWith(
    'user-1',
    'company-admin-read',
    '陳怡君',
  );
  expect(screen.getByTestId('selected-references')).toHaveTextContent(
    '"kind":"whatsapp_chat","accountId":"company-admin-read","chatId":"60123456789@s.whatsapp.net","label":"陳怡君"',
  );
  expect(screen.getByTestId('selected-references')).toHaveTextContent(
    '"chatId":"titled-room@g.us","label":"Facilities team"',
  );
  expect(screen.getByTestId('selected-references')).toHaveTextContent(
    '"chatId":"untitled-room@g.us","label":"com_ui_leaf_search_whatsapp · com_ui_group"',
  );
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
  fireEvent.click(await screen.findByText('New chat'));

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
  fireEvent.click(await screen.findByText('Aaron'));

  const references = JSON.parse(screen.getByTestId('selected-references').textContent ?? '[]');
  expect(references).toHaveLength(19);
  expect(screen.getByTestId('selected-references')).not.toHaveTextContent('60123456789@');
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

test('supports selecting among all authorized WhatsApp accounts', async () => {
  mockAccounts.mockReturnValue({
    isLoading: false,
    data: {
      preferredAccountId: 'personal-1',
      accounts: [
        { id: 'personal-1', kind: 'personal', label: 'Personal One' },
        { id: 'personal-2', kind: 'personal', label: 'Personal Two' },
        { id: 'company-1', kind: 'company', label: 'Company' },
      ],
    },
  });
  setup();

  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Aaron' } });
  const accountPicker = screen.getByRole('combobox');
  expect(accountPicker).toHaveDisplayValue('com_ui_leaf_search_all_accounts');
  expect(screen.getByRole('option', { name: 'Personal One' })).toBeInTheDocument();
  expect(screen.getByRole('option', { name: 'Company' })).toBeInTheDocument();
  fireEvent.change(accountPicker, { target: { value: 'personal-2' } });
  fireEvent.click(await screen.findByText('Aaron'));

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
  fireEvent.click(await screen.findByText('Aaron Tan'));

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_search_scope_conflict');
  expect(screen.getByTestId('selected-references')).toHaveTextContent('"groupId":"999"');
  expect(screen.getByTestId('selected-references')).not.toHaveTextContent('162088');
  expect(screen.getByRole('dialog')).toBeInTheDocument();
});

test('moves focus and selection across search tabs with arrow keys', () => {
  setup();

  const contactsTab = screen.getByRole('tab', { name: 'com_ui_leaf_search_contacts' });
  fireEvent.click(contactsTab);
  contactsTab.focus();
  fireEvent.keyDown(contactsTab, { key: 'ArrowRight' });

  expect(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' })).toHaveFocus();
  expect(screen.getByRole('tab', { name: 'com_ui_leaf_search_tasks' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('shares one query with Email in All and preserves it when switching categories', () => {
  mockAuth.mockReturnValue({ user: { id: 'user-1', provider: 'leaf' } });
  setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '維修' } });
  const emailResults = screen.getByTestId('email-query');
  expect(emailResults).toHaveTextContent('維修');
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_email_title' }));
  expect(screen.getByRole('searchbox')).toHaveValue('維修');
  expect(screen.getByTestId('email-query')).toBe(emailResults);
  expect(emailResults).toHaveTextContent('維修');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Invoice' } });
  expect(screen.getByTestId('email-query')).toHaveTextContent('Invoice');
});

test('retries only the failed WhatsApp source while preserving successful contacts', () => {
  const refetch = jest.fn();
  mockChats.mockReturnValue({ isLoading: false, error: new Error('read failed'), refetch });
  mockWhatsAppContacts.mockReturnValue({
    isLoading: false,
    data: {
      pages: [{ items: [{ id: '60123456789@s.whatsapp.net', displayName: 'Available contact' }] }],
    },
  });
  const view = setup();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'contact' } });
  fireEvent.click(screen.getByRole('tab', { name: 'com_ui_leaf_search_whatsapp' }));
  expect(screen.getByText('Available contact')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(refetch).toHaveBeenCalledTimes(1);
  mockChats.mockReturnValue({ isLoading: true, refetch });
  view.rerender(
    <MemoryRouter>
      <WorkSelectionProvider>
        <SearchAndAttachDialog
          open
          onOpenChange={jest.fn()}
          onReferencesSelected={jest.fn()}
          onTextSelected={jest.fn()}
        />
        <SelectionSummary />
        <LocationSummary />
      </WorkSelectionProvider>
    </MemoryRouter>,
  );
  expect(screen.getByText('Available contact')).toBeVisible();
});

test.each(['com_ui_leaf_search_all', 'com_ui_leaf_search_tasks'])(
  'includes authorized tasks assigned to others in %s',
  async (tab) => {
    mockTasks.mockImplementation((_user, _group, _query, _offset, _status, assignment) => ({
      isLoading: false,
      data: {
        tasks:
          assignment === 'all'
            ? [{ group_id: '764', task_id: 2032, name: 'Other assignee repair' }]
            : [],
        page: { hasMore: false },
      },
    }));
    const { onReferencesSelected } = setup();
    if (tab === 'com_ui_leaf_search_tasks') fireEvent.click(screen.getByRole('tab', { name: tab }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'repair' } });
    fireEvent.click(await screen.findByText('Other assignee repair'));
    expect(onReferencesSelected).toHaveBeenCalledWith([
      expect.objectContaining({
        kind: 'task',
        groupId: '764',
        id: 2032,
        sourceId: 'system:task:2032',
      }),
    ]);
  },
);
