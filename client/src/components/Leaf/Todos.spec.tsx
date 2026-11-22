import userEvent from '@testing-library/user-event';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import type { TodoInput, TodoEdit } from 'librechat-data-provider';
import Todos from './Todos';
jest.mock('~/components/SidePanel/Schedules/SchedulePanel', () => () => (
  <section aria-label="existing-recurring-scheduler" />
));
jest.mock('~/components/Chat/Menus/OpenSidebar', () => () => (
  <button aria-label="com_nav_open_sidebar" />
));

const create = jest.fn();
jest.mock('~/data-provider/Workspace/hooks', () => ({
  useWorkspaceSettings: () => ({ data: { todoWakeEnabled: true } }),
}));
const update = jest.fn();
const mockHook = jest.fn();
let mockActionPermissions: Partial<Record<Permissions, boolean>>;
let mockUserId = 'owner';
const mockAccess = jest.fn(
  ({ permission }: { permission: Permissions; permissionType: PermissionTypes }) =>
    mockActionPermissions[permission] === true,
);
jest.mock('~/hooks/Roles/useHasAccess', () => ({
  __esModule: true,
  default: (input: { permission: Permissions; permissionType: PermissionTypes }) =>
    mockAccess(input),
}));
jest.mock('~/data-provider/Todos', () => ({ useTodos: (userId?: string) => mockHook(userId) }));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => ({ user: { id: mockUserId } }) }));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('~/utils/date', () => ({ formatDisplayDateTime: (date: Date) => date.toISOString() }));
jest.mock('react-router-dom', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
jest.mock('@librechat/client', () => ({
  Button: ({
    variant: _variant,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string }) => <button {...props} />,
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => <input {...props} />,
  Textarea: (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...props} />,
  Label: (props: React.LabelHTMLAttributes<HTMLLabelElement>) => <label {...props} />,
}));
const item = {
  id: 'one',
  revision: 0,
  title: 'Collect report',
  purpose: 'Ask for report',
  status: 'pending',
  nextWakeAt: '2026-10-08T07:00:00Z',
};
beforeEach(() => {
  mockUserId = 'owner';
  mockActionPermissions = { CREATE: true, UPDATE: true, DELETE: true };
  create.mockReset().mockResolvedValue(item);
  update.mockReset().mockResolvedValue(item);
  mockHook.mockReturnValue({
    query: { isSuccess: true, data: { pages: [{ items: [item] }] } },
    create: { reset: jest.fn(), mutateAsync: create },
    update: { reset: jest.fn(), mutateAsync: update, mutate: update },
  });
});

it('uses the wider workspace layout', () => {
  render(<Todos />);
  const content = screen.getByRole('main').firstElementChild;
  expect(content).toHaveClass('mx-auto', 'w-full', 'max-w-7xl');
});

it('saves an explicit Master wake with the instruction and scheduled time', async () => {
  render(<Todos />);
  fireEvent.click(screen.getByText('com_ui_todo_add'));
  fireEvent.change(screen.getByLabelText('com_ui_todo_name'), { target: { value: 'Greeting' } });
  fireEvent.change(screen.getByLabelText('com_ui_todo_purpose'), {
    target: { value: 'Say hello' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_todo_time'), {
    target: { value: '2026-10-28T09:00' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_todo_wake_target'), {
    target: { value: 'master' },
  });
  fireEvent.click(screen.getByText('com_ui_save'));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Greeting',
        purpose: 'Say hello',
        wake: { target: 'master' },
      }),
    ),
  );
});

it('offers only Master as a manual Agent wake target', () => {
  render(<Todos />);
  fireEvent.click(screen.getByText('com_ui_todo_add'));
  const wakeTarget = screen.getByLabelText('com_ui_todo_wake_target');
  expect(within(wakeTarget).getAllByRole('option')).toHaveLength(2);
  expect(within(wakeTarget).getByRole('option', { name: 'com_ui_workspace_master' })).toHaveValue(
    'master',
  );
});

