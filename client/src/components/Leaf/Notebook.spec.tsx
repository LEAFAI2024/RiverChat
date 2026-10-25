import { useLayoutEffect } from 'react';
import { createHash } from 'crypto';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import {
  dataService,
  NOTEBOOK_DAILY_SELECTION,
  PermissionTypes,
  Permissions,
} from 'librechat-data-provider';
import type {
  NotebookDailyProvenance,
  NotebookItem,
  NotebookDailyResult,
} from 'librechat-data-provider';
import Notebook from './Notebook';

let mockActionPermissions: Partial<Record<Permissions, boolean>>;
let mockAuthUser: { id: string } | undefined = { id: 'owner' };
const mockAccess = jest.fn(
  ({ permission }: { permission: Permissions; permissionType: PermissionTypes }) =>
    mockActionPermissions[permission] === true,
);
jest.mock('~/hooks/Roles/useHasAccess', () => ({
  __esModule: true,
  default: (input: { permission: Permissions; permissionType: PermissionTypes }) =>
    mockAccess(input),
}));

jest.mock('~/utils', () => jest.requireActual('../../../../packages/client/src/utils/utils'));
jest.mock('../../../../packages/client/src/components/Field.css', () => ({}));
jest.mock('@librechat/client', () => ({
  ...jest.requireActual('../../../../packages/client/src/components/Button'),
  ...jest.requireActual('../../../../packages/client/src/components/Input'),
  ...jest.requireActual('../../../../packages/client/src/components/Label'),
  ...jest.requireActual('../../../../packages/client/src/components/Textarea'),
  ...jest.requireActual('../../../../packages/client/src/components/Tabs'),
  ...jest.requireActual('../../../../packages/client/src/components/AlertDialog'),
}));

jest.mock('~/components/Chat/Menus/OpenSidebar', () => () => (
  <button aria-label="com_nav_open_sidebar" />
));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: mockAuthUser }) }));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) =>
    key === 'com_ui_notebook_daily_coverage_limit'
      ? jest.requireActual('../../locales/en/translation.json')[key]
      : key,
}));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('../../../../packages/data-provider/src/permissions'),
  NOTEBOOK_DAILY_SELECTION: jest.requireActual('../../../../packages/data-provider/src/notebook')
    .NOTEBOOK_DAILY_SELECTION,
  notebookDailyInputSchema: jest.requireActual('../../../../packages/data-provider/src/notebook')
    .notebookDailyInputSchema,
  notebookDailyProvenanceSchema: jest.requireActual(
    '../../../../packages/data-provider/src/notebook',
  ).notebookDailyProvenanceSchema,
  notebookCategoryPathSchema: jest.requireActual('../../../../packages/data-provider/src/notebook')
    .notebookCategoryPathSchema,
  QueryKeys: { notebook: 'notebook', actionLog: 'actionLog' },
  MutationKeys: {
    createNotebook: 'createNotebook',
    updateNotebook: 'updateNotebook',
    deleteNotebook: 'deleteNotebook',
    generateNotebookDaily: 'generateNotebookDaily',
  },
  dataService: {
    getNotebook: jest.fn(),
    getActionLog: jest.fn(),
    createNotebook: jest.fn(),
    updateNotebook: jest.fn(),
    generateNotebookDaily: jest.fn(),
    getNotebookCategories: jest.fn(),
    deleteNotebook: jest.fn(),
  },
}));

const item: NotebookItem = {
  id: 'note-one',
  revision: 3,
  kind: 'note',
  title: 'Meeting notes',
  content: 'Discuss the schedule',
  createdAt: '2026-10-07T01:00:00Z',
  updatedAt: '2026-10-07T02:00:00Z',
  source: { kind: 'manual', reference: 'notebook:manual-entry' },
  archived: false,
};
const getNotebook = jest.mocked(dataService.getNotebook);
const getActionLog = jest.mocked(dataService.getActionLog);
const createNotebook = jest.mocked(dataService.createNotebook);
const updateNotebook = jest.mocked(dataService.updateNotebook);
const generateNotebookDaily = jest.mocked(dataService.generateNotebookDaily);
const getNotebookCategories = jest.mocked(dataService.getNotebookCategories);
const deleteNotebook = jest.mocked(dataService.deleteNotebook);

type CommitSnapshot = {
  userId: string | undefined;
  title: string | undefined;
  content: string | undefined;
};

function CommitProbe({
  userId,
  onCommit,
}: {
  userId: string | undefined;
  onCommit: (snapshot: CommitSnapshot) => void;
}) {
  useLayoutEffect(() => {
    onCommit({
      userId,
      title: document.querySelector<HTMLInputElement>('#notebook-title')?.value,
      content: document.querySelector<HTMLTextAreaElement>('#notebook-content')?.value,
    });
  }, [userId, onCommit]);
  return null;
}

function setup(url = '/notebook', onCommit?: (snapshot: CommitSnapshot) => void) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: jest.fn() },
  });
  const tree = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Notebook />
        {onCommit && <CommitProbe userId={mockAuthUser?.id} onCommit={onCommit} />}
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(tree());
  return { ...view, client, rerenderNotebook: () => view.rerender(tree()) };
}

beforeEach(() => {
  mockAuthUser = { id: 'owner' };
  mockActionPermissions = { CREATE: true, UPDATE: true, DELETE: true };
  getNotebook.mockReset().mockResolvedValue({ items: [item] });
  getActionLog.mockReset().mockResolvedValue({ items: [] });
  createNotebook.mockReset().mockResolvedValue(item);
  updateNotebook.mockReset().mockResolvedValue(item);
  generateNotebookDaily.mockReset();
  getNotebookCategories.mockReset().mockResolvedValue({ paths: [] });
  deleteNotebook.mockReset().mockResolvedValue({ id: item.id });
});

