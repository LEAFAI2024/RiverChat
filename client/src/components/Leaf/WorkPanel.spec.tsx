import { fireEvent, render, screen } from '@testing-library/react';
import type { LeafWorkTask } from 'librechat-data-provider';
import type { ComponentProps, ReactNode } from 'react';
import WorkPanel from './WorkPanel';

const mockAuth = jest.fn();
const mockCanReadTasks = jest.fn(() => true);
const mockCanDeleteTasks = jest.fn(() => true);
const mockContext = jest.fn();
const mockRoom = jest.fn();
const mockRelated = jest.fn();
const mockRelation = jest.fn();
const mockParams = jest.fn();
const mockNavigate = jest.fn();
const mockMedia = jest.fn();
const mockUnlink = jest.fn();
const mockRefetch = jest.fn();

jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  useParams: () => mockParams(),
}));
jest.mock('~/hooks/AuthContext', () => ({ useAuthContext: () => mockAuth() }));
jest.mock('~/components/Leaf/FeatureAccess', () => ({
  useFeatureAccess: () => mockCanReadTasks(),
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({
  __esModule: true,
  default: () => mockCanDeleteTasks(),
}));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string, values?: { id?: string }) =>
    values?.id ? `${key}:${values.id}` : key,
}));
jest.mock('~/data-provider/Leaf', () => ({
  useLeafLifecycle: (accountId: string) => {
    if (accountId !== mockAuth().user.id) throw new Error('LEAF_LIFECYCLE_OWNER_MISSING');
    return { accountId, context: mockContext() };
  },
  useLeafConversationRoom: () => mockRoom(),
  useLeafRelatedWork: (...args: unknown[]) => mockRelated(...args),
  useLeafWorkRelation: (...args: unknown[]) => mockRelation(...args),
}));
jest.mock('@librechat/client', () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<'button'> & { variant?: string; size?: string }) => <button {...props} />,
  Dialog: ({ children }: { children: ReactNode }) => <div role="dialog">{children}</div>,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  useMediaQuery: () => mockMedia(),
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

beforeEach(() => {
  mockRefetch.mockReset();
  mockCanReadTasks.mockReturnValue(true);
  mockCanDeleteTasks.mockReturnValue(true);
  mockAuth.mockReturnValue({ user: { id: 'A', provider: 'leaf' } });
  mockParams.mockReturnValue({ conversationId: 'chat-1' });
  mockMedia.mockReturnValue(false);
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
  mockRelated.mockReturnValue({ data: { tasks: [] }, isError: false });
  mockRelation.mockReturnValue({
    unlink: { mutate: mockUnlink, isLoading: false, isError: false },
  });
});

test('does not query or display related Task data without Task read access', () => {
  mockCanReadTasks.mockReturnValue(false);
  render(<WorkPanel onClose={jest.fn()} />);
  expect(screen.queryByText('com_ui_leaf_related_empty')).toBeNull();
  expect(mockRelated).not.toHaveBeenCalled();
  expect(mockRelation).not.toHaveBeenCalled();
});

test('does not expose the unlink action without Task delete access', () => {
  mockCanDeleteTasks.mockReturnValue(false);
  mockRelated.mockReturnValue({ data: { tasks: [task] }, isError: false });
  render(<WorkPanel onClose={jest.fn()} />);
  expect(screen.getByRole('button', { name: /com_ui_leaf_work_task_id:2061/ })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'com_ui_leaf_tasks_unlink_chat' })).toBeNull();
});

test('only saved LEAF chats with READY scope show related work', () => {
  const { rerender } = render(<WorkPanel onClose={jest.fn()} />);
  expect(screen.getByText('com_ui_leaf_related_empty')).toBeTruthy();
  expect(mockRelated).toHaveBeenCalledWith(
    'A',
    'chat-1',
    expect.objectContaining({ state: 'READY' }),
  );
  mockParams.mockReturnValue({ conversationId: 'new' });
  rerender(<WorkPanel onClose={jest.fn()} />);
  expect(screen.getByText('com_ui_leaf_related_saved_only')).toBeTruthy();
  mockAuth.mockReturnValue({ user: { id: 'A', provider: 'local' } });
  rerender(<WorkPanel onClose={jest.fn()} />);
  expect(screen.queryByText('com_ui_leaf_related_empty')).toBeNull();
});

