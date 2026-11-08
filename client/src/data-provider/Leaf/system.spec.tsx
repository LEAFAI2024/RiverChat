import React from 'react';
import { dataService } from 'librechat-data-provider';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { LeafSystemWorkTask, LeafSystemWorkTasksResponse } from 'librechat-data-provider';
import { systemTaskEditorValue, useLeafSystemWorkTask, useLeafSystemWorkTasks } from './system';
import { beginLeafSession, lockActiveLeafSession } from './session';

const child = {
  ai_subtasks_id: 9512,
  ai_tasks_id: 2124,
  action: 'Contact contractor',
};
const snapshot: LeafSystemWorkTask = {
  scope: 'authorized_group_system_captures',
  sourceCompleteness: 'complete',
  groupId: '764',
  taskId: 2124,
  sourceReadAt: '2026-10-25T08:00:00Z',
  sourcePayload: {
    ai_tasks: { ai_tasks_id: 2124, id_group: 764, name: 'Inspection reports' },
    ai_subtasks: [child],
  },
};

afterEach(() => jest.restoreAllMocks());

test('projects real shared task data without inventing account capture metadata', () => {
  const task = systemTaskEditorValue(snapshot, '764', 2124);
  expect(task).toEqual({
    group_id: '764',
    task_id: 2124,
    name: 'Inspection reports',
    status: null,
    task_payload: snapshot.sourcePayload.ai_tasks,
    source_read_at: '2026-10-25T08:00:00Z',
    source_completeness: 'complete',
    subtasks_may_be_truncated: false,
    subtasks: [{ subtask_id: 9512, payload: child }],
  });
  expect(task).not.toHaveProperty('capture_id');
  expect(task).not.toHaveProperty('captured_at');
});

test.each([
  { ...snapshot, groupId: '765' },
  { ...snapshot, taskId: 2125 },
  { ...snapshot, sourceReadAt: 'not-a-date' },
  {
    ...snapshot,
    sourcePayload: {
      ...snapshot.sourcePayload,
      ai_tasks: { ai_tasks_id: 2124, id_group: 765, name: 'Wrong Group' },
    },
  },
  {
    ...snapshot,
    sourcePayload: {
      ...snapshot.sourcePayload,
      ai_subtasks: [{ ai_subtasks_id: 9512, ai_tasks_id: 9999 }],
    },
  },
  {
    ...snapshot,
    sourcePayload: {
      ...snapshot.sourcePayload,
      ai_subtasks: [
        { ai_subtasks_id: 9512, ai_tasks_id: 2124 },
        { ai_subtasks_id: 9512, ai_tasks_id: 2124 },
      ],
    },
  },
])('rejects mismatched or invalid shared source identity (%#)', (value) => {
  expect(() => systemTaskEditorValue(value, '764', 2124)).toThrow('LEAF_WORK_SCOPE_MISMATCH');
});

function setup() {
  beginLeafSession('account-1');
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

test('reads shared detail directly and never substitutes a private capture', async () => {
  const shared = jest.spyOn(dataService, 'getLeafSystemWorkTask').mockResolvedValue(snapshot);
  const captured = jest.spyOn(dataService, 'getLeafWorkTask');
  const { wrapper, client } = setup();
  const hook = renderHook(() => useLeafSystemWorkTask('account-1', '764', 2124), { wrapper });
  await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
  expect(shared).toHaveBeenCalledWith('764', 2124);
  expect(captured).not.toHaveBeenCalled();
  expect(hook.result.current.data?.subtasks[0].subtask_id).toBe(9512);
  hook.unmount();
  client.clear();
});

test('lists and maps shared Group Tasks without querying personal captures', async () => {
  const response: LeafSystemWorkTasksResponse = {
    scope: 'authorized_group_system_captures',
    sourceCompleteness: 'complete',
    tasks: [snapshot],
    page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
  };
  const shared = jest.spyOn(dataService, 'getLeafSystemWorkTasks').mockResolvedValue(response);
  const privateTasks = jest.spyOn(dataService, 'getLeafWorkTasks');
  const { wrapper, client } = setup();
  const hook = renderHook(
    () => useLeafSystemWorkTasks('account-1', '764', 'inspect', 0, 'pending'),
    { wrapper },
  );
  await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
  expect(shared).toHaveBeenCalledWith('764', 'inspect', 'pending', 25, 0, 'mine');
  expect(privateTasks).not.toHaveBeenCalled();
  expect(hook.result.current.data).toMatchObject({
    sourceCompleteness: 'complete',
    tasks: [
      {
        group_id: '764',
        task_id: 2124,
        status: null,
        source_completeness: 'complete',
        subtasks: [{ subtask_id: 9512 }],
      },
    ],
    page: { unit: 'tasks', total: 1, hasMore: false },
  });
  hook.unmount();
  client.clear();
});

test('rejects an inconsistent page envelope instead of showing malformed Group results', async () => {
  const response: LeafSystemWorkTasksResponse = {
    scope: 'authorized_group_system_captures',
    sourceCompleteness: 'not_established',
    tasks: [],
    page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
  };
  jest.spyOn(dataService, 'getLeafSystemWorkTasks').mockResolvedValue(response);
  const { wrapper, client } = setup();
  const hook = renderHook(() => useLeafSystemWorkTasks('account-1', '764', '', 0), { wrapper });
  await waitFor(() => expect(hook.result.current.isError).toBe(true));
  expect(hook.result.current.error?.message).toBe('LEAF_WORK_SCOPE_MISMATCH');
  hook.unmount();
  client.clear();
});

test.each([null, new Error('source unavailable')])(
  'keeps absence and failure distinct without capture fallback: %s',
  async (value) => {
    const shared = jest.spyOn(dataService, 'getLeafSystemWorkTask');
    if (value === null) shared.mockResolvedValue(null);
    else shared.mockRejectedValue(value);
    const captured = jest.spyOn(dataService, 'getLeafWorkTask');
    const { wrapper, client } = setup();
    const hook = renderHook(() => useLeafSystemWorkTask('account-1', '764', 2124), { wrapper });
    await waitFor(() =>
      expect(value === null ? hook.result.current.isSuccess : hook.result.current.isError).toBe(
        true,
      ),
    );
    if (value === null) expect(hook.result.current.data).toBeNull();
    expect(captured).not.toHaveBeenCalled();
    hook.unmount();
    client.clear();
  },
);

test('does not read while the authenticated session is locked', () => {
  const shared = jest.spyOn(dataService, 'getLeafSystemWorkTask');
  const { wrapper, client } = setup();
  lockActiveLeafSession();
  const hook = renderHook(() => useLeafSystemWorkTask('account-1', '764', 2124), { wrapper });
  expect(shared).not.toHaveBeenCalled();
  hook.unmount();
  client.clear();
});

test('keeps all-assignment search separate from the personal task filter', async () => {
  const read = jest.spyOn(dataService, 'getLeafSystemWorkTasks').mockResolvedValue({
    scope: 'authorized_group_system_captures',
    sourceCompleteness: 'complete',
    tasks: [snapshot],
    page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
  });
  const { wrapper, client } = setup();
  const hook = renderHook(
    () => useLeafSystemWorkTasks('account-1', '764', 'repair', 0, undefined, 'all'),
    { wrapper },
  );
  try {
    await waitFor(() => expect(hook.result.current.isSuccess).toBe(true));
    expect(read).toHaveBeenCalledWith('764', 'repair', undefined, 25, 0, 'all');
    expect(hook.result.current.data?.tasks).toHaveLength(1);
  } finally {
    hook.unmount();
    client.clear();
  }
});