it('offers a safe Master replacement for a legacy reminder without an Agent identity', async () => {
  const legacy = {
    ...item,
    status: 'needs_attention',
    wakeFailureCode: 'TODO_SPECIAL_AGENT_BINDING_REQUIRED',
  };
  mockHook.mockReturnValue({
    query: { isSuccess: true, data: { pages: [{ items: [legacy] }] } },
    create: { reset: jest.fn(), mutateAsync: create },
    update: { reset: jest.fn(), mutateAsync: update, mutate: update },
  });
  render(<Todos />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_todo_recreate_master' }));
  expect(screen.getByLabelText('com_ui_todo_name')).toHaveValue(item.title);
  expect(screen.getByLabelText('com_ui_todo_purpose')).toHaveValue(item.purpose);
  expect(screen.getByLabelText('com_ui_todo_wake_target')).toHaveValue('master');
  fireEvent.click(screen.getByText('com_ui_save'));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        title: item.title,
        purpose: item.purpose,
        wake: { target: 'master' },
      }),
    ),
  );
});

it.each([{}, { CREATE: false, UPDATE: false }])(
  'keeps read-only and missing-permission Todo controls disabled %j',
  (permissions) => {
    mockActionPermissions = permissions;
    render(<Todos />);
    expect(screen.getByText(item.title)).toBeInTheDocument();
    expect(screen.getByText(item.purpose)).toBeInTheDocument();
    expect(
      screen.getByText(new Date(item.nextWakeAt).toISOString()).closest('time'),
    ).toHaveAttribute('dateTime', item.nextWakeAt);
    for (const name of [
      'com_ui_todo_add',
      'com_ui_edit',
      'com_ui_todo_complete',
      'com_ui_cancel',
    ]) {
      const action = screen.getByRole('button', { name });
      expect(action).toBeDisabled();
      fireEvent.click(action);
    }
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(mockAccess).toHaveBeenCalledWith({
      permissionType: PermissionTypes.LEAF_TODOS,
      permission: Permissions.CREATE,
    });
    expect(mockAccess).toHaveBeenCalledWith({
      permissionType: PermissionTypes.LEAF_TODOS,
      permission: Permissions.UPDATE,
    });
  },
);

it.each([Permissions.CREATE, Permissions.UPDATE])(
  'allows only the granted Todo action %s',
  (permission) => {
    mockActionPermissions = { [permission]: true };
    render(<Todos />);
    if (permission === Permissions.CREATE) {
      expect(screen.getByRole('button', { name: 'com_ui_todo_add' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'com_ui_edit' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'com_ui_todo_complete' })).toBeDisabled();
    } else {
      expect(screen.getByRole('button', { name: 'com_ui_todo_add' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'com_ui_edit' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'com_ui_todo_complete' })).toBeEnabled();
    }
  },
);

