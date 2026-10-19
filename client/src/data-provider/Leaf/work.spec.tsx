import { QueryKeys } from 'librechat-data-provider';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  LeafWorkAttemptsResponse,
  LeafRoom,
  LeafWorkCaptureResponse,
  LeafWorkOrderDetailResponse,
  LeafWorkOrderReferencesResponse,
  LeafWorkTask,
  LeafWorkTasksResponse,
  LeafTaskConversationsResponse,
} from 'librechat-data-provider';
import type { ReactNode } from 'react';
import {
  useLeafRelatedWork,
  useCaptureLeafWork,
  useLeafWorkOrder,
  useLeafWorkOrderReferences,
  useLeafWorkRelation,
  useLeafTaskConversations,
  useLeafWorkTask,
  useLeafWorkTasks,
  useLeafWorkAttempts,
} from './work';
import { leafWorkAttempts as leafWorkAttemptsEndpoint } from '../../../../packages/data-provider/src/api-endpoints';
import { beginLeafSession, lockActiveLeafSession } from './session';

const mockList = jest.fn();
const mockDetail = jest.fn();
const mockTaskChats = jest.fn();
const mockRelated = jest.fn();
const mockWorkOrderReferences = jest.fn();
const mockWorkOrder = jest.fn();
const mockCapture = jest.fn();
const mockAttempts = jest.fn();
const mockLink = jest.fn();
const mockUnlink = jest.fn();
jest.mock('librechat-data-provider', () => ({
  QueryKeys: {
    leafWorkTasks: 'leafWorkTasks',
    leafWorkTask: 'leafWorkTask',
    leafTaskConversations: 'leafTaskConversations',
    leafWorkOrder: 'leafWorkOrder',
    leafWorkOrderReferences: 'leafWorkOrderReferences',
    leafRelatedWork: 'leafRelatedWork',
  },
  dataService: {
    getLeafWorkTasks: (...args: unknown[]) => mockList(...args),
    getLeafWorkAttempts: (...args: unknown[]) => mockAttempts(...args),
    getLeafWorkTask: (...args: unknown[]) => mockDetail(...args),
    getLeafTaskConversations: (...args: unknown[]) => mockTaskChats(...args),
    getLeafWorkOrder: (...args: unknown[]) => mockWorkOrder(...args),
    captureLeafWork: (...args: unknown[]) => mockCapture(...args),
    getLeafWorkOrderReferences: (...args: unknown[]) => mockWorkOrderReferences(...args),
    getLeafRelatedWork: (...args: unknown[]) => mockRelated(...args),
    linkLeafWork: (...args: unknown[]) => mockLink(...args),
    unlinkLeafWork: (...args: unknown[]) => mockUnlink(...args),
  },
}));

const room: LeafRoom = {
  type: 'single',
  groupIds: ['764'],
  state: 'READY',
  updatedAt: '2026-09-30T00:00:00Z',
};
const empty: LeafWorkTasksResponse = {
  completeness: 'bounded_captured_tasks',
  linkedContent: { workOrders: 'references_only', houses: 'id_only', complaints: 'id_only' },
  page: { unit: 'tasks', limit: 25, offset: 0, total: 0, hasMore: false },
  tasks: [],
};
const taskChats: LeafTaskConversationsResponse = {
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
};
const task: LeafWorkTask = {
  capture_id: 'capture-1',
  group_id: '764',
  task_id: 2061,
  name: 'Repair',
  status: 'Open',
  house_id: null,
  complaint_id: null,
  task_payload: {},
  source_payload: {},
  source_tool: 'get_ai_task_details',
  source_read_at: '2026-09-30T00:00:00Z',
  captured_at: '2026-09-30T00:00:00Z',
  completeness: 'bounded_exact_id',
  subtask_count: 0,
  subtasks_may_be_truncated: false,
  subtasks: [],
};
const captureResponse: LeafWorkCaptureResponse = {
  completeness: 'bounded_exact_ids',
  results: [{ taskId: 2061, captured: true, captureId: 'capture-2' }],
};
const attemptsResponse: LeafWorkAttemptsResponse = {
  completeness: 'bounded_capture_attempts',
  attempts: [
    {
      task_id: '2061',
      outcome: 'captured',
      capture_id: 'capture-2',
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
};
const workOrderReferences: LeafWorkOrderReferencesResponse = {
  completeness: 'bounded_captured_references',
  linkedContent: { workOrders: 'references_only', houses: 'id_only', complaints: 'id_only' },
  groupId: '764',
  workOrderId: 81,
  page: { limit: 25, offset: 0, total: 1, hasMore: false, unit: 'tasks' },
  tasks: [
    {
      ...task,
      subtasks: [
        {
          subtask_id: 209,
          work_order_id: 81,
          source_order: 0,
          payload: {},
          payload_integrity: 'verified',
        },
      ],
    },
  ],
};
const workOrderSnapshot: LeafWorkOrderDetailResponse = {
  availability: 'captured_snapshot',
  groupId: '764',
  workOrderId: 81,
  snapshot: {
    capture_id: 'wo-capture-1',
    group_id: '764',
    work_order_id: 81,
    source_identity: 'source-identity-1',
    source_tool: 'work-order-detail-tool',
    source_payload: { status: 'pending', title: 'Inspect valve' },
    source_payload_hash: 'payload-hash-1',
    source_read_at: '2026-09-30T00:00:00Z',
    captured_at: '2026-09-30T00:00:01Z',
    reference_completeness: 'captured_only_unconfirmed',
    subtask_references_page: {
      limit: 25,
      offset: 0,
      total: 1,
      hasMore: false,
      unit: 'subtask_references',
    },
    subtask_references: [
      {
        task_capture_id: 'capture-1',
        task_id: 2061,
        task_source_read_at: '2026-09-30T00:00:00Z',
        task_payload: { name: 'Repair' },
        task_source_payload: { task: { name: 'Repair' } },
        subtask_id: 209,
        payload_integrity: 'verified',
        subtask_payload: { action: 'Inspect valve' },
      },
    ],
  },
};

const invalidOffsets = [
  ['negative', -1],
  ['fractional', 1.5],
  ['above the source maximum', 1_000_001],
  ['outside the safe integer range', Number.MAX_SAFE_INTEGER + 1],
] as const;
const invalidLimits = [
  ['zero', 0],
  ['above the source maximum', 51],
  ['fractional', 1.5],
  ['outside the safe integer range', Number.MAX_SAFE_INTEGER + 1],
] as const;

function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, wrapper };
}

