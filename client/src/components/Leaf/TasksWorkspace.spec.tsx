import { fireEvent, render, screen, within } from '@testing-library/react';
import type { LeafWorkTask, LeafTaskConversationsResponse } from 'librechat-data-provider';
import type { ComponentProps, ReactNode } from 'react';
import TasksWorkspace from './TasksWorkspace';

jest.mock('~/components/Chat/Menus/OpenSidebar', () => ({
  __esModule: true,
  default: ({ className, testId }: { className?: string; testId?: string }) => (
    <button aria-label="com_nav_open_sidebar" className={className} data-testid={testId} />
  ),
}));

const mockAuth = jest.fn();
const mockCanReadWorkOrders = jest.fn(() => true);
const mockCanUpdateTasks = jest.fn(() => true);
const mockContext = jest.fn();
const mockRoom = jest.fn();
const mockTasks = jest.fn();
const mockAttempts = jest.fn();
const mockTask = jest.fn();
const mockTaskChats = jest.fn();
const mockCapture = jest.fn();
const mockRelated = jest.fn();
const mockRelation = jest.fn();
const mockParams = jest.fn();
const mockSearch = jest.fn();
const mockNavigate = jest.fn();
const mockLink = jest.fn();
const mockUnlink = jest.fn();

jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useParams: () => mockParams(),
  useSearchParams: () => [mockSearch()],
  Link: ({ to, children, ...props }: { to: string; children: ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  Navigate: () => null,
}));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => mockAuth() }));
jest.mock('~/components/Leaf/FeatureAccess', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) =>
    mockCanReadWorkOrders() ? <>{children}</> : <p role="alert" />,
  useFeatureAccess: () => mockCanReadWorkOrders(),
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({
  __esModule: true,
  default: () => mockCanUpdateTasks(),
}));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string, values?: { count?: number; id?: string }) => {
    if (values?.id) return `${key}:${values.id}`;
    if (values?.count !== undefined) return `${key}:${String(values.count)}`;
    return key;
  },
}));
jest.mock('~/data-provider/Leaf', () => ({
  useLeafLifecycle: (accountId: string) => {
    if (accountId !== mockAuth().user.id) throw new Error('LEAF_LIFECYCLE_OWNER_MISSING');
    return { accountId, context: mockContext() };
  },
  useLeafConversationRoom: () => mockRoom(),
  useLeafWorkTasks: (...args: unknown[]) => mockTasks(...args),
  useLeafWorkAttempts: (...args: unknown[]) => mockAttempts(...args),
  useLeafWorkTask: (...args: unknown[]) => mockTask(...args),
  useLeafTaskConversations: (...args: unknown[]) => mockTaskChats(...args),
  useCaptureLeafWork: (...args: unknown[]) => mockCapture(...args),
  useLeafRelatedWork: () => mockRelated(),
  useLeafWorkRelation: () => mockRelation(),
}));
jest.mock('~/data-provider/Leaf/system', () => ({
  useLeafSystemWorkTasks: (...args: unknown[]) => mockTasks(...args),
  useLeafSystemWorkTask: (...args: unknown[]) => mockTask(...args),
}));
jest.mock('./TaskDetail', () => ({
  __esModule: true,
  default: ({ task }: { task: LeafWorkTask }) => <article>{task.name}</article>,
}));
jest.mock('./TaskEditor', () => ({
  __esModule: true,
  default: () => <button type="button" data-testid="task-edit-entry" />,
}));
jest.mock('./TaskSubtasks', () => ({
  __esModule: true,
  default: ({ task }: { task: LeafWorkTask }) => (
    <article data-testid="task-subtasks">{task.name}</article>
  ),
}));
jest.mock('~/utils', () =>
  jest.requireActual<typeof import('../../../../packages/client/src/utils/utils')>(
    '../../../../packages/client/src/utils/utils',
  ),
);
jest.mock('@librechat/client', () => ({
  ...jest.requireActual<typeof import('../../../../packages/client/src/components/Table')>(
    '../../../../packages/client/src/components/Table',
  ),
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<'button'> & { variant?: string; size?: string }) => <button {...props} />,
  Input: (props: ComponentProps<'input'>) => <input {...props} />,
  Label: (props: ComponentProps<'label'>) => <label {...props} />,
  Select: ({
    children,
    value,
    onValueChange,
  }: {
    children: ReactNode;
    value: string;
    onValueChange: (value: string) => void;
  }) => (
    <select
      aria-label={value === 'mine' || value === 'all' ? 'Assignment' : 'Group'}
      value={value}
      onChange={(event) => onValueChange(event.target.value)}
    >
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => (
    <option value={value}>{children}</option>
  ),
}));

const task: LeafWorkTask = {
  capture_id: 'capture-1',
  group_id: '764',
  task_id: 2061,
  name: 'Repair',
  status: 'Open',
  house_id: null,
  complaint_id: null,
  task_payload: { description: 'Repair request' },
  source_payload: { assigned_admin: null },
  source_tool: 'get_ai_task_details',
  source_read_at: '2026-09-30T00:00:00Z',
  captured_at: '2026-09-30T00:00:01Z',
  completeness: 'bounded_exact_id',
  subtask_count: 0,
  subtasks_may_be_truncated: false,
  subtasks: [],
};
const room = {
  type: 'single',
  groupIds: ['764'],
  state: 'READY',
  updatedAt: '2026-09-30T00:00:00Z',
};

test('Task route opens Subtasks by default, not the Task detail view', () => {
  mockParams.mockReturnValue({ groupId: '764', taskId: '2061' });
  render(<TasksWorkspace />);
  expect(screen.getByTestId('task-subtasks')).toHaveTextContent('Repair');
});