it.each(['new', 'existing'])(
  'blocks a %s Todo save after permission revocation without losing its draft',
  (mode) => {
    const { rerender } = render(<Todos />);
    fireEvent.click(
      screen.getByRole('button', { name: mode === 'new' ? 'com_ui_todo_add' : 'com_ui_edit' }),
    );
    fireEvent.change(screen.getByLabelText('com_ui_todo_name'), {
      target: { value: 'Unsaved title' },
    });
    mockActionPermissions = {};
    rerender(<Todos />);
    expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
    const title = screen.getByLabelText('com_ui_todo_name');
    expect(title).toBeDisabled();
    expect(title).toHaveValue('Unsaved title');
    fireEvent.submit(title.closest('form')!);
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  },
);
it('shows persisted reminders and completion controls', () => {
  render(<Todos />);
  expect(screen.getByText('Collect report')).toBeInTheDocument();
  fireEvent.click(screen.getByText('com_ui_todo_complete'));
  expect(update).toHaveBeenCalledWith({ id: 'one', input: { revision: 0, status: 'completed' } });
});
it('opens recurring work without creating a second timer or a one-time reminder', () => {
  render(<Todos />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_todo_recurring' }));
  expect(screen.getByRole('region', { name: 'existing-recurring-scheduler' })).toBeInTheDocument();
  expect(screen.queryByText('Collect report')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'com_ui_todo_add' })).not.toBeInTheDocument();
  expect(create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_todo_once' }));
  expect(screen.getByText('Collect report')).toBeInTheDocument();
});
it('does not discard a one-time draft when a recurring tab is clicked', () => {
  render(<Todos />);
  fireEvent.click(screen.getByText('com_ui_todo_add'));
  expect(screen.getByRole('button', { name: 'com_ui_todo_recurring' })).toBeDisabled();
});
it('creates a reminder from the visible form', async () => {
  render(<Todos />);
  fireEvent.click(screen.getByText('com_ui_todo_add'));
  fireEvent.change(screen.getByLabelText('com_ui_todo_name'), {
    target: { value: 'Pick up child' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_todo_purpose'), {
    target: { value: 'Remind me to leave' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_todo_time'), {
    target: { value: '2026-10-08T15:00' },
  });
  fireEvent.click(screen.getByText('com_ui_save'));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Pick up child', purpose: 'Remind me to leave' }),
    ),
  );
});
it('shows read errors rather than a false empty success', () => {
  const state = mockHook();
  state.query = { isError: true };
  mockHook.mockReturnValue(state);
  render(<Todos />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_todo_read_error');
  expect(screen.queryByText('com_ui_todo_empty')).not.toBeInTheDocument();
});
it('shows loading without presenting an empty state before the first response', () => {
  const state = mockHook();
  state.query = { isLoading: true };
  mockHook.mockReturnValue(state);
  render(<Todos />);
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_todo_empty')).not.toBeInTheDocument();
});
it('shows the empty state only after a successful response with no items', () => {
  const state = mockHook();
  state.query = { isSuccess: true, data: { pages: [{ items: [] }] } };
  mockHook.mockReturnValue(state);
  render(<Todos />);
  expect(screen.getByText('com_ui_todo_empty')).toBeInTheDocument();
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
it('does not show the empty state while a later page may contain a matching reminder', () => {
  const state = mockHook();
  state.query = {
    isSuccess: true,
    hasNextPage: true,
    data: { pages: [{ items: [{ ...item, status: 'completed' }] }] },
    fetchNextPage: jest.fn(),
  };
  mockHook.mockReturnValue(state);
  render(<Todos />);
  expect(screen.queryByText('com_ui_todo_empty')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_todo_more' })).toBeInTheDocument();
});
it('reschedules an existing reminder with its revision', async () => {
  render(<Todos />);
  fireEvent.click(screen.getByText('com_ui_edit'));
  fireEvent.change(screen.getByLabelText('com_ui_todo_time'), {
    target: { value: '2026-10-09T15:00' },
  });
  fireEvent.click(screen.getByText('com_ui_save'));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'one', input: expect.objectContaining({ revision: 0 }) }),
    ),
  );
  expect(create).not.toHaveBeenCalled();
});
it('clears an open Todo draft when the authenticated account changes', () => {
  const { rerender } = render(<Todos />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_todo_add' }));
  fireEvent.change(screen.getByLabelText('com_ui_todo_name'), {
    target: { value: 'Private draft' },
  });
  mockUserId = 'another-owner';
  rerender(<Todos />);
  expect(screen.queryByLabelText('com_ui_todo_name')).not.toBeInTheDocument();
  expect(screen.queryByDisplayValue('Private draft')).not.toBeInTheDocument();
  expect(mockHook).toHaveBeenLastCalledWith('another-owner');
});
it.each([
  ['is loading', { isLoading: true }],
  ['has failed', { isError: true }],
])('does not show the previous user results while the next user read %s', (_state, query) => {
  const ownerState = mockHook();
  mockHook.mockImplementation((userId?: string) =>
    userId === 'owner'
      ? ownerState
      : {
          ...ownerState,
          query,
        },
  );
  const { rerender } = render(<Todos />);
  expect(screen.getByText(item.title)).toBeInTheDocument();

  mockUserId = 'another-owner';
  rerender(<Todos />);

  expect(mockHook).toHaveBeenLastCalledWith('another-owner');
  if ('isError' in query) {
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_todo_read_error');
  } else {
    expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');
  }
  expect(screen.queryByText(item.title)).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_todo_empty')).not.toBeInTheDocument();
});
it('cancels without deleting the stored history', () => {
  render(<Todos />);
  fireEvent.click(screen.getByText('com_ui_cancel'));
  expect(update).toHaveBeenCalledWith({ id: 'one', input: { revision: 0, status: 'cancelled' } });
});

it.each(['new', 'existing'])('blocks status changes while the %s editor is open', (mode) => {
  render(<Todos />);
  fireEvent.click(
    screen.getByRole('button', { name: mode === 'new' ? 'com_ui_todo_add' : 'com_ui_edit' }),
  );
  const row = within(screen.getByText(item.title).closest('li')!);
  const complete = row.getByRole('button', { name: 'com_ui_todo_complete' });
  const cancel = row.getByRole('button', { name: 'com_ui_cancel' });
  expect(complete).toBeDisabled();
  expect(cancel).toBeDisabled();
  fireEvent.click(complete);
  fireEvent.click(cancel);
  expect(update).not.toHaveBeenCalled();
  const form = within(screen.getByLabelText('com_ui_todo_name').closest('form')!);
  fireEvent.click(form.getByRole('button', { name: 'com_ui_cancel' }));
  expect(complete).toBeEnabled();
  expect(cancel).toBeEnabled();
  expect(screen.queryByLabelText('com_ui_todo_name')).not.toBeInTheDocument();
});

it.each(['com_ui_todo_complete', 'com_ui_cancel'])(
  'announces a pending status change from %s and exposes failure',
  async (action) => {
    let rejectUpdate!: (reason: Error) => void;
    update.mockReturnValueOnce(
      new Promise<typeof item>((_resolve, reject) => {
        rejectUpdate = reject;
      }),
    );
    mockHook.mockImplementation(function usePendingStatusTodos() {
      const mutation = useMutation<typeof item, Error, { id: string; input: TodoEdit }>((input) =>
        update(input),
      );
      return {
        query: { isSuccess: true, data: { pages: [{ items: [item] }] } },
        create: { reset: jest.fn(), mutateAsync: create },
        update: mutation,
      };
    });
    const client = new QueryClient({
      defaultOptions: { mutations: { retry: false, cacheTime: 0 } },
      logger: { log: console.log, warn: console.warn, error: jest.fn() },
    });
    render(
      <QueryClientProvider client={client}>
        <Todos />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: action }));
    expect(await screen.findByRole('status')).toHaveTextContent('com_ui_saving');
    expect(screen.getByRole('button', { name: 'com_ui_todo_complete' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'com_ui_cancel' })).toBeDisabled();
    await act(async () => rejectUpdate(new Error('revision conflict')));
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_todo_save_error');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: action })).toBeEnabled();
    expect(screen.getByText('com_ui_todo_status_pending')).toBeInTheDocument();
    client.clear();
  },
);
it('keeps the editor open when saving fails', async () => {
  create.mockRejectedValue(new Error('write failed'));
  render(<Todos />);
  fireEvent.click(screen.getByText('com_ui_todo_add'));
  fireEvent.change(screen.getByLabelText('com_ui_todo_name'), { target: { value: 'Report' } });
  fireEvent.change(screen.getByLabelText('com_ui_todo_purpose'), {
    target: { value: 'Collect report' },
  });
  fireEvent.change(screen.getByLabelText('com_ui_todo_time'), {
    target: { value: '2026-10-08T15:00' },
  });
  fireEvent.click(screen.getByText('com_ui_save'));
  await waitFor(() => expect(create).toHaveBeenCalled());
  expect(screen.getByLabelText('com_ui_todo_name')).toHaveValue('Report');
});
it('keeps a revision-conflicted reminder draft open and blocks resubmission', async () => {
  const state = mockHook();
  mockHook.mockReturnValue({
    ...state,
    update: {
      ...state.update,
      isError: true,
      error: Object.assign(new Error('stale revision'), { status: 409 }),
    },
  });
  render(<Todos />);
  fireEvent.click(screen.getByText('com_ui_edit'));
  fireEvent.change(screen.getByLabelText('com_ui_todo_name'), {
    target: { value: 'Updated report' },
  });
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_todo_revision_conflict');
  expect(screen.getByLabelText('com_ui_todo_name')).toHaveValue('Updated report');
  expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeDisabled();
  fireEvent.submit(screen.getByLabelText('com_ui_todo_name').closest('form')!);
  expect(update).not.toHaveBeenCalled();
});
it('does not send a request when the submitted time is invalid', async () => {
  render(<Todos />);
  fireEvent.click(screen.getByText('com_ui_todo_add'));
  fireEvent.submit(screen.getByLabelText('com_ui_todo_time').closest('form')!);
  expect(create).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_todo_invalid_time');
});