beforeEach(() => {
  mockDetail.mockReset();
  mockTaskChats.mockReset();
  mockList.mockReset();
  mockRelated.mockReset();
  mockWorkOrder.mockReset();
  mockWorkOrderReferences.mockReset();
  mockCapture.mockReset();
  mockAttempts.mockReset();
  mockLink.mockReset();
  mockUnlink.mockReset();
  beginLeafSession('A');
});

test('capture-attempt endpoint maps an encoded Group ID and explicit bounded limit', () => {
  expect(leafWorkAttemptsEndpoint('764')).toBe('/api/auth/leaf/work/attempts?groupId=764');
  expect(leafWorkAttemptsEndpoint('Hillcrest / 764 & A', 25)).toBe(
    '/api/auth/leaf/work/attempts?groupId=Hillcrest%20%2F%20764%20%26%20A&limit=25',
  );
});

test('recent attempts use the authenticated Group endpoint and validate the bounded response', async () => {
  mockAttempts.mockResolvedValue(attemptsResponse);
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkAttempts('A', '764', 10), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(mockAttempts).toHaveBeenCalledWith('764', 10);
  expect(result.current.data).toEqual(attemptsResponse);

  mockAttempts.mockResolvedValue({
    ...attemptsResponse,
    attempts: [{ ...attemptsResponse.attempts[0], task_id: 'not-a-task' }],
  });
  const malformed = renderHook(() => useLeafWorkAttempts('A', '764'), { wrapper });
  await waitFor(() => expect(malformed.result.current.isError).toBe(true));
  expect(malformed.result.current.error?.message).toBe('LEAF_WORK_ATTEMPTS_RESPONSE_INVALID');

  mockAttempts.mockResolvedValue({
    ...attemptsResponse,
    attempts: [{ ...attemptsResponse.attempts[0], task_id: true }],
  });
  const invalidTaskId = renderHook(() => useLeafWorkAttempts('A', '765'), { wrapper });
  await waitFor(() => expect(invalidTaskId.result.current.isError).toBe(true));
  expect(invalidTaskId.result.current.error?.message).toBe('LEAF_WORK_ATTEMPTS_RESPONSE_INVALID');
});

test('recent-attempt query is account, Group, and LEAF-session scoped across account switches', async () => {
  mockAttempts.mockResolvedValue(attemptsResponse);
  const { client, wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ accountId }: { accountId: string }) => useLeafWorkAttempts(accountId, '764'),
    {
      wrapper,
      initialProps: { accountId: 'A' },
    },
  );
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  const key = [QueryKeys.leafWorkTasks, 'A', '764', 'attempts', undefined];
  expect(client.getQueryData(key)).toEqual(attemptsResponse);

  beginLeafSession('B');
  rerender({ accountId: 'B' });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(client.getQueryData(key)).toBeUndefined();
  expect(mockAttempts).toHaveBeenLastCalledWith('764', undefined);
});

test('an in-flight attempts response is rejected after the LEAF session locks', async () => {
  let resolveAttempts: ((response: LeafWorkAttemptsResponse) => void) | undefined;
  mockAttempts.mockImplementation(
    () => new Promise<LeafWorkAttemptsResponse>((resolve) => (resolveAttempts = resolve)),
  );
  const { client, wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkAttempts('A', '764'), { wrapper });
  await waitFor(() => expect(mockAttempts).toHaveBeenCalledWith('764', undefined));
  lockActiveLeafSession();
  await act(async () => resolveAttempts?.(attemptsResponse));
  await waitFor(() =>
    expect(
      client.getQueryData([QueryKeys.leafWorkTasks, 'A', '764', 'attempts', 50]),
    ).toBeUndefined(),
  );
  expect(result.current.isSuccess).toBe(false);
  expect(
    client.getQueryData([QueryKeys.leafWorkTasks, 'A', '764', 'attempts', 50]),
  ).toBeUndefined();
});