it.each([{}, { CREATE: false, UPDATE: false, DELETE: false }])(
  'preserves readable Notebook content and disables writes %j',
  async (permissions) => {
    mockActionPermissions = permissions;
    setup();
    const title = await screen.findByRole('button', { name: item.title });
    fireEvent.click(title);
    expect(screen.getByText(item.content)).toBeInTheDocument();
    expect(document.querySelector(`time[datetime="${item.createdAt}"]`)).toBeInTheDocument();
    expect(document.querySelector(`time[datetime="${item.updatedAt}"]`)).toBeInTheDocument();
    for (const name of [
      'com_ui_notebook_add',
      'com_ui_edit',
      'com_ui_notebook_archive',
      'com_ui_delete',
    ]) {
      const action = screen.getByRole('button', { name });
      expect(action).toBeDisabled();
      fireEvent.click(action);
    }
    expect(createNotebook).not.toHaveBeenCalled();
    expect(updateNotebook).not.toHaveBeenCalled();
    expect(deleteNotebook).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(mockAccess).toHaveBeenCalledWith({
      permissionType: PermissionTypes.LEAF_NOTEBOOK,
      permission: Permissions.DELETE,
    });
  },
);

it.each([Permissions.CREATE, Permissions.UPDATE, Permissions.DELETE])(
  'enables only the granted Notebook action %s',
  async (permission) => {
    mockActionPermissions = { [permission]: true };
    setup();
    await screen.findByText(item.title);
    const actions = [
      ['com_ui_notebook_add', Permissions.CREATE],
      ['com_ui_edit', Permissions.UPDATE],
      ['com_ui_notebook_archive', Permissions.UPDATE],
      ['com_ui_delete', Permissions.DELETE],
    ] as const;
    for (const [name, bit] of actions) {
      if (bit === permission) expect(screen.getByRole('button', { name })).toBeEnabled();
      else expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  },
);

it.each(['new', 'existing'])(
  'blocks a %s Notebook save after permission revocation and preserves its draft',
  async (mode) => {
    const { client, rerender } = setup();
    await screen.findByText(item.title);
    fireEvent.click(
      screen.getByRole('button', { name: mode === 'new' ? 'com_ui_notebook_add' : 'com_ui_edit' }),
    );
    fireEvent.change(screen.getByLabelText('com_ui_notebook_content'), {
      target: { value: 'Unsaved content' },
    });
    mockActionPermissions = {};
    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Notebook />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const content = screen.getByLabelText('com_ui_notebook_content');
    expect(content).toHaveValue('Unsaved content');
    expect(content).toBeDisabled();
    expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
    fireEvent.submit(content.closest('form')!);
    expect(createNotebook).not.toHaveBeenCalled();
    expect(updateNotebook).not.toHaveBeenCalled();
  },
);

it('blocks confirmation after DELETE permission is revoked', async () => {
  const { client, rerender } = setup();
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_delete' }));
  await screen.findByRole('alertdialog');
  mockActionPermissions = { CREATE: true, UPDATE: true };
  rerender(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Notebook />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const confirm = within(screen.getByRole('alertdialog')).getByRole('button', {
    name: 'com_ui_delete',
  });
  expect(confirm).toBeDisabled();
  fireEvent.click(confirm);
  expect(deleteNotebook).not.toHaveBeenCalled();
});

it('blocks DailyLog generation without CREATE even when UPDATE and DELETE are granted', async () => {
  mockActionPermissions = { UPDATE: true, DELETE: true };
  const day = await openDaily();
  expect(day).toBeDisabled();
  const generate = screen.getByRole('button', { name: 'com_ui_notebook_daily_save' });
  expect(generate).toBeDisabled();
  fireEvent.submit(day.closest('form')!);
  expect(generateNotebookDaily).not.toHaveBeenCalled();
});

async function openDaily() {
  getNotebook.mockResolvedValue({ items: [] });
  setup();
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_daily' }));
  return screen.getByLabelText('com_ui_notebook_daily_day');
}

it('uses explicit selected day and browser timezone, without an owner or inferred sources in the request', async () => {
  generateNotebookDaily.mockResolvedValue({
    status: 'empty',
    day: '2020-01-15',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    capturedAt: item.createdAt,
  });
  const day = await openDaily();
  expect(day).toHaveValue(
    `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}`,
  );
  expect(generateNotebookDaily).not.toHaveBeenCalled();
  fireEvent.change(day, { target: { value: '2020-01-15' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_daily_save' }));
  await waitFor(() =>
    expect(generateNotebookDaily).toHaveBeenCalledWith({
      day: '2020-01-15',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
  );
  expect(await screen.findByRole('status')).toHaveTextContent('com_ui_notebook_daily_empty');
  expect(screen.queryByText(item.title)).not.toBeInTheDocument();
  expect(createNotebook).not.toHaveBeenCalled();
});

it.each(['created', 'existing'] as const)(
  'announces a real %s snapshot and refreshes daily results, without raw provenance',
  async (status) => {
    const date = '2020-01-15';
    const provenance: NotebookDailyProvenance = {
      version: 1,
      producer: 'notebook:daily',
      day: date,
      timezone: 'UTC',
      capturedAt: item.createdAt,
      contentSha256: 'a'.repeat(64),
      selection: NOTEBOOK_DAILY_SELECTION,
      sources: [
        {
          kind: 'note' as const,
          id: item.id,
          revision: item.revision,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
          source: item.source,
          sha256: 'b'.repeat(64),
        },
      ],
    };
    const snapshot = {
      ...item,
      kind: 'daily_log' as const,
      source: { kind: 'activity' as const, reference: JSON.stringify(provenance) },
    };
    const response =
      status === 'created'
        ? { status: 'created' as const, item: snapshot, provenance }
        : { status: 'existing' as const, item: snapshot, provenance };
    generateNotebookDaily.mockResolvedValue(response);
    const day = await openDaily();
    const reads = getNotebook.mock.calls.length;
    fireEvent.change(day, { target: { value: date } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_daily_save' }));
    expect(await screen.findByRole('status')).toHaveTextContent(`com_ui_notebook_daily_${status}`);
    await waitFor(() => expect(getNotebook.mock.calls.length).toBeGreaterThan(reads));
    expect(screen.queryByText(snapshot.source.reference)).not.toBeInTheDocument();
  },
);

it('blocks repeated form submissions while pending and exposes failures without fabricated success', async () => {
  let reject!: (reason: Error) => void;
  generateNotebookDaily.mockReturnValue(
    new Promise<NotebookDailyResult>((_resolve, failure) => {
      reject = failure;
    }),
  );
  const day = await openDaily();
  const form = day.closest('form')!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(await screen.findByRole('status')).toHaveTextContent('com_ui_notebook_daily_pending');
  expect(generateNotebookDaily).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button', { name: 'com_ui_notebook_daily_save' })).toBeDisabled();
  await act(async () => reject(new Error('PRIVATE_DB_FAILURE')));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_notebook_daily_error');
  expect(screen.queryByText('PRIVATE_DB_FAILURE')).not.toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_notebook_daily_save' })).toBeEnabled();
});

it('fails closed when the browser cannot supply timezone authority', async () => {
  const options = jest
    .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
    .mockReturnValue({ ...Intl.DateTimeFormat().resolvedOptions(), timeZone: '' });
  await openDaily();
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_notebook_daily_context_error');
  const action = screen.getByRole('button', { name: 'com_ui_notebook_daily_save' });
  expect(action).toBeDisabled();
  fireEvent.submit(action.closest('form')!);
  expect(generateNotebookDaily).not.toHaveBeenCalled();
  options.mockRestore();
});

it('loads persisted notes and exposes the mobile sidebar control', async () => {
  setup();
  expect(await screen.findByText(item.title)).toBeInTheDocument();
  expect(getNotebook).toHaveBeenCalledWith('note', '', undefined, expect.any(AbortSignal), {
    state: 'active',
  });
  expect(screen.getByRole('button', { name: 'com_nav_open_sidebar' })).toBeInTheDocument();
});

it('shows loading until the server responds', () => {
  getNotebook.mockReturnValue(new Promise(() => {}));
  setup();
  expect(
    within(screen.getByRole('region', { name: 'com_ui_notebook_entries' })).getByRole('status'),
  ).toHaveTextContent('com_ui_loading');
  expect(screen.queryByText('com_ui_notebook_empty_notes')).not.toBeInTheDocument();
});

it('does not show the empty state for an empty intermediate page', async () => {
  getNotebook.mockResolvedValueOnce({ items: [], nextCursor: 'next-page' });
  getNotebook.mockResolvedValueOnce({ items: [item] });
  setup();

  expect(await screen.findByRole('button', { name: 'com_ui_notebook_more' })).toBeInTheDocument();
  expect(screen.queryByText('com_ui_notebook_empty_notes')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_more' }));
  expect(await screen.findByText(item.title)).toBeInTheDocument();
  expect(getNotebook).toHaveBeenLastCalledWith('note', '', 'next-page', expect.any(AbortSignal), {
    state: 'active',
  });
});

it('sends search to the server and uses its cursor for the next page', async () => {
  getNotebook.mockResolvedValueOnce({ items: [item], nextCursor: 'next-page' });
  getNotebook.mockResolvedValue({ items: [{ ...item, id: 'note-two', title: 'Second note' }] });
  setup();
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_more' }));
  expect(await screen.findByText('Second note')).toBeInTheDocument();
  expect(getNotebook).toHaveBeenCalledWith('note', '', 'next-page', expect.any(AbortSignal), {
    state: 'active',
  });
  fireEvent.change(screen.getByLabelText('com_ui_notebook_search'), {
    target: { value: 'schedule' },
  });
  await waitFor(() =>
    expect(getNotebook).toHaveBeenCalledWith(
      'note',
      'schedule',
      undefined,
      expect.any(AbortSignal),
      { state: 'active' },
    ),
  );
});

it('keeps a Daily Log search scoped to its tab after switching away and back', async () => {
  const matchingDaily: NotebookItem = {
    ...item,
    id: 'daily-match',
    kind: 'daily_log',
    title: 'Supplier update',
    source: { kind: 'activity', reference: 'activity-match' },
  };
  getNotebook.mockImplementation(async (kind, q) => {
    if (kind === 'note') return { items: [item] };
    return { items: q === 'supplier' ? [matchingDaily] : [] };
  });
  setup();
  await screen.findByText(item.title);

  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_daily' }));
  expect(await screen.findByText('com_ui_notebook_empty_daily')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('com_ui_notebook_search'), {
    target: { value: 'supplier' },
  });
  expect(await screen.findByText(matchingDaily.title)).toBeInTheDocument();
  expect(getNotebook).toHaveBeenCalledWith(
    'daily_log',
    'supplier',
    undefined,
    expect.any(AbortSignal),
    { state: 'active' },
  );
  const searchedDailyReads = getNotebook.mock.calls.filter(
    ([kind, q]) => kind === 'daily_log' && q === 'supplier',
  ).length;

  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_notes' }));
  expect(screen.getByLabelText('com_ui_notebook_search')).toHaveValue('supplier');
  expect(await screen.findByText(item.title)).toBeInTheDocument();
  expect(screen.queryByText(matchingDaily.title)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_daily' }));
  expect(await screen.findByText(matchingDaily.title)).toBeInTheDocument();
  await waitFor(() =>
    expect(
      getNotebook.mock.calls.filter(([kind, q]) => kind === 'daily_log' && q === 'supplier'),
    ).toHaveLength(searchedDailyReads + 1),
  );
  expect(screen.queryByText(item.title)).not.toBeInTheDocument();
});

it('creates a manual note with only title and content and refreshes the list', async () => {
  setup();
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_add' }));
  fireEvent.change(screen.getByLabelText('com_ui_notebook_name'), {
    target: { value: 'New title' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_notebook_content'), {
    target: { value: 'New content' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() =>
    expect(createNotebook).toHaveBeenCalledWith({ title: 'New title', content: 'New content' }),
  );
  await waitFor(() =>
    expect(screen.queryByLabelText('com_ui_notebook_name')).not.toBeInTheDocument(),
  );
  expect(getNotebook.mock.calls.length).toBeGreaterThan(1);
});

it('edits with the stored revision and archives through the API', async () => {
  setup();
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_edit' }));
  fireEvent.change(screen.getByLabelText('com_ui_notebook_name'), {
    target: { value: 'Revised title' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() =>
    expect(updateNotebook).toHaveBeenCalledWith(item.id, {
      revision: 3,
      title: 'Revised title',
      content: item.content,
    }),
  );
  await waitFor(() =>
    expect(screen.queryByLabelText('com_ui_notebook_name')).not.toBeInTheDocument(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_archive' }));
  await waitFor(() =>
    expect(updateNotebook).toHaveBeenCalledWith(item.id, { revision: 3, archived: true }),
  );
});

it('blocks whitespace-only submissions without creating data', async () => {
  setup();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_add' }));
  fireEvent.change(screen.getByLabelText('com_ui_notebook_name'), { target: { value: '   ' } });
  fireEvent.change(screen.getByLabelText('com_ui_notebook_content'), {
    target: { value: 'Content' },
  });
  fireEvent.submit(screen.getByLabelText('com_ui_notebook_name').closest('form')!);
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_notebook_invalid');
  expect(createNotebook).not.toHaveBeenCalled();
});

it('keeps unsaved content visible on write failure', async () => {
  createNotebook.mockRejectedValue(new Error('write failed'));
  setup();
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_add' }));
  fireEvent.change(screen.getByLabelText('com_ui_notebook_name'), { target: { value: 'Unsaved' } });
  fireEvent.change(screen.getByLabelText('com_ui_notebook_content'), {
    target: { value: 'Keep this' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_notebook_write_error');
  expect(screen.getByLabelText('com_ui_notebook_content')).toHaveValue('Keep this');
});

it('never renders a prior user draft on the first commit after an in-place auth switch', async () => {
  const snapshots: CommitSnapshot[] = [];
  const recordCommit = (snapshot: CommitSnapshot) => snapshots.push(snapshot);
  const { rerenderNotebook } = setup('/notebook', recordCommit);
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_add' }));

  const privateTitle = 'First account private draft';
  const privateContent = 'Do not show this draft to the next account';
  fireEvent.change(screen.getByLabelText('com_ui_notebook_name'), {
    target: { value: privateTitle },
  });
  fireEvent.change(screen.getByLabelText('com_ui_notebook_content'), {
    target: { value: privateContent },
  });

  mockAuthUser = { id: 'next-owner' };
  rerenderNotebook();

  const nextUserFrames = snapshots.filter(({ userId }) => userId === 'next-owner');
  expect(nextUserFrames).toHaveLength(1);
  expect(nextUserFrames[0]).toEqual({
    userId: 'next-owner',
    title: undefined,
    content: undefined,
  });
  expect(screen.queryByLabelText('com_ui_notebook_content')).not.toBeInTheDocument();
});

it('shows archive failures and leaves the stored entry visible', async () => {
  updateNotebook.mockRejectedValue(new Error('archive failed'));
  setup();
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_archive' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_notebook_archive_error');
  expect(screen.getByText(item.title)).toBeInTheDocument();
});

it('shows read failures with retry, never as an empty success', async () => {
  getNotebook.mockRejectedValueOnce(new Error('read failed'));
  getNotebook.mockResolvedValue({ items: [item] });
  setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_notebook_read_error');
  expect(screen.queryByText('com_ui_notebook_empty_notes')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByText(item.title)).toBeInTheDocument();
});

it('hides cached entries after a failed refresh and restores them after retry', async () => {
  const { client } = setup();
  expect(await screen.findByText(item.title)).toBeInTheDocument();

  getNotebook.mockRejectedValueOnce(new Error('refresh failed'));
  await act(async () => {
    await client.refetchQueries({ queryKey: ['notebook', 'owner', 'note'] });
  });

  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_notebook_read_error');
  expect(screen.queryByText(item.title)).not.toBeInTheDocument();
  getNotebook.mockResolvedValueOnce({ items: [item] });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByText(item.title)).toBeInTheDocument();
});

it('does not show a cached Daily Log while its sources are being revalidated', async () => {
  const daily: NotebookItem = {
    ...item,
    id: 'daily-one',
    kind: 'daily_log',
    title: 'Old copied activity',
    source: { kind: 'activity', reference: 'activity-one' },
  };
  let rejectRead!: (reason: Error) => void;
  let dailyReads = 0;
  getNotebook.mockImplementation((kind) => {
    if (kind === 'note') return Promise.resolve({ items: [item] });
    dailyReads += 1;
    if (dailyReads === 1) return Promise.resolve({ items: [daily] });
    if (dailyReads === 2) return new Promise((_, reject) => (rejectRead = reject));
    return Promise.resolve({ items: [] });
  });
  setup();
  await screen.findByText(item.title);
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_daily' }));
  expect(await screen.findByText(daily.title)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_notes' }));
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_daily' }));
  await waitFor(() => expect(dailyReads).toBe(2));
  expect(screen.queryByText(daily.title)).not.toBeInTheDocument();
  expect(screen.getByText('com_ui_loading')).toBeInTheDocument();

  await act(async () => rejectRead(new Error('DAILY_LOG_SOURCE_REVOKED')));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_notebook_read_error');
  expect(screen.queryByText(daily.title)).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'com_ui_retry' }));
  expect(await screen.findByText('com_ui_notebook_empty_daily')).toBeInTheDocument();
  expect(dailyReads).toBe(3);
});

it('keeps Daily Log content immutable while allowing archive and delete', async () => {
  const daily: NotebookItem = {
    ...item,
    kind: 'daily_log',
    title: 'Recorded activity',
    source: { kind: 'activity', reference: 'activity-one' },
  };
  setup();
  await screen.findByText(item.title);
  getNotebook.mockResolvedValue({ items: [daily] });
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_daily' }));
  expect(await screen.findByText(daily.title)).toBeInTheDocument();
  expect(getNotebook).toHaveBeenCalledWith('daily_log', '', undefined, expect.any(AbortSignal), {
    state: 'active',
  });
  expect(screen.queryByRole('button', { name: 'com_ui_notebook_add' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'com_ui_edit' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_notebook_archive' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_delete' })).toBeInTheDocument();
  expect(createNotebook).not.toHaveBeenCalled();
  expect(updateNotebook).not.toHaveBeenCalled();
});

it('shows an empty Daily Log without generated entries', async () => {
  getNotebook.mockResolvedValue({ items: [] });
  setup();
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_daily' }));
  expect(await screen.findByText('com_ui_notebook_empty_daily')).toBeInTheDocument();
  expect(screen.queryByText(item.title)).not.toBeInTheDocument();
});

it('keeps activity provenance in storage without printing internal JSON in the user view', async () => {
  const reference = JSON.stringify({ version: 1, producer: 'notebook:daily', sources: [] });
  getNotebook.mockResolvedValue({
    items: [{ ...item, kind: 'daily_log', source: { kind: 'activity', reference } }],
  });
  setup();
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_daily' }));
  await userEvent.click(await screen.findByRole('button', { name: item.title }));
  expect(await screen.findByText('com_ui_notebook_source_activity')).toBeInTheDocument();
  expect(screen.getByText(item.content)).toBeInTheDocument();
  expect(screen.queryByText(reference)).not.toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_notebook_daily_source_unavailable');
  expect(
    screen.queryByText(/This snapshot includes eligible notes and chat text only/),
  ).not.toBeInTheDocument();
});

it('shows only verified Daily Log coverage and capture time from stored provenance', async () => {
  const hash = createHash('sha256').update(item.content).digest('hex');
  const reference = JSON.stringify({
    version: 1,
    producer: 'notebook:daily',
    day: '2026-10-07',
    timezone: 'Asia/Singapore',
    capturedAt: '2026-10-07T03:00:00Z',
    contentSha256: hash,
    selection: NOTEBOOK_DAILY_SELECTION,
    sources: [
      {
        kind: 'note',
        id: 'source-note',
        revision: 1,
        createdAt: '2026-10-07T01:00:00Z',
        updatedAt: '2026-10-07T02:00:00Z',
        source: { kind: 'manual', reference: 'notebook:manual-entry' },
        sha256: hash,
      },
      {
        kind: 'message',
        conversationId: 'conversation-one',
        messageId: 'message-one',
        role: 'user',
        createdAt: '2026-10-07T01:00:00Z',
        updatedAt: '2026-10-07T01:00:00Z',
        sha256: hash,
      },
    ],
  });
  getNotebook.mockResolvedValue({
    items: [{ ...item, kind: 'daily_log', source: { kind: 'activity', reference } }],
  });
  const { container } = setup();
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_daily' }));
  await userEvent.click(await screen.findByRole('button', { name: item.title }));
  const labels = [
    ['com_ui_notebook_daily_notes_count', '1'],
    ['com_ui_notebook_daily_messages_count', '1'],
  ];
  for (const [label, value] of labels) {
    const term = screen.getByText(label);
    expect(term.nextElementSibling).toHaveTextContent(value);
  }
  expect(container.querySelector('time[datetime="2026-10-07T03:00:00Z"]')).toBeInTheDocument();
  expect(
    screen.getByText(
      'This snapshot includes eligible notes and chat text only. Task, Work Order, WhatsApp and email activity is not included. A zero count does not mean there was no activity.',
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByText(reference)).not.toBeInTheDocument();
});

it('shows a zero note count without implying no other activity', async () => {
  const reference = JSON.stringify({
    version: 1,
    producer: 'notebook:daily',
    day: '2026-10-07',
    timezone: 'Asia/Singapore',
    capturedAt: '2026-10-07T03:00:00Z',
    contentSha256: createHash('sha256').update(item.content).digest('hex'),
    selection: NOTEBOOK_DAILY_SELECTION,
    sources: [
      {
        kind: 'message',
        conversationId: 'conversation-one',
        messageId: 'message-one',
        role: 'user',
        createdAt: '2026-10-07T01:00:00Z',
        updatedAt: '2026-10-07T01:00:00Z',
        sha256: createHash('sha256').update('message').digest('hex'),
      },
    ],
  });
  getNotebook.mockResolvedValue({
    items: [{ ...item, kind: 'daily_log', source: { kind: 'activity', reference } }],
  });
  setup();
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_daily' }));
  await userEvent.click(await screen.findByRole('button', { name: item.title }));
  expect(
    screen.getByText('com_ui_notebook_daily_notes_count').nextElementSibling,
  ).toHaveTextContent('0');
  expect(
    screen.getByText('com_ui_notebook_daily_messages_count').nextElementSibling,
  ).toHaveTextContent('1');
  expect(screen.getByText(/A zero count does not mean there was no activity/)).toBeInTheDocument();
});

it('offers editing for chat notes but not archived notes', async () => {
  getNotebook.mockResolvedValue({
    items: [
      { ...item, source: { kind: 'chat', reference: 'chat-one' } },
      { ...item, id: 'archived-note', archived: true },
    ],
  });
  setup();
  await screen.findByRole('button', { name: 'com_ui_notebook_restore' });
  expect(screen.getAllByRole('button', { name: 'com_ui_edit' })).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'com_ui_notebook_archive' })).toHaveLength(1);
});

it('renders persisted timestamps and manual source attribution', async () => {
  const { container } = setup();
  await screen.findByText(item.title);
  await userEvent.click(screen.getByRole('button', { name: item.title }));
  expect(screen.queryByText('notebook:manual-entry')).not.toBeInTheDocument();
  expect(screen.getByText('com_ui_notebook_source_manual')).toBeInTheDocument();
  expect(container.querySelector('time[datetime="2026-10-07T01:00:00Z"]')).toBeInTheDocument();
  expect(container.querySelector('time[datetime="2026-10-07T02:00:00Z"]')).toBeInTheDocument();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
});

it('links only chat sources with a nonempty conversation reference', async () => {
  getNotebook.mockResolvedValue({
    items: [
      { ...item, id: 'chat-note', source: { kind: 'chat', reference: 'conversation:chat/id' } },
      {
        ...item,
        id: 'activity-note',
        source: { kind: 'activity', reference: 'conversation:activity-id' },
      },
      {
        ...item,
        id: 'manual-note',
        source: { kind: 'manual', reference: 'conversation:manual-id' },
      },
      {
        ...item,
        id: 'other-chat-note',
        source: { kind: 'chat', reference: 'notebook:manual-entry' },
      },
      { ...item, id: 'empty-chat-note', source: { kind: 'chat', reference: 'conversation:' } },
    ],
  });
  setup();
  await userEvent.click((await screen.findAllByRole('button', { name: item.title }))[0]);
  const link = await screen.findByRole('link', { name: 'com_ui_notebook_open_conversation' });
  expect(link).toHaveAttribute('href', '/c/chat%2Fid');
  expect(screen.getAllByRole('link')).toHaveLength(1);
  await userEvent.click(screen.getAllByRole('button', { name: item.title })[1]);
  expect(screen.getByText('com_ui_notebook_source_activity')).toBeInTheDocument();
});

it('locates and highlights a requested note after loading its cursor page', async () => {
  const scroll = jest.fn();
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: scroll,
  });
  getNotebook.mockResolvedValueOnce({ items: [item], nextCursor: 'next-page' });
  getNotebook.mockResolvedValue({
    items: [{ ...item, id: 'requested-note', title: 'Requested note' }],
  });
  setup('/notebook?note=requested-note');
  await screen.findByText(item.title);
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_notebook_locate_pending');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_more' }));
  const entry = (await screen.findByText('Requested note')).closest('li');
  expect(entry).toHaveAttribute('aria-current', 'true');
  expect(entry).toHaveClass('bg-surface-secondary');
  await waitFor(() => expect(entry).toHaveFocus());
  expect(scroll).toHaveBeenCalledWith({ block: 'nearest' });
  expect(screen.queryByText('com_ui_notebook_locate_pending')).not.toBeInTheDocument();
});

it('does not claim a requested note is missing when absent from the list', async () => {
  getNotebook.mockResolvedValue({ items: [] });
  setup('/notebook?note=possibly-archived');
  expect(await screen.findByText('com_ui_notebook_locate_pending')).toBeInTheDocument();
  expect(getNotebook).toHaveBeenCalledTimes(1);
  expect(createNotebook).not.toHaveBeenCalled();
});

it.each(['create', 'edit', 'archive'])(
  'announces a pending %s and keeps write failures truthful',
  async (operation) => {
    let rejectWrite!: (reason: Error) => void;
    const pending = new Promise<NotebookItem>((_resolve, reject) => {
      rejectWrite = reject;
    });
    const write = operation === 'create' ? createNotebook : updateNotebook;
    write.mockReturnValueOnce(pending);
    const { client } = setup();
    await screen.findByText(item.title);
    let action = 'com_ui_notebook_archive';
    if (operation === 'create') action = 'com_ui_notebook_add';
    if (operation === 'edit') action = 'com_ui_edit';
    fireEvent.click(screen.getByRole('button', { name: action }));
    if (operation !== 'archive') {
      fireEvent.change(screen.getByLabelText('com_ui_notebook_name'), {
        target: { value: 'Pending title' },
      });
      fireEvent.change(screen.getByLabelText('com_ui_notebook_content'), {
        target: { value: 'Keep pending content' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
    }
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('status')).toHaveTextContent('com_ui_saving');
    if (operation !== 'archive') {
      expect(screen.getByRole('button', { name: 'com_ui_saving' })).toBeDisabled();
    }
    await act(async () => rejectWrite(new Error('write failed')));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      operation === 'archive' ? 'com_ui_notebook_archive_error' : 'com_ui_notebook_write_error',
    );
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    if (operation !== 'archive') {
      expect(screen.getByLabelText('com_ui_notebook_content')).toHaveValue('Keep pending content');
      expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeEnabled();
    }
    client.clear();
  },
);

it('uses compact previews and reveals full text and source only when opened', async () => {
  const content = 'A long recorded observation. '.repeat(25);
  getNotebook.mockResolvedValue({ items: [{ ...item, content }] });
  setup();
  const title = await screen.findByRole('button', { name: item.title });
  expect(title).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByText(content.trim())).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_notebook_source_manual')).not.toBeInTheDocument();
  fireEvent.click(title);
  expect(title).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByText(content.trim())).toBeInTheDocument();
  expect(screen.getByText('com_ui_notebook_source_manual')).toBeInTheDocument();
  fireEvent.click(title);
  expect(screen.queryByText(content.trim())).not.toBeInTheDocument();
});

it('wraps unbroken note titles and expanded content inside the list column', async () => {
  const longToken = 'long'.repeat(80);
  getNotebook.mockResolvedValue({ items: [{ ...item, title: longToken, content: longToken }] });
  setup();

  const title = await screen.findByRole('button', { name: longToken });
  expect(title).toHaveClass('break-words');
  fireEvent.click(title);
  const expandedContent = screen.getAllByText(longToken).find((element) => element.tagName === 'P');
  expect(expandedContent).toHaveClass('break-words');
});

it('requests a category subtree from the server, then Unfiled and All notes', async () => {
  getNotebookCategories.mockResolvedValue({ paths: [['LEAF AI', 'Projects', 'Notebook']] });
  setup();
  await userEvent.click(await screen.findByRole('button', { name: 'LEAF AI / Projects' }));
  await waitFor(() =>
    expect(getNotebook).toHaveBeenLastCalledWith('note', '', undefined, expect.any(AbortSignal), {
      state: 'active',
      categoryPath: ['LEAF AI', 'Projects'],
    }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_unfiled' }));
  await waitFor(() =>
    expect(getNotebook).toHaveBeenLastCalledWith('note', '', undefined, expect.any(AbortSignal), {
      state: 'active',
      categoryPath: [],
    }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_all' }));
  expect(screen.getByRole('button', { name: 'com_ui_notebook_all' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(screen.getByRole('button', { name: item.title })).toBeInTheDocument();
  expect(getNotebook).toHaveBeenCalledTimes(3);
});

it('stores a normalized hierarchical path with a new note, without inventing categories', async () => {
  setup();
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_add' }));
  fireEvent.change(screen.getByLabelText('com_ui_notebook_name'), { target: { value: 'Plan' } });
  fireEvent.change(screen.getByLabelText('com_ui_notebook_content'), {
    target: { value: 'Review this' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_notebook_category'), {
    target: { value: ' LEAF AI / Projects / Notebook ' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() =>
    expect(createNotebook).toHaveBeenCalledWith({
      title: 'Plan',
      content: 'Review this',
      categoryPath: ['LEAF AI', 'Projects', 'Notebook'],
    }),
  );
});

it('blocks empty category levels and keeps the unsaved note visible', async () => {
  setup();
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_edit' }));
  fireEvent.change(screen.getByLabelText('com_ui_notebook_category'), {
    target: { value: 'LEAF AI // Notebook' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_notebook_category_invalid');
  expect(updateNotebook).not.toHaveBeenCalled();
  expect(screen.getByLabelText('com_ui_notebook_content')).toHaveValue(item.content);
});

it('clears an existing category explicitly without dropping content or revision', async () => {
  getNotebook.mockResolvedValue({ items: [{ ...item, categoryPath: ['LEAF AI', 'Notebook'] }] });
  setup();
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_edit' }));
  expect(screen.getByLabelText('com_ui_notebook_category')).toHaveValue('LEAF AI / Notebook');
  fireEvent.change(screen.getByLabelText('com_ui_notebook_category'), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() =>
    expect(updateNotebook).toHaveBeenCalledWith(item.id, {
      revision: item.revision,
      title: item.title,
      content: item.content,
      categoryPath: [],
    }),
  );
});

it('loads archived entries and restores using the saved revision', async () => {
  setup();
  await screen.findByText(item.title);
  getNotebook.mockResolvedValue({ items: [{ ...item, archived: true }] });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_archived' }));
  const restore = await screen.findByRole('button', { name: 'com_ui_notebook_restore' });
  expect(getNotebook).toHaveBeenLastCalledWith('note', '', undefined, expect.any(AbortSignal), {
    state: 'archived',
  });
  fireEvent.click(restore);
  await waitFor(() =>
    expect(updateNotebook).toHaveBeenCalledWith(item.id, {
      revision: item.revision,
      archived: false,
    }),
  );
});

it('requires one delete confirmation, allows cancellation and sends the stored revision', async () => {
  setup();
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_delete' }));
  let dialog = await screen.findByRole('alertdialog');
  expect(deleteNotebook).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole('button', { name: 'com_ui_cancel' }));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_delete' }));
  dialog = await screen.findByRole('alertdialog');
  getNotebook.mockResolvedValue({ items: [] });
  fireEvent.click(within(dialog).getByRole('button', { name: 'com_ui_delete' }));
  await waitFor(() => expect(deleteNotebook).toHaveBeenCalledWith(item.id, item.revision));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(await screen.findByText('com_ui_notebook_empty_notes')).toBeInTheDocument();
});

it('keeps the note and delete dialog on failure instead of showing successful deletion', async () => {
  deleteNotebook.mockRejectedValue(new Error('NOTE_CHANGED'));
  setup();
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_delete' }));
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'com_ui_delete' }));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(
    'com_ui_notebook_delete_error',
  );
  fireEvent.click(within(dialog).getByRole('button', { name: 'com_ui_cancel' }));
  expect(screen.getByRole('button', { name: item.title })).toBeInTheDocument();
});

it('blocks filter changes while a note draft is open', async () => {
  getNotebookCategories.mockResolvedValue({ paths: [['Personal']] });
  setup();
  const category = await screen.findByRole('button', { name: 'Personal' });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_add' }));
  expect(category).toBeDisabled();
  expect(screen.getByRole('button', { name: 'com_ui_notebook_archived' })).toBeDisabled();
  expect(screen.getByRole('tab', { name: 'com_ui_notebook_daily' })).toBeDisabled();
});

it('shows pending deletion and blocks repeat submission and cancellation until it finishes', async () => {
  let rejectDelete!: (error: Error) => void;
  deleteNotebook.mockImplementation(
    () => new Promise((_resolve, reject) => (rejectDelete = reject)),
  );
  setup();
  await screen.findByText(item.title);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_delete' }));
  const dialog = await screen.findByRole('alertdialog');
  fireEvent.click(within(dialog).getByRole('button', { name: 'com_ui_delete' }));
  const pending = await within(dialog).findByRole('button', { name: 'com_ui_saving' });
  expect(pending).toBeDisabled();
  expect(within(dialog).getByRole('button', { name: 'com_ui_cancel' })).toBeDisabled();
  fireEvent.click(pending);
  expect(deleteNotebook).toHaveBeenCalledTimes(1);
  await act(async () => rejectDelete(new Error('delete failed')));
  expect(await within(dialog).findByRole('alert')).toHaveTextContent(
    'com_ui_notebook_delete_error',
  );
  expect(within(dialog).getByRole('button', { name: 'com_ui_delete' })).toBeEnabled();
});

it('reports category load failure without hiding the independently loaded notes', async () => {
  getNotebookCategories.mockRejectedValue(new Error('category read failed'));
  setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_notebook_categories_error');
  expect(screen.getByRole('button', { name: item.title })).toBeInTheDocument();
});

it('opens the read-only Action Log only on selection and preserves note search across tabs', async () => {
  setup();
  await screen.findByText(item.title);
  expect(getActionLog).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('com_ui_notebook_search'), {
    target: { value: 'supplier' },
  });
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_action_log_title' }));
  expect(await screen.findByText('com_ui_action_log_empty')).toBeInTheDocument();
  expect(screen.queryByLabelText('com_ui_notebook_search')).toBeNull();
  expect(screen.queryByRole('button', { name: 'com_ui_notebook_add' })).toBeNull();
  expect(screen.queryByText('com_ui_action_governance_title')).toBeNull();
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_notes' }));
  expect(screen.getByLabelText('com_ui_notebook_search')).toHaveValue('supplier');
  expect(await screen.findByRole('button', { name: item.title })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_daily' }));
  expect(await screen.findByText('com_ui_notebook_daily_scope')).toBeInTheDocument();
});

it('allows keyboard activation of the Action Log and prevents tab changes with an unsaved note', async () => {
  setup();
  await screen.findByText(item.title);
  screen.getByRole('tab', { name: 'com_ui_notebook_notes' }).focus();
  await userEvent.keyboard('{End}');
  expect(await screen.findByText('com_ui_action_log_empty')).toBeInTheDocument();
  expect(screen.getByRole('tab', { name: 'com_ui_action_log_title' })).toHaveFocus();
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_notebook_notes' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_notebook_add' }));
  expect(screen.getByRole('tab', { name: 'com_ui_action_log_title' })).toBeDisabled();
});

it('resets Action Log selection when the authenticated user changes', async () => {
  const { rerenderNotebook } = setup();
  await screen.findByText(item.title);
  await userEvent.click(screen.getByRole('tab', { name: 'com_ui_action_log_title' }));
  await screen.findByText('com_ui_action_log_empty');
  mockAuthUser = { id: 'new-owner' };
  rerenderNotebook();
  expect(screen.getByRole('tab', { name: 'com_ui_notebook_notes' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(screen.queryByRole('region', { name: 'com_ui_action_log_title' })).toBeNull();
});

it('returns from Action Log to the saved-note source when a new note deep link arrives', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: jest.fn(),
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  try {
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/notebook']}>
          <Notebook />
          <Link to="/notebook?note=note-one">Open saved note source</Link>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText(item.title);
    await userEvent.click(screen.getByRole('tab', { name: 'com_ui_action_log_title' }));
    await screen.findByText('com_ui_action_log_empty');
    await userEvent.click(screen.getByRole('link', { name: 'Open saved note source' }));
    expect(screen.getByRole('tab', { name: 'com_ui_notebook_notes' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(await screen.findByText(item.content)).toBeInTheDocument();
  } finally {
    client.clear();
    if (descriptor) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  }
});