it('links a Work-Order-only reminder to that exact Group and Work Order', () => {
  const linkedItem = { ...item, work: { groupId: '764', workOrderId: '81' } };
  mockHook.mockReturnValue({
    query: { isSuccess: true, data: { pages: [{ items: [linkedItem] }] } },
    create: { reset: jest.fn(), mutateAsync: create },
    update: { reset: jest.fn(), mutateAsync: update, mutate: update },
  });
  render(<Todos />);
  expect(screen.getByRole('link', { name: 'com_ui_todo_open_work_order' })).toHaveAttribute(
    'href',
    '/work-orders/764/81',
  );
});

it.each(['new', 'existing'])(
  'preserves an unsaved %s editor when Add or Edit is clicked',
  (mode) => {
    const state = mockHook();
    state.query.data.pages[0].items.push({ ...item, id: 'two', title: 'Second reminder' });
    render(<Todos />);
    const add = screen.getByRole('button', { name: 'com_ui_todo_add' });
    const edits = screen.getAllByRole('button', { name: 'com_ui_edit' });
    fireEvent.click(mode === 'new' ? add : edits[0]);
    fireEvent.change(screen.getByLabelText('com_ui_todo_name'), {
      target: { value: 'Unsaved title' },
    });
    fireEvent.change(screen.getByLabelText('com_ui_todo_purpose'), {
      target: { value: 'Unsaved purpose' },
    });
    fireEvent.change(screen.getByLabelText('com_ui_todo_time'), {
      target: { value: '2026-10-09T15:00' },
    });
    expect(add).toBeDisabled();
    for (const edit of edits) expect(edit).toBeDisabled();
    fireEvent.click(add);
    fireEvent.click(edits[1]);
    expect(screen.getByLabelText('com_ui_todo_name')).toHaveValue('Unsaved title');
    expect(screen.getByLabelText('com_ui_todo_purpose')).toHaveValue('Unsaved purpose');
    expect(screen.getByLabelText('com_ui_todo_time')).toHaveValue('2026-10-09T15:00');
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    const form = screen.getByLabelText('com_ui_todo_name').closest('form')!;
    fireEvent.click(form.querySelector('button[type="button"]')!);
    expect(add).toBeEnabled();
    for (const edit of edits) expect(edit).toBeEnabled();
    fireEvent.click(edits[1]);
    expect(screen.getByLabelText('com_ui_todo_name')).toHaveValue('Second reminder');
  },
);