test('shows errors without retained tasks', () => {
  mockRelated.mockReturnValue({ data: { tasks: [task] }, isError: true });
  render(<WorkPanel onClose={jest.fn()} />);
  expect(screen.getByRole('alert').textContent).toContain('com_ui_leaf_related_error');
  expect(screen.queryByText('com_ui_leaf_work_task_id:2061')).toBeNull();
});

test.each([
  ['isLoading', undefined],
  ['isFetching', undefined],
  ['isLoading', room],
  ['isFetching', room],
] as const)('binding %s shows Loading without enabling retained work (%p)', (flag, data) => {
  mockRoom.mockReturnValue({ data, error: null, [flag]: true });
  mockRelated.mockReturnValue({ data: { tasks: [task] }, isError: false });
  const close = jest.fn();
  render(<WorkPanel onClose={close} />);
  expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');
  expect(screen.queryByText('com_ui_leaf_related_scope_unavailable')).toBeNull();
  expect(screen.queryByText('com_ui_leaf_related_empty')).toBeNull();
  expect(screen.queryByRole('button', { name: /com_ui_leaf_work_task_id:2061/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'com_ui_leaf_tasks_unlink_chat' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'com_ui_leaf_related_find_task' })).toBeNull();
  expect(mockRelated).toHaveBeenLastCalledWith('A', 'chat-1', null);
  expect(mockRelation).toHaveBeenLastCalledWith('A', 'chat-1', null);
  expect(mockUnlink).not.toHaveBeenCalled();
  expect(mockNavigate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_collapse' }));
  expect(close).toHaveBeenCalledTimes(1);
});

test.each(['READY', 'missing', 'failed', 'REVOKED'])(
  'pending binding transitions to definitive %s without inventing scope',
  (outcome) => {
    mockRoom.mockReturnValue({ data: undefined, error: null, isLoading: true });
    const { rerender } = render(<WorkPanel onClose={jest.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('com_ui_loading');
    mockRoom.mockReturnValue({
      data:
        outcome === 'missing'
          ? null
          : { ...room, state: outcome === 'REVOKED' ? 'REVOKED' : 'READY' },
      error: outcome === 'failed' ? new Error('binding denied') : null,
      isLoading: false,
      isFetching: false,
      refetch: mockRefetch,
    });
    rerender(<WorkPanel onClose={jest.fn()} />);
    expect(screen.queryByText('com_ui_loading')).toBeNull();
    if (outcome === 'READY') {
      expect(screen.getByText('com_ui_leaf_related_empty')).toBeVisible();
      expect(screen.getByRole('button', { name: 'com_ui_leaf_related_find_task' })).toBeEnabled();
    } else if (outcome === 'failed') {
      expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_related_binding_error');
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
      expect(mockRefetch).toHaveBeenCalled();
    } else {
      expect(screen.getByText('com_ui_leaf_related_scope_unavailable')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'com_ui_leaf_related_find_task' })).toBeNull();
      expect(mockRelated).toHaveBeenLastCalledWith('A', 'chat-1', null);
      expect(mockUnlink).not.toHaveBeenCalled();
    }
  },
);

test('locked context remains unavailable even if the binding query is loading', () => {
  mockContext.mockReturnValue({ data: undefined, locked: true, isLoading: true });
  mockRoom.mockReturnValue({ data: undefined, error: null, isLoading: true });
  render(<WorkPanel onClose={jest.fn()} />);
  expect(screen.getByText('com_ui_leaf_related_scope_unavailable')).toBeVisible();
  expect(screen.queryByText('com_ui_loading')).toBeNull();
  expect(mockRelated).toHaveBeenLastCalledWith('A', 'chat-1', null);
});

test('opens exact Task detail and unlinks explicitly', () => {
  const close = jest.fn();
  mockRelated.mockReturnValue({ data: { tasks: [task] }, isError: false });
  render(<WorkPanel onClose={close} />);
  fireEvent.click(screen.getByRole('button', { name: /com_ui_leaf_work_task_id:2061/ }));
  expect(close).toHaveBeenCalled();
  expect(mockNavigate).toHaveBeenCalledWith('/tasks/764/2061?chat=chat-1');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_tasks_unlink_chat' }));
  expect(mockUnlink).toHaveBeenCalledWith({ groupId: '764', taskId: 2061 });
});

test('mobile Related work is a dismissible dialog', () => {
  mockMedia.mockReturnValue(true);
  const close = jest.fn();
  render(<WorkPanel onClose={close} />);
  expect(screen.getByRole('dialog')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_work_collapse' }));
  expect(close).toHaveBeenCalled();
});