test('explicit details query keeps the independent Task detail view', () => {
  mockParams.mockReturnValue({ groupId: '764', taskId: '2061' });
  mockSearch.mockReturnValue(new URLSearchParams('view=details&chat=source-chat'));
  render(<TasksWorkspace />);
  expect(screen.queryByTestId('task-subtasks')).toBeNull();
  expect(screen.getByRole('article')).toHaveTextContent('Repair');
});

beforeEach(() => {
  localStorage.clear();
  mockCanReadWorkOrders.mockReturnValue(true);
  mockCanUpdateTasks.mockReturnValue(true);
  mockCapture.mockReturnValue({
    mutate: jest.fn(),
    isLoading: false,
    isError: false,
    isSuccess: false,
  });
  mockAuth.mockReturnValue({ user: { id: 'A', provider: 'leaf' } });
  mockParams.mockReturnValue({});
  mockSearch.mockReturnValue(new URLSearchParams());
  mockContext.mockReturnValue({
    data: {
      accountId: 'A',
      groups: [
        {
          groupId: '764',
          name: 'Group 764',
          state: 'FRESH',
          snapshot: { capturedAt: new Date().toISOString() },
        },
      ],
      room,
      sessionExpiresAt: new Date(Date.now() + 3600000).toISOString(),
      cacheMaxAgeMs: 7200000,
    },
    locked: false,
  });
  mockRoom.mockReturnValue({ data: room, error: null });
  mockTasks.mockReturnValue({
    data: {
      tasks: [task],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    },
    isLoading: false,
    isError: false,
  });
  mockAttempts.mockReturnValue({
    data: { completeness: 'bounded_capture_attempts', attempts: [] },
    isLoading: false,
    isError: false,
    isSuccess: true,
  });
  mockTask.mockReturnValue({
    data: task,
    isLoading: false,
    isError: false,
    isSuccess: true,
  });
  mockTaskChats.mockReturnValue({
    data: {
      groupId: '764',
      taskId: 2061,
      page: {
        unit: 'conversation_candidates',
        limit: 25,
        offset: 0,
        candidateTotal: 0,
        hasMore: false,
      },
      conversations: [],
    } satisfies LeafTaskConversationsResponse,
    isLoading: false,
    isError: false,
    isSuccess: true,
  });
  mockRelated.mockReturnValue({
    data: { tasks: [] },
    isLoading: false,
    isError: false,
  });
  mockRelation.mockReturnValue({
    link: { mutate: mockLink, isLoading: false, isError: false },
    unlink: { mutate: mockUnlink, isLoading: false, isError: false },
  });
});

test('empty assigned-to-me results do not claim the Group has no Tasks', () => {
  mockTasks.mockReturnValue({
    data: {
      tasks: [],
      sourceCompleteness: 'complete',
      page: { unit: 'tasks', limit: 25, offset: 0, total: 0, hasMore: false },
    },
    isLoading: false,
    isError: false,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  expect(screen.getByText('com_ui_leaf_group_work_empty_filtered')).toBeInTheDocument();
  expect(screen.getByText('com_ui_leaf_tasks_assignment_unverified')).toBeInTheDocument();
  expect(screen.queryByText('com_ui_leaf_group_work_empty')).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: 'Assignment' }), {
    target: { value: 'all' },
  });
  expect(screen.queryByText('com_ui_leaf_tasks_assignment_unverified')).toBeNull();
});

test('warns that assignment coverage may be incomplete even when matching Tasks exist', () => {
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  expect(screen.getByText('Repair')).toBeInTheDocument();
  expect(screen.getByText('com_ui_leaf_tasks_assignment_unverified')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('combobox', { name: 'Assignment' }), {
    target: { value: 'all' },
  });
  expect(screen.queryByText('com_ui_leaf_tasks_assignment_unverified')).toBeNull();
});