it.each([
  ['new', 'success'],
  ['existing', 'success'],
  ['new', 'failure'],
  ['existing', 'failure'],
])('locks inputs during a delayed %s save and restores correctly on %s', async (mode, outcome) => {
  let resolveSave!: (value: typeof item) => void;
  let rejectSave!: (reason: Error) => void;
  const pending = new Promise<typeof item>((resolve, reject) => {
    resolveSave = resolve;
    rejectSave = reject;
  });
  const save = mode === 'new' ? create : update;
  save.mockReturnValue(pending);
  mockHook.mockImplementation(function useDelayedTodos() {
    const createMutation = useMutation<typeof item, Error, TodoInput>((input) => create(input));
    const updateMutation = useMutation<typeof item, Error, { id: string; input: TodoEdit }>(
      (input) => update(input),
    );
    return {
      query: { isSuccess: true, data: { pages: [{ items: [item] }] } },
      create: createMutation,
      update: updateMutation,
    };
  });
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false, cacheTime: 0 } },
    logger: { log: console.log, warn: console.warn, error: jest.fn() },
  });
  render(
    <QueryClientProvider client={client}>
      <Todos />
    </QueryClientProvider>,
  );
  fireEvent.click(
    screen.getByRole('button', { name: mode === 'new' ? 'com_ui_todo_add' : 'com_ui_edit' }),
  );
  const title = screen.getByLabelText('com_ui_todo_name');
  const purpose = screen.getByLabelText('com_ui_todo_purpose');
  const time = screen.getByLabelText('com_ui_todo_time');
  fireEvent.change(title, { target: { value: 'Submitted title' } });
  fireEvent.change(purpose, { target: { value: 'Submitted purpose' } });
  fireEvent.change(time, { target: { value: '2026-10-09T15:00' } });
  const form = title.closest('form')!;
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_save' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(title).toBeDisabled());
  expect(purpose).toBeDisabled();
  expect(time).toBeDisabled();
  expect(screen.getByRole('button', { name: 'com_ui_saving' })).toBeDisabled();
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_saving');
  expect(form.querySelector('button[type="button"]')).toBeDisabled();
  const user = userEvent.setup();
  await user.type(title, ' later edit');
  await user.type(purpose, ' later edit');
  await user.type(time, '2026-10-10T15:00');
  expect(title).toHaveValue('Submitted title');
  expect(purpose).toHaveValue('Submitted purpose');
  expect(time).toHaveValue('2026-10-09T15:00');
  fireEvent.submit(form);
  expect(save).toHaveBeenCalledTimes(1);
  const fields = { title: 'Submitted title', purpose: 'Submitted purpose' };
  expect(save).toHaveBeenCalledWith(
    mode === 'new'
      ? expect.objectContaining(fields)
      : { id: item.id, input: expect.objectContaining({ revision: 0, ...fields }) },
  );
  await act(async () => {
    if (outcome === 'success') resolveSave(item);
    else rejectSave(new Error('write failed'));
  });
  if (outcome === 'success') {
    await waitFor(() =>
      expect(screen.queryByLabelText('com_ui_todo_name')).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'com_ui_todo_add' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'com_ui_edit' })).toBeEnabled();
  } else {
    await waitFor(() => expect(title).toBeEnabled());
    expect(purpose).toBeEnabled();
    expect(time).toBeEnabled();
    expect(title).toHaveValue('Submitted title');
    expect(purpose).toHaveValue('Submitted purpose');
    expect(time).toHaveValue('2026-10-09T15:00');
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_todo_save_error');
    expect(screen.getByRole('button', { name: 'com_ui_save' })).toBeEnabled();
    expect(form.querySelector('button[type="button"]')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'com_ui_todo_add' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'com_ui_edit' })).toBeDisabled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    fireEvent.click(within(form).getByRole('button', { name: 'com_ui_cancel' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.queryByLabelText('com_ui_todo_name')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'com_ui_todo_complete' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'com_ui_cancel' })).toBeEnabled();
  }
  expect(screen.queryByRole('status')).not.toBeInTheDocument();
  client.clear();
});