test('recent attempts do not request without a Group, with an invalid limit, or after session lock', () => {
  const { wrapper } = setup();
  renderHook(() => useLeafWorkAttempts('A', undefined), { wrapper });
  renderHook(() => useLeafWorkAttempts('A', '764', 0), { wrapper });
  lockActiveLeafSession();
  renderHook(() => useLeafWorkAttempts('A', '764'), { wrapper });
  expect(mockAttempts).not.toHaveBeenCalled();
});

test('recent attempts distinguish an empty result from a request error', async () => {
  const { wrapper } = setup();
  mockAttempts.mockResolvedValue({ completeness: 'bounded_capture_attempts', attempts: [] });
  const emptyResult = renderHook(() => useLeafWorkAttempts('A', '764'), { wrapper });
  await waitFor(() => expect(emptyResult.result.current.isSuccess).toBe(true));
  expect(emptyResult.result.current.data?.attempts).toEqual([]);

  mockAttempts.mockRejectedValue(new Error('403 Forbidden'));
  const failedResult = renderHook(() => useLeafWorkAttempts('A', '765'), { wrapper });
  await waitFor(() => expect(failedResult.result.current.isError).toBe(true));
  expect(failedResult.result.current.error?.message).toBe('403 Forbidden');
});
afterEach(() => lockActiveLeafSession());

test('missing Group or locked session never requests captured Tasks', () => {
  const { wrapper } = setup();
  renderHook(() => useLeafWorkTasks('A', undefined, '', 0), { wrapper });
  renderHook(() => useLeafWorkTask('A', undefined, 2061), { wrapper });
  renderHook(() => useLeafWorkTask('A', '764', Number.NaN), { wrapper });
  expect(mockList).not.toHaveBeenCalled();
  expect(mockDetail).not.toHaveBeenCalled();
  lockActiveLeafSession();
  renderHook(() => useLeafWorkTasks('A', '764', '', 0), { wrapper });
  expect(mockList).not.toHaveBeenCalled();
});

test('exact Task detail uses the stable Group and Task endpoint, not paginated search', async () => {
  mockDetail.mockResolvedValue(task);
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkTask('A', '764', 2061), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(mockDetail).toHaveBeenCalledWith('764', 2061);
  expect(mockList).not.toHaveBeenCalled();
  expect(result.current.data).toEqual(task);
});

test('Task list and detail accept zero-valued optional LEAF reference IDs', async () => {
  const taskWithUnresolvedReferences: LeafWorkTask = {
    ...task,
    house_id: 0,
    complaint_id: 0,
    subtasks: [
      {
        subtask_id: 209,
        work_order_id: 0,
        source_order: 0,
        payload: {},
      },
    ],
  };
  mockList.mockResolvedValue({
    ...empty,
    page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    tasks: [taskWithUnresolvedReferences],
  });
  mockDetail.mockResolvedValue(taskWithUnresolvedReferences);
  const { wrapper } = setup();
  const list = renderHook(() => useLeafWorkTasks('A', '764', '', 0), { wrapper });
  const detail = renderHook(() => useLeafWorkTask('A', '764', 2061), { wrapper });

  await waitFor(() => {
    expect(list.result.current.isSuccess).toBe(true);
    expect(detail.result.current.isSuccess).toBe(true);
  });
  expect(list.result.current.data?.tasks[0]).toEqual(taskWithUnresolvedReferences);
  expect(detail.result.current.data).toEqual(taskWithUnresolvedReferences);
});