test('requires explicit Group selection before listing the shared Task snapshot', () => {
  render(<TasksWorkspace />);
  expect(mockTasks).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  expect(mockTasks).toHaveBeenCalledWith('A', '764', '', 0, undefined, 'mine');
  expect(mockAttempts).toHaveBeenCalledWith('A', '764');
  expect(screen.getByText('com_ui_leaf_group_tasks_index_scope')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'com_ui_leaf_work_sync' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_task_id:2061' }));
  expect(mockNavigate).toHaveBeenCalledWith('/tasks/764/2061');
});

test('defaults Task assignment to the current user and allows viewing all assignments', () => {
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  expect(mockTasks).toHaveBeenLastCalledWith('A', '764', '', 0, undefined, 'mine');
  fireEvent.change(screen.getByRole('combobox', { name: 'Assignment' }), {
    target: { value: 'all' },
  });
  expect(mockTasks).toHaveBeenLastCalledWith('A', '764', '', 0, undefined, 'all');
});

test('restores the last Group when returning to Tasks without trusting an unavailable Group', () => {
  const first = render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  expect(localStorage.getItem('leaf:tasks:selected-group:v1:A')).toBe('764');
  first.unmount();

  mockTasks.mockClear();
  const second = render(<TasksWorkspace />);
  expect((screen.getByRole('combobox', { name: 'Group' }) as HTMLSelectElement).value).toBe('764');
  expect(mockTasks).toHaveBeenCalledWith('A', '764', '', 0, undefined, 'mine');
  second.unmount();

  localStorage.setItem('leaf:tasks:selected-group:v1:A', 'not-authorized');
  mockTasks.mockClear();
  render(<TasksWorkspace />);
  expect(mockTasks).not.toHaveBeenCalled();
  expect(screen.getByText('com_ui_leaf_tasks_explicit_group')).toBeTruthy();
});

test('does not offer unsupported Group-wide synchronization', () => {
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  expect(screen.queryByRole('button', { name: 'com_ui_leaf_work_sync' })).toBeNull();
  expect(screen.getByText('com_ui_leaf_group_tasks_index_scope')).toBeTruthy();
});

test('Task index uses a compact accessible table with source columns and detail actions', () => {
  mockTasks.mockReturnValue({
    data: {
      tasks: [{ ...task, task_payload: { priority: 'High' } }],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    },
    isLoading: false,
    isError: false,
  });
  mockSearch.mockReturnValue(new URLSearchParams('chat=source-chat'));
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  const table = screen.getByRole('table', { name: 'com_ui_leaf_tasks_title' });
  expect(table).toHaveAttribute('aria-describedby', 'leaf-task-index-scope');
  expect(table).toHaveClass('w-max', 'min-w-full');
  const headers = within(table).getAllByRole('columnheader');
  expect(headers.map((header) => header.textContent)).toEqual([
    'com_ui_leaf_tasks_column_id',
    'com_ui_wo_name',
    'com_ui_leaf_tasks_column_status',
    'com_ui_leaf_tasks_column_priority',
    'com_ui_work_created_datetime',
    'com_ui_work_target_datetime',
    'com_ui_leaf_tasks_column_subtasks',
    'com_ui_leaf_tasks_column_work_orders',
    'com_ui_leaf_tasks_column_actions',
  ]);
  headers.forEach((header) => expect(header).toHaveAttribute('scope', 'col'));
  expect(within(table).getAllByRole('row')).toHaveLength(2);
  expect(within(table).getByRole('rowheader')).toHaveAttribute('scope', 'row');
  expect(within(table).getByText('High')).toBeVisible();
  expect(table.querySelector('time')).toBeNull();
  const scroller = screen.getByRole('region', {
    name: 'com_ui_leaf_tasks_title',
  });
  expect(scroller).toHaveAttribute('tabindex', '0');
  expect(scroller).toHaveClass('overflow-x-auto');
  expect(scroller).not.toHaveClass('border');
  expect(within(table).getByRole('link', { name: 'Repair' })).toHaveAttribute(
    'href',
    '/tasks/764/2061?chat=source-chat',
  );
  expect(within(table).getByRole('link', { name: 'Repair' })).toHaveAttribute('title', 'Repair');
  expect(within(table).getByRole('link', { name: 'Repair' })).toHaveClass('truncate');
  expect(screen.getByText('com_ui_leaf_tasks_result_count:1')).toBeVisible();
  const disclosure = screen.getByText('com_ui_leaf_work_attempts_title').closest('details');
  expect(disclosure).not.toHaveAttribute('open');
  expect(table.compareDocumentPosition(disclosure!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  fireEvent.click(
    within(table).getByRole('button', {
      name: 'com_ui_details com_ui_leaf_work_task_id:2061',
    }),
  );
  expect(mockNavigate).toHaveBeenCalledWith('/tasks/764/2061?view=details&chat=source-chat');
});

test('Task index hides Work Order details when Work Order read access is absent', () => {
  mockCanReadWorkOrders.mockReturnValue(false);
  mockTasks.mockReturnValue({
    data: {
      tasks: [
        {
          ...task,
          subtasks: [{ subtask_id: 12, work_order_id: 81, source_order: 0, payload: {} }],
        },
      ],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    },
    isLoading: false,
    isError: false,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  const table = screen.getByRole('table', { name: 'com_ui_leaf_tasks_title' });
  expect(table.querySelector('th')).toBeTruthy();
  expect(screen.queryByText('com_ui_leaf_tasks_column_work_orders')).toBeNull();
  expect(
    screen.queryByRole('link', {
      name: 'com_ui_leaf_work_order_detail_link:81',
    }),
  ).toBeNull();
});

test('Task index shows invalid Work Order references without linking or hiding them', () => {
  mockTasks.mockReturnValue({
    data: {
      tasks: [
        {
          ...task,
          subtasks: [
            { subtask_id: 12, work_order_id: -4, source_order: 0, payload: {} },
            { subtask_id: 13, work_order_id: 0, source_order: 1, payload: {} },
            {
              subtask_id: 14,
              work_order_id: 1.5,
              source_order: 2,
              payload: {},
            },
            {
              subtask_id: 15,
              work_order_id: Number.MAX_SAFE_INTEGER + 1,
              source_order: 3,
              payload: {},
            },
          ],
        },
      ],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    },
    isLoading: false,
    isError: false,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });

  const table = screen.getByRole('table', { name: 'com_ui_leaf_tasks_title' });
  expect(within(table).getAllByText('com_ui_leaf_work_order_invalid_reference')).toHaveLength(3);
  expect(
    within(table).getByText('com_ui_leaf_work_order_unresolved_zero_card'),
  ).toBeInTheDocument();
  expect(
    within(table).queryByRole('link', {
      name: 'com_ui_leaf_work_order_detail_link:-4',
    }),
  ).not.toBeInTheDocument();
  expect(
    within(table).queryByRole('link', {
      name: 'com_ui_leaf_work_order_detail_link:1.5',
    }),
  ).not.toBeInTheDocument();
  expect(
    within(table).queryByRole('link', {
      name: `com_ui_leaf_work_order_detail_link:${Number.MAX_SAFE_INTEGER + 1}`,
    }),
  ).not.toBeInTheDocument();
});

test('Task index shows source creation and target timestamps, not capture timestamps', () => {
  mockTasks.mockReturnValue({
    data: {
      tasks: [
        {
          ...task,
          task_payload: {
            entry_date: '2026-10-01 09:15:00',
            end_date: '2026-10-12 17:00:00',
          },
        },
      ],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    },
    isLoading: false,
    isError: false,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  const table = screen.getByRole('table', { name: 'com_ui_leaf_tasks_title' });
  expect(within(table).getByText('2026-10-01 09:15:00')).toBeVisible();
  expect(within(table).getByText('2026-10-12 17:00:00')).toBeVisible();
  expect(table).not.toHaveTextContent(task.source_read_at);
  expect(table).not.toHaveTextContent(task.captured_at);
});

test.each([undefined, null])(
  'Task rows keep missing source fields blank and do not reinterpret urgency as priority (%s)',
  (priority) => {
    mockTasks.mockReturnValue({
      data: {
        tasks: [
          {
            ...task,
            name: null,
            status: null,
            source_read_at: '',
            task_payload: {
              ...(priority === null ? { priority } : {}),
              clause_urgency_level: 'U1',
            },
          },
        ],
        page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
      },
      isLoading: false,
      isError: false,
    });
    render(<TasksWorkspace />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
      target: { value: '764' },
    });
    const row = screen.getByRole('rowheader').closest('tr');
    if (!row) throw new Error('TASK_ROW_REQUIRED');
    const cells = within(row).getAllByRole('cell');
    for (const index of [0, 1, 2]) expect(cells[index].textContent).toBe('');
    expect(screen.queryByText('U1')).toBeNull();
    expect(row.querySelector('time')).toBeNull();
    expect(within(row).getByLabelText('com_ui_leaf_work_captured_subtasks:0')).toHaveTextContent(
      '0',
    );
  },
);

test('Task filter submission sends search and source status together, resets pagination, and clears status explicitly', () => {
  mockTasks.mockReturnValue({
    data: {
      tasks: [task],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 26, hasMore: true },
    },
    isLoading: false,
    isError: false,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_next' }));
  expect(mockTasks).toHaveBeenLastCalledWith('A', '764', '', 25, undefined, 'mine');
  fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_wo_search' }), {
    target: { value: '  valve  ' },
  });
  fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_leaf_tasks_column_status' }), {
    target: { value: '  pending  ' },
  });
  expect(mockTasks).toHaveBeenLastCalledWith('A', '764', '', 25, undefined, 'mine');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_search' }));
  expect(mockTasks).toHaveBeenLastCalledWith('A', '764', 'valve', 0, 'pending', 'mine');
  expect(screen.getByText('Repair')).toBeVisible();
  fireEvent.change(screen.getByRole('textbox', { name: 'com_ui_leaf_tasks_column_status' }), {
    target: { value: '' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_search' }));
  expect(mockTasks).toHaveBeenLastCalledWith('A', '764', 'valve', 0, undefined, 'mine');
});

test('Task index does not show an assignment coverage result while loading', () => {
  mockTasks.mockReturnValue({
    data: undefined,
    isLoading: true,
    isError: false,
    refetch: jest.fn(),
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  expect(screen.getByText('com_ui_loading')).toBeInTheDocument();
  expect(screen.queryByText('com_ui_leaf_tasks_assignment_unverified')).toBeNull();
});

test('Task index hides cached rows and pagination after a failed read instead of showing an authorized-looking table', () => {
  mockTasks.mockReturnValue({
    data: {
      tasks: [task],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 26, hasMore: true },
    },
    isLoading: false,
    isError: true,
    refetch: jest.fn(),
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_work_error');
  expect(screen.queryByRole('table')).toBeNull();
  expect(screen.queryByText('Repair')).toBeNull();
  expect(screen.queryByText('com_ui_leaf_tasks_assignment_unverified')).toBeNull();
  expect(screen.queryByRole('button', { name: 'com_ui_leaf_work_next' })).toBeNull();
});

test('Task rows count only captured Subtask records and show unique positive Work Order references', () => {
  mockTasks.mockReturnValue({
    data: {
      tasks: [
        {
          ...task,
          subtask_count: 99,
          subtasks: [
            {
              subtask_id: 1,
              work_order_id: 1142,
              source_order: 0,
              payload: {},
            },
            {
              subtask_id: 2,
              work_order_id: null,
              source_order: 1,
              payload: {},
            },
            {
              subtask_id: 3,
              work_order_id: 1142,
              source_order: 2,
              payload: {},
            },
            { subtask_id: 4, work_order_id: 220, source_order: 3, payload: {} },
          ],
        },
      ],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    },
    isLoading: false,
    isError: false,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });

  expect(screen.getByLabelText('com_ui_leaf_work_captured_subtasks:4')).toHaveTextContent('4');
  expect(screen.getByText('com_ui_leaf_work_order_reference_count:2')).toBeTruthy();
  expect(
    screen
      .getByRole('link', { name: 'com_ui_leaf_work_order_detail_link:1142' })
      .getAttribute('href'),
  ).toBe('/work-orders/764/1142?task=2061');
  expect(
    screen.getByRole('link', {
      name: 'com_ui_leaf_work_order_detail_link:1142',
    }),
  ).toHaveTextContent('com_ui_leaf_work_order_group:1142');
  expect(
    screen.getByRole('link', {
      name: 'com_ui_leaf_work_order_detail_link:1142',
    }),
  ).toHaveClass('whitespace-nowrap');
  expect(
    screen
      .getByRole('link', { name: 'com_ui_leaf_work_order_detail_link:220' })
      .getAttribute('href'),
  ).toBe('/work-orders/764/220?task=2061');
  expect(
    screen.getAllByRole('link', {
      name: /com_ui_leaf_work_order_detail_link:/,
    }),
  ).toHaveLength(2);
  expect(screen.getByRole('link', { name: 'Repair' })).toHaveAttribute('href', '/tasks/764/2061');
});

test('Work Order source value 0 is shown as unresolved and never linked', () => {
  mockTasks.mockReturnValue({
    data: {
      tasks: [
        {
          ...task,
          subtasks: [{ subtask_id: 12, work_order_id: 0, source_order: 0, payload: {} }],
        },
      ],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    },
    isLoading: false,
    isError: false,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });

  expect(screen.getByText('com_ui_leaf_work_order_reference_count:0')).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_work_order_unresolved_zero_card')).toBeTruthy();
  expect(
    screen.queryByRole('link', {
      name: /com_ui_leaf_work_order_detail_link:/,
    }),
  ).toBeNull();
});

test('Task rows mark Subtask data as possibly truncated without changing the captured count', () => {
  mockTasks.mockReturnValue({
    data: {
      tasks: [
        {
          ...task,
          subtask_count: 20,
          subtasks_may_be_truncated: true,
          subtasks: [
            { subtask_id: 12, work_order_id: 45, source_order: 0, payload: {} },
            {
              subtask_id: 13,
              work_order_id: null,
              source_order: 1,
              payload: {},
            },
          ],
        },
      ],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    },
    isLoading: false,
    isError: false,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });

  expect(screen.getByLabelText('com_ui_leaf_work_captured_subtasks:2')).toHaveTextContent('2');
  expect(screen.getByText('com_ui_leaf_work_subtasks_truncated')).toBeTruthy();
  const count = screen.getByLabelText('com_ui_leaf_work_captured_subtasks:2');
  expect(count).toHaveAttribute('aria-describedby', 'leaf-task-subtask-scope');
  expect(count).toHaveTextContent('2*');
  expect(count.closest('td')).not.toHaveTextContent('com_ui_leaf_work_subtasks_truncated');
  expect(
    screen.getByText('com_ui_leaf_work_subtasks_truncated').closest('details'),
  ).not.toHaveAttribute('open');
});

test('Task refresh uses the read hook and leaves the Work Orders-style list in place', () => {
  const refetch = jest.fn();
  mockTasks.mockReturnValue({
    data: {
      tasks: [task],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    },
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_refresh' }));
  expect(refetch).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('table', { name: 'com_ui_leaf_tasks_title' })).toBeVisible();
  expect(screen.getByRole('link', { name: 'Repair' })).toHaveAttribute('href', '/tasks/764/2061');
});

test('truncated Subtask descriptions appear once below the list, not in every row', () => {
  mockTasks.mockReturnValue({
    data: {
      tasks: [task, { ...task, task_id: 2062, capture_id: 'capture-2', name: 'Inspect' }].map(
        (entry) => ({ ...entry, subtasks_may_be_truncated: true }),
      ),
      page: { unit: 'tasks', limit: 25, offset: 0, total: 2, hasMore: false },
    },
    isLoading: false,
    isError: false,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  expect(screen.getAllByText('com_ui_leaf_work_subtasks_truncated')).toHaveLength(1);
  expect(screen.getAllByLabelText('com_ui_leaf_work_captured_subtasks:0')).toHaveLength(2);
});

test('recent capture history shows scope, outcome, Task ID, diagnostic, and timestamp', () => {
  mockAttempts.mockReturnValue({
    data: {
      completeness: 'bounded_capture_attempts',
      attempts: [
        {
          task_id: 2061,
          outcome: 'captured',
          capture_id: 'capture-1',
          error_code: null,
          attempted_at: '2026-09-30T00:00:00.000Z',
        },
        {
          task_id: 2062,
          outcome: 'failed',
          capture_id: null,
          error_code: 'WORK_SOURCE_NOT_VERIFIED',
          attempted_at: '2026-09-29T00:00:00.000Z',
        },
      ],
    },
    isLoading: false,
    isError: false,
    isSuccess: true,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });

  expect(screen.getByText('com_ui_leaf_work_attempts_title')).toBeTruthy();
  const disclosure = screen.getByText('com_ui_leaf_work_attempts_title').closest('details');
  expect(disclosure).not.toHaveAttribute('open');
  expect(screen.getByRole('button', { name: 'com_ui_leaf_work_task_id:2061' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_task_id:2061' }));
  expect(mockNavigate).toHaveBeenCalledWith('/tasks/764/2061');
  fireEvent.click(screen.getByText('com_ui_leaf_work_attempts_title'));
  expect(disclosure).toHaveAttribute('open');
  expect(screen.getByText('com_ui_leaf_work_attempts_scope')).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_work_attempt_captured')).toBeTruthy();
  expect(screen.getByText('com_ui_leaf_work_attempt_failed')).toBeTruthy();
  const history = within(screen.getByRole('region', { name: 'com_ui_leaf_work_attempts_title' }));
  expect(history.getByText('com_ui_leaf_work_task_id:2061')).toBeTruthy();
  expect(history.getByText('com_ui_leaf_work_task_id:2062')).toBeTruthy();
  expect(screen.getByText('WORK_SOURCE_NOT_VERIFIED')).toBeTruthy();
  expect(
    Array.from(history.getAllByRole('listitem')).flatMap((node) =>
      Array.from(node.querySelectorAll('time')).map((time) => time.getAttribute('datetime')),
    ),
  ).toEqual(['2026-09-30T00:00:00.000Z', '2026-09-29T00:00:00.000Z']);
});

test('100 capture attempts stay collapsed without hiding Tasks or blocking navigation', () => {
  mockAttempts.mockReturnValue({
    data: {
      completeness: 'bounded_capture_attempts',
      attempts: Array.from({ length: 100 }, (_, index) => ({
        task_id: 3000 + index,
        outcome: 'failed',
        capture_id: null,
        error_code: 'WORK_SOURCE_NOT_VERIFIED',
        attempted_at: '2026-09-30T00:00:00.000Z',
      })),
    },
    isSuccess: true,
    isLoading: false,
    isError: false,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  const disclosure = screen.getByText('com_ui_leaf_work_attempts_title').closest('details');
  expect(disclosure).not.toHaveAttribute('open');
  const taskButton = screen.getByRole('button', {
    name: 'com_ui_leaf_work_task_id:2061',
  });
  expect(taskButton).toBeVisible();
  expect(screen.getByText('com_ui_leaf_work_task_id:3000')).not.toBeVisible();
  fireEvent.click(taskButton);
  expect(mockNavigate).toHaveBeenCalledWith('/tasks/764/2061');
  fireEvent.click(screen.getByText('com_ui_leaf_work_attempts_title'));
  expect(disclosure).toHaveAttribute('open');
  const history = screen.getByRole('list', {
    name: 'com_ui_leaf_work_attempts_title',
  });
  expect(within(history).getAllByRole('listitem')).toHaveLength(100);
  expect(screen.getByText('com_ui_leaf_work_task_id:3000')).toBeVisible();
});

test('Task list uses validated server page metadata for total and next-page availability', () => {
  mockTasks.mockReturnValue({
    data: {
      tasks: [task],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 26, hasMore: true },
    },
    isLoading: false,
    isError: false,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });

  expect(screen.getByText('com_ui_leaf_work_page_summary_tasks')).toBeTruthy();
  const next = screen.getByRole('button', { name: 'com_ui_leaf_work_next' });
  expect(next).not.toBeDisabled();
  fireEvent.click(next);
  expect(mockTasks).toHaveBeenLastCalledWith('A', '764', '', 25, undefined, 'mine');
});

test.each([
  [
    'loading',
    { isLoading: true, isError: false, isSuccess: false },
    'status',
    'com_ui_leaf_work_attempts_loading',
  ],
  [
    'error',
    { isLoading: false, isError: true, isSuccess: false },
    'alert',
    'com_ui_leaf_work_attempts_error',
  ],
  [
    'empty',
    { isLoading: false, isError: false, isSuccess: true },
    'status',
    'com_ui_leaf_work_attempts_empty',
  ],
])('recent capture history displays its %s state', (_name, state, role, message) => {
  mockAttempts.mockReturnValue({
    data: { completeness: 'bounded_capture_attempts', attempts: [] },
    ...state,
  });
  render(<TasksWorkspace />);
  fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
    target: { value: '764' },
  });
  fireEvent.click(screen.getByText('com_ui_leaf_work_attempts_title'));
  const history = within(screen.getByRole('region', { name: 'com_ui_leaf_work_attempts_title' }));
  expect(history.getByRole(role)).toHaveTextContent(message);
});

test('sorts Groups naturally and submits the selected source Group ID unchanged', () => {
  mockContext.mockReturnValue({
    data: {
      accountId: 'A',
      groups: [
        {
          groupId: 'g10',
          name: 'Building 10',
          state: 'FRESH',
          snapshot: { capturedAt: new Date().toISOString() },
        },
        {
          groupId: 'g2',
          name: 'Building 2',
          state: 'FRESH',
          snapshot: { capturedAt: new Date().toISOString() },
        },
        {
          groupId: 'area-a',
          name: 'Alpha',
          state: 'FRESH',
          snapshot: { capturedAt: new Date().toISOString() },
        },
      ],
      room,
      sessionExpiresAt: new Date(Date.now() + 3600000).toISOString(),
      cacheMaxAgeMs: 7200000,
    },
    locked: false,
  });

  render(<TasksWorkspace />);

  const selector = screen.getByRole('combobox', { name: 'Group' });
  expect(
    Array.from((selector as HTMLSelectElement).options).map((option) => option.textContent),
  ).toEqual(['', 'Alpha', 'Building 2', 'Building 10']);
  fireEvent.change(selector, { target: { value: 'g2' } });

  expect(mockTasks).toHaveBeenCalledWith('A', 'g2', '', 0, undefined, 'mine');
});

test('detail retains chat return and offers explicit link only for READY bound Group', () => {
  mockParams.mockReturnValue({ groupId: '764', taskId: '2061' });
  mockSearch.mockReturnValue(new URLSearchParams('chat=chat-1'));
  render(<TasksWorkspace />);
  expect(
    screen.getByRole('link', { name: 'com_ui_leaf_tasks_return_chat' }).getAttribute('href'),
  ).toBe('/c/chat-1');
  expect(mockTask).toHaveBeenCalledWith('A', '764', 2061);
  expect(mockTasks).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_tasks_link_chat' }));
  expect(mockLink).toHaveBeenCalledWith({ groupId: '764', taskId: 2061 });
});

test('Task detail keeps edit entry visible and leaves write authorization to the API', () => {
  mockParams.mockReturnValue({ groupId: '764', taskId: '2061' });
  mockSearch.mockReturnValue(new URLSearchParams('view=details&chat=chat-1'));
  mockCanUpdateTasks.mockReturnValue(false);
  render(<TasksWorkspace />);
  expect(screen.getByTestId('task-edit-entry')).toBeVisible();
});

test('Task detail reads the selected Task from the Group-shared snapshot', () => {
  mockParams.mockReturnValue({ groupId: '764', taskId: '2061' });
  render(<TasksWorkspace />);
  expect(mockTask).toHaveBeenCalledWith('A', '764', 2061);
  expect(screen.queryByRole('button', { name: 'com_ui_leaf_tasks_refresh' })).toBeNull();
});

test('Task detail exposes its existing linked chat and opens that conversation', () => {
  mockParams.mockReturnValue({ groupId: '764', taskId: '2061' });
  mockTaskChats.mockReturnValue({
    data: {
      groupId: '764',
      taskId: 2061,
      page: {
        unit: 'conversation_candidates',
        limit: 25,
        offset: 0,
        candidateTotal: 1,
        hasMore: false,
      },
      conversations: [
        {
          conversation_id: '00000000-0000-4000-8000-000000000001',
          linked_at: '2026-09-30T00:00:00Z',
        },
      ],
    } satisfies LeafTaskConversationsResponse,
    isLoading: false,
    isError: false,
    isSuccess: true,
  });

  render(<TasksWorkspace />);

  expect(mockTaskChats).toHaveBeenCalledWith('A', '764', 2061, 0);
  expect(
    screen.getByRole('link', { name: 'com_ui_leaf_task_chat_open:00000000' }).getAttribute('href'),
  ).toBe('/c/00000000-0000-4000-8000-000000000001');
});

test('shows a loading state instead of unavailable while the chat room lookup is pending', () => {
  mockParams.mockReturnValue({ groupId: '764', taskId: '2061' });
  mockSearch.mockReturnValue(new URLSearchParams('view=details&chat=source-chat'));
  mockRoom.mockReturnValue({
    data: undefined,
    error: null,
    isLoading: true,
    isFetching: true,
  });

  render(<TasksWorkspace />);

  expect(
    screen.getAllByRole('status').some((element) => element.textContent === 'com_ui_loading'),
  ).toBe(true);
  expect(screen.queryByText('com_ui_leaf_tasks_link_unavailable')).toBeNull();
});

test('Task detail allows paging past linked records that are no longer accessible', () => {
  mockParams.mockReturnValue({ groupId: '764', taskId: '2061' });
  mockTaskChats.mockReturnValue({
    data: {
      groupId: '764',
      taskId: 2061,
      page: {
        unit: 'conversation_candidates',
        limit: 25,
        offset: 0,
        candidateTotal: 26,
        hasMore: true,
      },
      conversations: [],
    } satisfies LeafTaskConversationsResponse,
    isLoading: false,
    isError: false,
    isSuccess: true,
  });

  render(<TasksWorkspace />);

  expect(screen.getByText('com_ui_leaf_task_chats_unavailable_page')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_next' }));
  expect(mockTaskChats).toHaveBeenLastCalledWith('A', '764', 2061, 25);
});

test('Task details are hidden when an authorization error accompanies cached detail data', () => {
  mockParams.mockReturnValue({ groupId: '764', taskId: '2061' });
  mockTask.mockReturnValue({
    data: task,
    isLoading: false,
    isError: true,
    isSuccess: false,
  });
  mockTaskChats.mockReturnValue({
    data: {
      groupId: '764',
      taskId: 2061,
      page: {
        unit: 'conversation_candidates',
        limit: 25,
        offset: 0,
        candidateTotal: 1,
        hasMore: false,
      },
      conversations: [
        {
          conversation_id: '00000000-0000-4000-8000-000000000001',
          linked_at: '2026-09-30T00:00:00Z',
        },
      ],
    } satisfies LeafTaskConversationsResponse,
    isLoading: false,
    isError: true,
    isSuccess: false,
  });

  render(<TasksWorkspace />);

  expect(screen.getByRole('alert').textContent).toContain('com_ui_leaf_work_error');
  expect(screen.queryByText('Repair')).toBeNull();
  expect(screen.queryByRole('link', { name: 'com_ui_leaf_task_chat_open:00000000' })).toBeNull();
});

test('cached linked-chat rows are hidden when the chat lookup fails', () => {
  mockParams.mockReturnValue({ groupId: '764', taskId: '2061' });
  mockTaskChats.mockReturnValue({
    data: {
      groupId: '764',
      taskId: 2061,
      page: {
        unit: 'conversation_candidates',
        limit: 25,
        offset: 0,
        candidateTotal: 1,
        hasMore: false,
      },
      conversations: [
        {
          conversation_id: '00000000-0000-4000-8000-000000000001',
          linked_at: '2026-09-30T00:00:00Z',
        },
      ],
    } satisfies LeafTaskConversationsResponse,
    isLoading: false,
    isError: true,
    isSuccess: false,
  });

  render(<TasksWorkspace />);

  expect(screen.getByText('Repair')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('com_ui_leaf_task_chats_error');
  expect(screen.queryByRole('link', { name: 'com_ui_leaf_task_chat_open:00000000' })).toBeNull();
});

test('invalid or unavailable Group cannot load Task or link it', () => {
  mockParams.mockReturnValue({ groupId: '999', taskId: '2061' });
  mockSearch.mockReturnValue(new URLSearchParams('chat=chat-1'));
  render(<TasksWorkspace />);
  expect(mockTask).toHaveBeenCalledWith('A', undefined, 2061);
  expect(screen.getByRole('alert').textContent).toContain('com_ui_leaf_tasks_group_unavailable');
  expect(screen.queryByRole('button', { name: 'com_ui_leaf_tasks_link_chat' })).toBeNull();
});

test('an uncaptured exact Task is distinct from a detail request failure', () => {
  mockParams.mockReturnValue({ groupId: '764', taskId: '2062' });
  mockTask.mockReturnValue({
    data: null,
    isLoading: false,
    isError: false,
    isSuccess: true,
  });
  const { rerender } = render(<TasksWorkspace />);
  expect(screen.getByRole('status').textContent).toContain('com_ui_leaf_tasks_exact_unavailable');

  mockTask.mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: true,
    isSuccess: false,
  });
  rerender(<TasksWorkspace />);
  expect(screen.getByRole('alert').textContent).toContain('com_ui_leaf_work_error');
  expect(screen.queryByText('com_ui_leaf_tasks_exact_unavailable')).toBeNull();
});

test('invalid Task ID has its own message instead of a Group error', () => {
  mockParams.mockReturnValue({ groupId: '764', taskId: 'not-a-task' });
  render(<TasksWorkspace />);
  expect(screen.getByRole('alert').textContent).toContain('com_ui_leaf_tasks_invalid_id');
  expect(mockTask).toHaveBeenCalledWith('A', undefined, NaN);
});

test('locked LEAF context hides Task controls and makes no capture query', () => {
  mockContext.mockReturnValue({ data: null, locked: true });
  render(<TasksWorkspace />);
  expect(screen.getByRole('alert').textContent).toContain('com_ui_leaf_session_locked');
  expect(screen.queryByRole('combobox', { name: 'Group' })).toBeNull();
  expect(mockTasks).not.toHaveBeenCalled();
});

test('failed LEAF context hides stale cached Task controls and data', () => {
  const refetch = jest.fn();
  mockContext.mockReturnValue({
    ...mockContext(),
    error: new Error('Context read failed'),
    isError: true,
    isFetching: false,
    refetch,
  });
  render(<TasksWorkspace />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_context_failed');
  expect(screen.queryByRole('combobox', { name: 'Group' })).toBeNull();
  expect(screen.queryByText('Group 764')).toBeNull();
  expect(mockTasks).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'com_ui_retry' })).toBeEnabled();
});

test.each([{}, { groupId: '764', taskId: '2061' }, { groupId: '764', workOrderId: '81' }])(
  'exposes the shared mobile sidebar opener on Tasks route %p',
  (params) => {
    mockParams.mockReturnValue(params);
    render(<TasksWorkspace />);
    const opener = screen.getByRole('button', { name: 'com_nav_open_sidebar' });
    expect(opener).toHaveAttribute('data-testid', 'tasks-open-sidebar-button');
    expect(opener).toHaveClass('md:hidden');
    expect(opener.closest('header')).toContainElement(
      screen.getByRole('heading', { name: 'com_ui_leaf_tasks_title' }),
    );
  },
);

test.each([
  ['context', mockContext, {}, 'com_ui_leaf_context_failed'],
  ['Task list', mockTasks, {}, 'com_ui_leaf_work_error'],
  ['capture attempts', mockAttempts, {}, 'com_ui_leaf_work_attempts_error'],
  ['Task detail', mockTask, { groupId: '764', taskId: '2061' }, 'com_ui_leaf_work_error'],
  ['Task chats', mockTaskChats, { groupId: '764', taskId: '2061' }, 'com_ui_leaf_task_chats_error'],
  [
    'conversation room',
    mockRoom,
    { groupId: '764', taskId: '2061' },
    'com_ui_leaf_tasks_link_unavailable',
  ],
  ['related Tasks', mockRelated, { groupId: '764', taskId: '2061' }, 'com_ui_leaf_related_error'],
] as const)(
  'retries only the failed %s read and disables retries while fetching',
  (_, hook, params, message) => {
    const healthy = hook();
    const refetch = jest.fn();
    const failed = {
      ...healthy,
      data: undefined,
      error: new Error('Read failed'),
      isError: true,
      isSuccess: false,
      isFetching: false,
      refetch,
    };
    const capture = mockCapture();
    hook.mockReturnValue(failed);
    mockParams.mockReturnValue(params);
    mockSearch.mockReturnValue(new URLSearchParams('chat=chat-1'));
    const { rerender } = render(<TasksWorkspace />);
    if (hook === mockTasks || hook === mockAttempts) {
      fireEvent.change(screen.getByRole('combobox', { name: 'Group' }), {
        target: { value: '764' },
      });
    }
    if (hook === mockAttempts) {
      fireEvent.click(screen.getByText('com_ui_leaf_work_attempts_title'));
    }
    const failure = screen.getByText(message).closest('[role="alert"]') as HTMLElement;
    fireEvent.click(within(failure).getByRole('button', { name: 'com_ui_retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);

    hook.mockReturnValue({ ...failed, isFetching: true });
    rerender(<TasksWorkspace />);
    const loading = within(
      screen.getByText(message).closest('[role="alert"]') as HTMLElement,
    ).getByRole('button', { name: 'com_ui_loading' });
    expect(loading).toBeDisabled();
    fireEvent.click(loading);
    expect(refetch).toHaveBeenCalledTimes(1);

    hook.mockReturnValue(healthy);
    rerender(<TasksWorkspace />);
    expect(screen.queryByText(message)).toBeNull();
    expect(capture.mutate).not.toHaveBeenCalled();
    expect(mockLink).not.toHaveBeenCalled();
    expect(mockUnlink).not.toHaveBeenCalled();
  },
);

test('a locked context never offers a read retry', () => {
  const refetch = jest.fn();
  mockContext.mockReturnValue({
    data: null,
    locked: true,
    isError: true,
    refetch,
  });
  render(<TasksWorkspace />);
  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_session_locked');
  expect(screen.queryByRole('button', { name: 'com_ui_retry' })).toBeNull();
  expect(refetch).not.toHaveBeenCalled();
});