test('Task search accepts only the declared bounded tasks page schema', async () => {
  mockList.mockResolvedValue({
    ...empty,
    page: { unit: 'tasks', limit: 25, offset: 0, total: 26, hasMore: true },
    tasks: [task],
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkTasks('A', '764', '', 0), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data?.page).toEqual({
    unit: 'tasks',
    limit: 25,
    offset: 0,
    total: 26,
    hasMore: true,
  });

  mockList.mockResolvedValue({
    ...empty,
    page: { unit: 'subtask_references', limit: 25, offset: 0, total: 0, hasMore: false },
  });
  const invalid = renderHook(() => useLeafWorkTasks('A', '765', '', 0), { wrapper });
  await waitFor(() => expect(invalid.result.current.isError).toBe(true));
  expect(invalid.result.current.error?.message).toBe('LEAF_WORK_SCOPE_MISMATCH');
});

test('Task search rejects a missing page or inconsistent hasMore metadata', async () => {
  const { wrapper } = setup();
  mockList.mockResolvedValue({ ...empty, page: undefined });
  const missingPage = renderHook(() => useLeafWorkTasks('A', '766', '', 0), { wrapper });
  await waitFor(() => expect(missingPage.result.current.isError).toBe(true));
  expect(missingPage.result.current.error?.message).toBe('LEAF_WORK_SCOPE_MISMATCH');

  mockList.mockResolvedValue({
    ...empty,
    page: { unit: 'tasks', limit: 25, offset: 0, total: 0, hasMore: true },
  });
  const inconsistentPage = renderHook(() => useLeafWorkTasks('A', '767', '', 0), { wrapper });
  await waitFor(() => expect(inconsistentPage.result.current.isError).toBe(true));
  expect(inconsistentPage.result.current.error?.message).toBe('LEAF_WORK_SCOPE_MISMATCH');
});

test('Task search rejects rows beyond the requested page limit and malformed task records', async () => {
  const { wrapper } = setup();
  mockList.mockResolvedValueOnce({
    ...empty,
    page: { unit: 'tasks', limit: 25, offset: 0, total: 26, hasMore: true },
    tasks: Array.from({ length: 26 }, () => task),
  });
  const overLimit = renderHook(() => useLeafWorkTasks('A', '764', '', 0), { wrapper });
  await waitFor(() => expect(overLimit.result.current.isError).toBe(true));
  expect(overLimit.result.current.error?.message).toBe('LEAF_WORK_SCOPE_MISMATCH');

  mockList.mockResolvedValueOnce({
    ...empty,
    page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    tasks: [null],
  } as unknown as LeafWorkTasksResponse);
  const malformed = renderHook(() => useLeafWorkTasks('A', '765', '', 0), { wrapper });
  await waitFor(() => expect(malformed.result.current.isError).toBe(true));
  expect(malformed.result.current.error?.message).toBe('LEAF_WORK_SCOPE_MISMATCH');
});

test('Task list rejects an unrecognized stored-payload integrity status', async () => {
  const { wrapper } = setup();
  mockList.mockResolvedValue({
    ...empty,
    page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    tasks: [{ ...task, payload_integrity: 'unknown' } as unknown as LeafWorkTask],
  });
  const { result } = renderHook(() => useLeafWorkTasks('A', '764', '', 0), { wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('LEAF_WORK_SCOPE_MISMATCH');
});

test.each(invalidOffsets)(
  'paginated Leaf Work queries reject a %s offset before data-service access',
  async (_label, offset) => {
    const { wrapper } = setup();
    const tasks = renderHook(() => useLeafWorkTasks('A', '764', '', offset), { wrapper });
    const conversations = renderHook(() => useLeafTaskConversations('A', '764', 2061, offset), {
      wrapper,
    });
    const references = renderHook(() => useLeafWorkOrderReferences('A', '764', 81, true, offset), {
      wrapper,
    });
    const order = renderHook(() => useLeafWorkOrder('A', '764', 81, offset), { wrapper });

    await act(async () => {
      await Promise.all([
        tasks.result.current.refetch(),
        conversations.result.current.refetch(),
        references.result.current.refetch(),
        order.result.current.refetch(),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mockList).not.toHaveBeenCalled();
    expect(mockTaskChats).not.toHaveBeenCalled();
    expect(mockWorkOrderReferences).not.toHaveBeenCalled();
    expect(mockWorkOrder).not.toHaveBeenCalled();
  },
);

test.each(invalidLimits)(
  'paginated Leaf Work queries reject a %s limit before data-service access',
  async (_label, limit) => {
    const { wrapper } = setup();
    const conversations = renderHook(() => useLeafTaskConversations('A', '764', 2061, 0, limit), {
      wrapper,
    });
    const references = renderHook(
      () => useLeafWorkOrderReferences('A', '764', 81, true, 0, limit),
      { wrapper },
    );
    const order = renderHook(() => useLeafWorkOrder('A', '764', 81, 0, limit), { wrapper });

    await act(async () => {
      await Promise.all([
        conversations.result.current.refetch(),
        references.result.current.refetch(),
        order.result.current.refetch(),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mockTaskChats).not.toHaveBeenCalled();
    expect(mockWorkOrderReferences).not.toHaveBeenCalled();
    expect(mockWorkOrder).not.toHaveBeenCalled();
  },
);

test('paginated Leaf Work queries accept the source maximum offset and limit', async () => {
  mockList.mockResolvedValue({
    ...empty,
    page: { ...empty.page, offset: 1_000_000 },
  });
  mockTaskChats.mockResolvedValue({
    ...taskChats,
    page: {
      unit: 'conversation_candidates',
      offset: 1_000_000,
      limit: 50,
      candidateTotal: 1_000_000,
      hasMore: false,
    },
    conversations: [],
  });
  mockWorkOrderReferences.mockResolvedValue({
    ...workOrderReferences,
    page: { unit: 'tasks', offset: 1_000_000, limit: 50, total: 1_000_000, hasMore: false },
    tasks: [],
  });
  mockWorkOrder.mockResolvedValue({
    ...workOrderSnapshot,
    snapshot: {
      ...workOrderSnapshot.snapshot!,
      subtask_references_page: {
        unit: 'subtask_references',
        offset: 1_000_000,
        limit: 50,
        total: 1_000_000,
        hasMore: false,
      },
      subtask_references: [],
    },
  });
  const { wrapper } = setup();
  const tasks = renderHook(() => useLeafWorkTasks('A', '764', '', 1_000_000), { wrapper });
  const conversations = renderHook(
    () => useLeafTaskConversations('A', '764', 2061, 1_000_000, 50),
    { wrapper },
  );
  const references = renderHook(
    () => useLeafWorkOrderReferences('A', '764', 81, true, 1_000_000, 50),
    { wrapper },
  );
  const order = renderHook(() => useLeafWorkOrder('A', '764', 81, 1_000_000, 50), { wrapper });

  await waitFor(() => {
    expect(tasks.result.current.isSuccess).toBe(true);
    expect(conversations.result.current.isSuccess).toBe(true);
    expect(references.result.current.isSuccess).toBe(true);
    expect(order.result.current.isSuccess).toBe(true);
  });

  expect(mockList).toHaveBeenCalledWith({
    groupId: '764',
    query: '',
    limit: 25,
    offset: 1_000_000,
  });
  expect(mockTaskChats).toHaveBeenCalledWith('764', 2061, 50, 1_000_000);
  expect(mockWorkOrderReferences).toHaveBeenCalledWith('764', 81, 1_000_000, 50);
  expect(mockWorkOrder).toHaveBeenCalledWith('764', 81, 1_000_000, 50);
});

test('exact Task detail rejects a response from another Group', async () => {
  mockDetail.mockResolvedValue({ ...task, group_id: '765' });
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkTask('A', '764', 2061), { wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('LEAF_WORK_SCOPE_MISMATCH');
});

test('exact Task detail rejects a response for another Task ID', async () => {
  mockDetail.mockResolvedValue({ ...task, task_id: 2062 });
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkTask('A', '764', 2061), { wrapper });
  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('LEAF_WORK_SCOPE_MISMATCH');
});

test('exact Task detail rejects an unrecognized root or Subtask integrity status', async () => {
  const { wrapper } = setup();
  mockDetail.mockResolvedValueOnce({
    ...task,
    payload_integrity: 'unknown',
  } as unknown as LeafWorkTask);
  const invalidRoot = renderHook(() => useLeafWorkTask('A', '764', 2061), { wrapper });
  await waitFor(() => expect(invalidRoot.result.current.isError).toBe(true));
  expect(invalidRoot.result.current.error?.message).toBe('LEAF_WORK_SCOPE_MISMATCH');

  mockDetail.mockResolvedValueOnce({
    ...task,
    subtasks: [{ ...task.subtasks[0], payload_integrity: 'unknown' }],
  } as unknown as LeafWorkTask);
  const invalidSubtask = renderHook(() => useLeafWorkTask('A', '765', 2061), { wrapper });
  await waitFor(() => expect(invalidSubtask.result.current.isError).toBe(true));
  expect(invalidSubtask.result.current.error?.message).toBe('LEAF_WORK_SCOPE_MISMATCH');
});

test('an authorized exact lookup may return null when the Task is not captured', async () => {
  mockDetail.mockResolvedValue(null);
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkTask('A', '764', 9999), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data).toBeNull();
});

test('linked Task chats preserve the authorized Group, Task, and page under an active session', async () => {
  mockTaskChats.mockResolvedValue(taskChats);
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafTaskConversations('A', '764', 2061), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(mockTaskChats).toHaveBeenCalledWith('764', 2061, 25, 0);
  expect(result.current.data).toEqual(taskChats);
});

test('linked Task chats fail closed on identity or payload mismatches', async () => {
  mockTaskChats.mockResolvedValueOnce({ ...taskChats, groupId: '765' });
  mockTaskChats.mockResolvedValueOnce({
    ...taskChats,
    conversations: [{ ...taskChats.conversations[0], conversation_id: 'not-a-uuid' }],
  });
  const { wrapper } = setup();
  renderHook(() => useLeafTaskConversations('A', '764', 2061, 0, 0), { wrapper });
  expect(mockTaskChats).not.toHaveBeenCalled();
  const first = renderHook(() => useLeafTaskConversations('A', '764', 2061), { wrapper });
  await waitFor(() => expect(first.result.current.isError).toBe(true));
  expect(first.result.current.error?.message).toBe('LEAF_WORK_TASK_CONVERSATION_SCOPE_MISMATCH');

  const second = renderHook(() => useLeafTaskConversations('A', '764', 2061, 25), { wrapper });
  await waitFor(() => expect(second.result.current.isError).toBe(true));
  expect(second.result.current.error?.message).toBe('LEAF_WORK_TASK_CONVERSATION_SCOPE_MISMATCH');
});

test('capture refresh sends only the exact Task and refreshes linked Task, Work Order, and saved chat queries', async () => {
  mockCapture.mockResolvedValue(captureResponse);
  const { client, wrapper } = setup();
  const invalidate = jest.spyOn(client, 'invalidateQueries').mockResolvedValue();
  const { result } = renderHook(() => useCaptureLeafWork('A', '764', 2061, 'chat-1'), {
    wrapper,
  });

  await act(async () => {
    await expect(result.current.mutateAsync()).resolves.toEqual(captureResponse);
  });

  expect(mockCapture).toHaveBeenCalledWith({ groupId: '764', taskIds: [2061] });
  expect(invalidate).toHaveBeenCalledWith([QueryKeys.leafWorkTask, 'A', '764', 2061]);
  expect(invalidate).toHaveBeenCalledWith([QueryKeys.leafWorkTasks, 'A', '764']);
  expect(invalidate).toHaveBeenCalledWith([QueryKeys.leafWorkOrder, 'A', '764']);
  expect(invalidate).toHaveBeenCalledWith([QueryKeys.leafWorkOrderReferences, 'A', '764']);
  expect(invalidate).toHaveBeenCalledWith([QueryKeys.leafRelatedWork, 'A', 'chat-1']);
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
});

test('capture refresh without a saved chat does not invalidate Related work', async () => {
  mockCapture.mockResolvedValue(captureResponse);
  const { client, wrapper } = setup();
  const invalidate = jest.spyOn(client, 'invalidateQueries').mockResolvedValue();
  const { result } = renderHook(() => useCaptureLeafWork('A', '764', 2061), { wrapper });

  await act(async () => {
    await result.current.mutateAsync();
  });

  expect(invalidate).toHaveBeenCalledTimes(4);
  expect(invalidate).toHaveBeenCalledWith([QueryKeys.leafWorkOrder, 'A', '764']);
  expect(invalidate).toHaveBeenCalledWith([QueryKeys.leafWorkOrderReferences, 'A', '764']);
  expect(invalidate).not.toHaveBeenCalledWith([QueryKeys.leafRelatedWork, 'A']);
});

test.each([
  ['source-read', 'WORK_SOURCE_NOT_VERIFIED'],
  ['persistence', 'WORK_CAPTURE_FAILED'],
])('capture refresh rejects a per-Task %s failure without success', async (_failure, errorCode) => {
  mockCapture.mockResolvedValue({
    completeness: 'bounded_exact_ids',
    results: [{ taskId: 2061, captured: false, errorCode }],
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useCaptureLeafWork('A', '764', 2061), { wrapper });

  await act(async () => {
    await expect(result.current.mutateAsync()).rejects.toThrow(errorCode);
  });

  await waitFor(() => {
    expect(result.current.isError).toBe(true);
    expect(result.current.isSuccess).toBe(false);
  });
});

test('capture refresh preserves an authorization/API rejection as a failure', async () => {
  mockCapture.mockRejectedValue(new Error('401 Unauthorized'));
  const { wrapper } = setup();
  const { result } = renderHook(() => useCaptureLeafWork('A', '764', 2061), { wrapper });

  await act(async () => {
    await expect(result.current.mutateAsync()).rejects.toThrow('401 Unauthorized');
  });

  await waitFor(() => {
    expect(result.current.isError).toBe(true);
    expect(result.current.isSuccess).toBe(false);
  });
});

test('capture refresh rejects a response outside the requested exact Task scope', async () => {
  mockCapture.mockResolvedValue({
    completeness: 'bounded_exact_ids',
    results: [{ taskId: 2062, captured: true }],
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useCaptureLeafWork('A', '764', 2061), { wrapper });

  await act(async () => {
    await expect(result.current.mutateAsync()).rejects.toThrow('LEAF_WORK_CAPTURE_SCOPE_MISMATCH');
  });

  await waitFor(() => {
    expect(result.current.isError).toBe(true);
    expect(result.current.isSuccess).toBe(false);
  });
});

test.each([
  ['missing capture ID', { taskId: 2061, captured: true }],
  ['empty capture ID', { taskId: 2061, captured: true, captureId: '   ' }],
  [
    'contradictory success and failure fields',
    { taskId: 2061, captured: true, captureId: 'capture-2', errorCode: 'WORK_CAPTURE_FAILED' },
  ],
])('capture refresh rejects a malformed success response with %s', async (_case, resultValue) => {
  mockCapture.mockResolvedValue({ completeness: 'bounded_exact_ids', results: [resultValue] });
  const { wrapper } = setup();
  const { result } = renderHook(() => useCaptureLeafWork('A', '764', 2061), { wrapper });

  await act(async () => {
    await expect(result.current.mutateAsync()).rejects.toThrow(
      'LEAF_WORK_CAPTURE_RESPONSE_INVALID',
    );
  });

  await waitFor(() => {
    expect(result.current.isError).toBe(true);
    expect(result.current.isSuccess).toBe(false);
  });
});

test('capture refresh rejects a failed response without a source error code', async () => {
  mockCapture.mockResolvedValue({
    completeness: 'bounded_exact_ids',
    results: [{ taskId: 2061, captured: false }],
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useCaptureLeafWork('A', '764', 2061), { wrapper });

  await act(async () => {
    await expect(result.current.mutateAsync()).rejects.toThrow(
      'LEAF_WORK_CAPTURE_RESPONSE_INVALID',
    );
  });

  await waitFor(() => {
    expect(result.current.isError).toBe(true);
    expect(result.current.isSuccess).toBe(false);
  });
});

test('missing Group, invalid Task ID, or locked LEAF session never calls capture', async () => {
  const { wrapper } = setup();
  const missingGroup = renderHook(() => useCaptureLeafWork('A', undefined, 2061), { wrapper });
  const invalidTask = renderHook(() => useCaptureLeafWork('A', '764', 0), { wrapper });
  const locked = renderHook(() => useCaptureLeafWork('A', '764', 2061), { wrapper });
  lockActiveLeafSession();

  await act(async () => {
    await expect(missingGroup.result.current.mutateAsync()).rejects.toThrow(
      'LEAF_WORK_GROUP_REQUIRED',
    );
    await expect(invalidTask.result.current.mutateAsync()).rejects.toThrow(
      'LEAF_WORK_TASK_ID_REQUIRED',
    );
    await expect(locked.result.current.mutateAsync()).rejects.toThrow('LEAF_CACHE_LOCKED');
  });

  expect(mockCapture).not.toHaveBeenCalled();
});

test('Work Order reference lookup is exact-ID, Group-scoped, and validates each captured link', async () => {
  mockWorkOrderReferences.mockResolvedValue(workOrderReferences);
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkOrderReferences('A', '764', 81), { wrapper });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(mockWorkOrderReferences).toHaveBeenCalledWith('764', 81, 0, 25);
  expect(result.current.data).toEqual(workOrderReferences);

  mockWorkOrderReferences.mockResolvedValue({
    ...workOrderReferences,
    workOrderId: 82,
    tasks: [
      {
        ...task,
        subtasks: [{ ...workOrderReferences.tasks[0].subtasks[0], work_order_id: 81 }],
      },
    ],
  });
  const mismatch = renderHook(() => useLeafWorkOrderReferences('A', '764', 82), { wrapper });
  await waitFor(() => expect(mismatch.result.current.isError).toBe(true));
  expect(mismatch.result.current.error?.message).toBe('LEAF_WORK_ORDER_REFERENCE_SCOPE_MISMATCH');
});

test('Work Order reference lookup rejects pagination metadata outside the requested page', async () => {
  mockWorkOrderReferences.mockResolvedValue({
    ...workOrderReferences,
    page: { ...workOrderReferences.page, offset: 25 },
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkOrderReferences('A', '764', 81), { wrapper });

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('LEAF_WORK_ORDER_REFERENCE_SCOPE_MISMATCH');
});

test('Work Order references reject rows beyond the requested limit', async () => {
  mockWorkOrderReferences.mockResolvedValue({
    ...workOrderReferences,
    page: { ...workOrderReferences.page, total: 26, hasMore: true },
    tasks: Array.from({ length: 26 }, () => workOrderReferences.tasks[0]),
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkOrderReferences('A', '764', 81), { wrapper });

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('LEAF_WORK_ORDER_REFERENCE_SCOPE_MISMATCH');
});

test('Work Order reference lookup rejects links without a recognized payload integrity status', async () => {
  mockWorkOrderReferences.mockResolvedValue({
    ...workOrderReferences,
    tasks: [
      {
        ...workOrderReferences.tasks[0],
        subtasks: [{ ...workOrderReferences.tasks[0].subtasks[0], payload_integrity: 'unknown' }],
      },
    ],
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkOrderReferences('A', '764', 81), { wrapper });

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('LEAF_WORK_ORDER_REFERENCE_SCOPE_MISMATCH');
});

test('Work Order reference lookup rejects any linked Subtask without an integrity status', async () => {
  const linkedSubtask = workOrderReferences.tasks[0].subtasks[0];
  mockWorkOrderReferences.mockResolvedValue({
    ...workOrderReferences,
    tasks: [
      {
        ...workOrderReferences.tasks[0],
        subtasks: [linkedSubtask, { ...linkedSubtask, payload_integrity: undefined }],
      },
    ],
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkOrderReferences('A', '764', 81), { wrapper });

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('LEAF_WORK_ORDER_REFERENCE_SCOPE_MISMATCH');
});

test('Work Order reference lookup rejects a page count with an incorrect unit', async () => {
  mockWorkOrderReferences.mockResolvedValue({
    ...workOrderReferences,
    page: { ...workOrderReferences.page, unit: 'subtask_references' },
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkOrderReferences('A', '764', 81), { wrapper });

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('LEAF_WORK_ORDER_REFERENCE_SCOPE_MISMATCH');
});

test('stored Work Order lookup preserves the opaque snapshot, source metadata, and exact Task/Subtask links', async () => {
  mockWorkOrder.mockResolvedValue(workOrderSnapshot);
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkOrder('A', '764', 81), { wrapper });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(mockWorkOrder).toHaveBeenCalledWith('764', 81, 0, 25);
  expect(result.current.data).toEqual(workOrderSnapshot);
});

test('stored Work Order detail rejects subtask references beyond the requested limit', async () => {
  mockWorkOrder.mockResolvedValue({
    ...workOrderSnapshot,
    snapshot: {
      ...workOrderSnapshot.snapshot!,
      subtask_references_page: {
        ...workOrderSnapshot.snapshot!.subtask_references_page,
        total: 26,
        hasMore: true,
      },
      subtask_references: Array.from(
        { length: 26 },
        () => workOrderSnapshot.snapshot!.subtask_references[0],
      ),
    },
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkOrder('A', '764', 81), { wrapper });

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('LEAF_WORK_ORDER_SCOPE_MISMATCH');
});

test('stored Work Order lookup rejects unverified completeness or an invalid linked-payload integrity state', async () => {
  const { wrapper } = setup();
  mockWorkOrder.mockResolvedValue({
    ...workOrderSnapshot,
    snapshot: {
      ...workOrderSnapshot.snapshot!,
      reference_completeness: 'complete',
    },
  });
  const unconfirmed = renderHook(() => useLeafWorkOrder('A', '764', 81), { wrapper });
  await waitFor(() => expect(unconfirmed.result.current.isError).toBe(true));

  mockWorkOrder.mockResolvedValue({
    ...workOrderSnapshot,
    snapshot: {
      ...workOrderSnapshot.snapshot!,
      subtask_references: [
        { ...workOrderSnapshot.snapshot!.subtask_references[0], payload_integrity: 'unknown' },
      ],
    },
  });
  const invalidIntegrity = renderHook(() => useLeafWorkOrder('A', '764', 81), { wrapper });
  await waitFor(() => expect(invalidIntegrity.result.current.isError).toBe(true));
});

test('stored Work Order lookup accepts an explicit authorized reference-only response', async () => {
  const referenceOnly: LeafWorkOrderDetailResponse = {
    availability: 'reference_only',
    groupId: '764',
    workOrderId: 82,
    snapshot: null,
  };
  mockWorkOrder.mockResolvedValue(referenceOnly);
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkOrder('A', '764', 82), { wrapper });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.data).toEqual(referenceOnly);
});

test('stored Work Order lookup rejects response identity and Group mismatches', async () => {
  mockWorkOrder.mockResolvedValue({
    ...workOrderSnapshot,
    snapshot: { ...workOrderSnapshot.snapshot!, group_id: '765' },
  });
  const { wrapper } = setup();
  const { result } = renderHook(() => useLeafWorkOrder('A', '764', 81), { wrapper });

  await waitFor(() => expect(result.current.isError).toBe(true));
  expect(result.current.error?.message).toBe('LEAF_WORK_ORDER_SCOPE_MISMATCH');
});

test('missing Group, invalid Work Order ID, or locked session never requests references', () => {
  const { wrapper } = setup();
  renderHook(() => useLeafWorkOrderReferences('A', undefined, 81), { wrapper });
  renderHook(() => useLeafWorkOrderReferences('A', '764', 0), { wrapper });
  expect(mockWorkOrderReferences).not.toHaveBeenCalled();
  lockActiveLeafSession();
  renderHook(() => useLeafWorkOrderReferences('A', '764', 81), { wrapper });
  expect(mockWorkOrderReferences).not.toHaveBeenCalled();
});

test('cross-Group response fails and a Group switch clears old cache', async () => {
  mockList
    .mockResolvedValueOnce({ ...empty, tasks: [{ group_id: '999' }] })
    .mockResolvedValue(empty);
  const { client, wrapper } = setup();
  const { result, rerender } = renderHook(
    ({ group }: { group: string }) => useLeafWorkTasks('A', group, '', 0),
    { wrapper, initialProps: { group: '764' } },
  );
  await waitFor(() => expect(result.current.isError).toBe(true));
  rerender({ group: '765' });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(mockList).toHaveBeenLastCalledWith({ groupId: '765', query: '', limit: 25, offset: 0 });
  expect(client.getQueryData([QueryKeys.leafWorkTasks, 'A', '764', '', 0])).toBeUndefined();
});

test('related work is saved-chat-only and explicit link rejects invalid scope before HTTP', async () => {
  const { wrapper } = setup();
  renderHook(() => useLeafRelatedWork('A', 'new', room), { wrapper });
  expect(mockRelated).not.toHaveBeenCalled();
  const { result } = renderHook(() => useLeafWorkRelation('A', 'new', room), { wrapper });
  await act(async () => {
    await expect(result.current.link.mutateAsync({ groupId: '764', taskId: 2061 })).rejects.toThrow(
      'LEAF_WORK_LINK_SCOPE_INVALID',
    );
  });
  expect(mockLink).not.toHaveBeenCalled();
});

test('related work rejects unrecognized stored-payload integrity status', async () => {
  const invalidTasks = [
    { ...task, payload_integrity: 'unknown' },
    {
      ...task,
      subtasks: [{ ...task.subtasks[0], payload_integrity: 'unknown' }],
    },
  ] as unknown as LeafWorkTask[];

  for (const [index, invalidTask] of invalidTasks.entries()) {
    mockRelated.mockResolvedValueOnce({
      completeness: 'bounded_captured_tasks',
      linkedContent: { workOrders: 'references_only', houses: 'id_only', complaints: 'id_only' },
      tasks: [invalidTask],
    });
    const { wrapper } = setup();
    const conversationId = `00000000-0000-4000-8000-00000000000${index + 2}`;
    const { result } = renderHook(() => useLeafRelatedWork('A', conversationId, room), { wrapper });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error?.message).toBe('LEAF_WORK_SCOPE_MISMATCH');
  }
});

test('linking a Task invalidates both the chat view and the Task chat index', async () => {
  mockLink.mockResolvedValue(undefined);
  const { client, wrapper } = setup();
  const invalidate = jest.spyOn(client, 'invalidateQueries').mockResolvedValue();
  const { result } = renderHook(
    () => useLeafWorkRelation('A', '00000000-0000-4000-8000-000000000001', room),
    { wrapper },
  );

  await act(async () => {
    await result.current.link.mutateAsync({ groupId: '764', taskId: 2061 });
  });

  expect(mockLink).toHaveBeenCalledWith('00000000-0000-4000-8000-000000000001', {
    groupId: '764',
    taskId: 2061,
  });
  expect(invalidate).toHaveBeenCalledWith([
    QueryKeys.leafRelatedWork,
    'A',
    '00000000-0000-4000-8000-000000000001',
  ]);
  expect(invalidate).toHaveBeenCalledWith([QueryKeys.leafTaskConversations, 'A', '764', 2061]);
});
