import { useEffect } from 'react';
import { QueryKeys, dataService } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  LeafRoom,
  LeafWorkOrderDetailResponse,
  LeafWorkLink,
  LeafWorkTask,
  LeafTaskMutationRequest,
  LeafTaskConversationsResponse,
  LeafRelatedWorkResponse,
  LeafWorkOrderReferencesResponse,
  LeafWorkTasksResponse,
  LeafWorkPage,
  LeafWorkAttemptsResponse,
  LeafWorkCaptureAttempt,
  LeafSystemWorkOrderTasksResponse,
} from 'librechat-data-provider';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';

function isValidLeafWorkCaptureAttempt(value: unknown): value is LeafWorkCaptureAttempt {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const attempt = value as Record<string, unknown>;
  const rawTaskId = attempt.task_id;
  let taskId = Number.NaN;
  if (typeof rawTaskId === 'number') taskId = rawTaskId;
  else if (typeof rawTaskId === 'string' && /^[1-9]\d*$/.test(rawTaskId))
    taskId = Number(rawTaskId);
  if (
    !Number.isSafeInteger(taskId) ||
    taskId < 1 ||
    typeof attempt.attempted_at !== 'string' ||
    !Number.isFinite(Date.parse(attempt.attempted_at))
  )
    return false;
  if (attempt.outcome === 'captured')
    return (
      typeof attempt.capture_id === 'string' &&
      !!attempt.capture_id.trim() &&
      attempt.error_code === null
    );
  return (
    attempt.outcome === 'failed' &&
    attempt.capture_id === null &&
    typeof attempt.error_code === 'string' &&
    !!attempt.error_code.trim()
  );
}

export function useLeafWorkAttempts(
  accountId: string,
  groupId: string | undefined,
  limit?: number,
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const queryKey = [QueryKeys.leafWorkTasks, accountId, groupId, 'attempts'];
    const clear = () => queryClient.removeQueries(queryKey);
    const unsubscribe = subscribeLeafSession(clear);
    return () => {
      unsubscribe();
      queryClient.removeQueries(queryKey);
    };
  }, [accountId, groupId, queryClient]);
  return useQuery<LeafWorkAttemptsResponse, Error>(
    [QueryKeys.leafWorkTasks, accountId, groupId, 'attempts', limit],
    async () => {
      if (!groupId || !groupId.trim()) throw new Error('LEAF_WORK_GROUP_REQUIRED');
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
        throw new Error('LEAF_WORK_ATTEMPTS_LIMIT_INVALID');
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafWorkAttempts(groupId, limit);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !result ||
        result.completeness !== 'bounded_capture_attempts' ||
        !Array.isArray(result.attempts) ||
        (limit !== undefined && result.attempts.length > limit) ||
        !result.attempts.every(isValidLeafWorkCaptureAttempt)
      )
        throw new Error('LEAF_WORK_ATTEMPTS_RESPONSE_INVALID');
      return result;
    },
    {
      enabled:
        !!accountId &&
        !!groupId &&
        (limit === undefined || (Number.isSafeInteger(limit) && limit >= 1)) &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
}

export function useLeafWorkTasks(
  accountId: string,
  groupId: string | undefined,
  query: string,
  offset: number,
  status?: string,
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const unsubscribe = subscribeLeafSession(() =>
      queryClient.removeQueries([QueryKeys.leafWorkTasks, accountId]),
    );
    return () => {
      unsubscribe();
      queryClient.removeQueries([QueryKeys.leafWorkTasks, accountId, groupId]);
    };
  }, [accountId, groupId, queryClient]);
  return useQuery<LeafWorkTasksResponse, Error>(
    [QueryKeys.leafWorkTasks, accountId, groupId, query, offset, status],
    async () => {
      if (!groupId) throw new Error('LEAF_WORK_GROUP_REQUIRED');
      if (!isValidWorkPageRequest(offset, 25)) throw new Error('LEAF_WORK_PAGE_INVALID');
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafWorkTasks({
        groupId,
        query,
        limit: 25,
        offset,
        ...(status ? { status } : {}),
      });
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !result ||
        typeof result !== 'object' ||
        result.completeness !== 'bounded_captured_tasks' ||
        !result.linkedContent ||
        result.linkedContent.workOrders !== 'references_only' ||
        !Array.isArray(result.tasks) ||
        !isValidWorkPage(result.page, offset, 25, 'tasks', result.tasks.length) ||
        !result.tasks.every((task) => isValidLeafWorkTask(task, groupId)) ||
        result.tasks.some(
          (task) =>
            !isValidOptionalPayloadIntegrity(task.payload_integrity) ||
            task.subtasks.some(
              (subtask) => !isValidOptionalPayloadIntegrity(subtask.payload_integrity),
            ),
        )
      )
        throw new Error('LEAF_WORK_SCOPE_MISMATCH');
      return result;
    },
    {
      enabled:
        !!accountId &&
        !!groupId &&
        isValidWorkPageRequest(offset, 25) &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
}

export function useLeafWorkTask(accountId: string, groupId: string | undefined, taskId: number) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const unsubscribe = subscribeLeafSession(() =>
      queryClient.removeQueries([QueryKeys.leafWorkTask, accountId]),
    );
    return () => {
      unsubscribe();
      queryClient.removeQueries([QueryKeys.leafWorkTask, accountId, groupId]);
    };
  }, [accountId, groupId, queryClient]);
  return useQuery<LeafWorkTask | null, Error>(
    [QueryKeys.leafWorkTask, accountId, groupId, taskId],
    async () => {
      if (!groupId || !Number.isSafeInteger(taskId) || taskId < 1)
        throw new Error('LEAF_WORK_TASK_ID_REQUIRED');
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const task = await dataService.getLeafWorkTask(groupId, taskId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        task &&
        (!isValidLeafWorkTask(task, groupId) ||
          task.task_id !== taskId ||
          !isValidOptionalPayloadIntegrity(task.payload_integrity) ||
          task.subtasks.some(
            (subtask) => !isValidOptionalPayloadIntegrity(subtask.payload_integrity),
          ))
      )
        throw new Error('LEAF_WORK_SCOPE_MISMATCH');
      return task;
    },
    {
      enabled:
        !!accountId &&
        !!groupId &&
        Number.isSafeInteger(taskId) &&
        taskId > 0 &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
}

export function useUpdateLeafTask(accountId: string, groupId: string, taskId: number) {
  const queryClient = useQueryClient();
  return useMutation(async (input: { subtaskId?: number; data: LeafTaskMutationRequest }) => {
    if (!groupId || !Number.isSafeInteger(taskId) || taskId < 1)
      throw new Error('LEAF_WORK_TASK_ID_REQUIRED');
    const session = captureLeafSession(accountId);
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
    const response =
      input.subtaskId === undefined
        ? await dataService.updateLeafWorkTask(groupId, taskId, input.data)
        : await dataService.updateLeafWorkSubtask(groupId, taskId, input.subtaskId, input.data);
    if (!response || response.submitted !== true || typeof response.snapshotRefreshed !== 'boolean')
      throw new Error('LEAF_TASK_UPDATE_RESPONSE_INVALID');
    await Promise.all([
      queryClient.invalidateQueries([QueryKeys.leafWorkTask, accountId, groupId, taskId]),
      queryClient.invalidateQueries([QueryKeys.leafSystemWorkTask, accountId, groupId, taskId]),
      queryClient.invalidateQueries([QueryKeys.leafWorkTasks, accountId, groupId]),
    ]);
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
    return response;
  });
}

export function useLeafTaskConversations(
  accountId: string,
  groupId: string | undefined,
  taskId: number,
  offset = 0,
  limit = 25,
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const clear = () => queryClient.removeQueries([QueryKeys.leafTaskConversations, accountId]);
    const unsubscribe = subscribeLeafSession(clear);
    return () => {
      unsubscribe();
      queryClient.removeQueries([QueryKeys.leafTaskConversations, accountId, groupId, taskId]);
    };
  }, [accountId, groupId, queryClient, taskId]);
  return useQuery<LeafTaskConversationsResponse, Error>(
    [QueryKeys.leafTaskConversations, accountId, groupId, taskId, offset, limit],
    async () => {
      if (!groupId || !Number.isSafeInteger(taskId) || taskId < 1)
        throw new Error('LEAF_WORK_TASK_ID_REQUIRED');
      if (!isValidWorkPageRequest(offset, limit)) throw new Error('LEAF_WORK_PAGE_INVALID');
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafTaskConversations(groupId, taskId, limit, offset);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (!result || typeof result !== 'object')
        throw new Error('LEAF_WORK_TASK_CONVERSATION_SCOPE_MISMATCH');
      const { page } = result;
      if (
        result.groupId !== groupId ||
        result.taskId !== taskId ||
        page?.unit !== 'conversation_candidates' ||
        page.limit !== limit ||
        page.offset !== offset ||
        !Number.isSafeInteger(page.candidateTotal) ||
        page.candidateTotal < 0 ||
        page.hasMore !== offset + limit < page.candidateTotal ||
        !Array.isArray(result.conversations) ||
        result.conversations.length > limit ||
        result.conversations.some(
          (conversation) =>
            !conversation ||
            typeof conversation !== 'object' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
              conversation.conversation_id,
            ) ||
            !Number.isFinite(Date.parse(conversation.linked_at)),
        )
      )
        throw new Error('LEAF_WORK_TASK_CONVERSATION_SCOPE_MISMATCH');
      return result;
    },
    {
      enabled:
        !!accountId &&
        !!groupId &&
        Number.isSafeInteger(taskId) &&
        taskId > 0 &&
        isValidWorkPageRequest(offset, limit) &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
}

export function useCaptureLeafWork(
  accountId: string,
  groupId: string | undefined,
  taskId: number,
  conversationId?: string,
) {
  const queryClient = useQueryClient();
  return useMutation(async () => {
    if (!groupId) throw new Error('LEAF_WORK_GROUP_REQUIRED');
    if (!Number.isSafeInteger(taskId) || taskId < 1) throw new Error('LEAF_WORK_TASK_ID_REQUIRED');

    const session = captureLeafSession(accountId);
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');

    const response = await dataService.captureLeafWork({ groupId, taskIds: [taskId] });
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
    if (
      response.completeness !== 'bounded_exact_ids' ||
      !Array.isArray(response.results) ||
      response.results.length !== 1
    )
      throw new Error('LEAF_WORK_CAPTURE_RESPONSE_INVALID');

    const [result] = response.results;
    if (!result || typeof result !== 'object' || typeof result.captured !== 'boolean')
      throw new Error('LEAF_WORK_CAPTURE_RESPONSE_INVALID');
    if (result.taskId !== taskId) throw new Error('LEAF_WORK_CAPTURE_SCOPE_MISMATCH');
    if (!result.captured) {
      if (
        result.captureId !== undefined ||
        (result.errorCode !== 'WORK_SOURCE_NOT_VERIFIED' &&
          result.errorCode !== 'WORK_CAPTURE_FAILED')
      )
        throw new Error('LEAF_WORK_CAPTURE_RESPONSE_INVALID');
      throw new Error(result.errorCode);
    }
    if (
      typeof result.captureId !== 'string' ||
      result.captureId.trim().length === 0 ||
      result.errorCode !== undefined
    )
      throw new Error('LEAF_WORK_CAPTURE_RESPONSE_INVALID');

    const invalidations = [
      queryClient.invalidateQueries([QueryKeys.leafWorkTask, accountId, groupId, taskId]),
      queryClient.invalidateQueries([QueryKeys.leafWorkTasks, accountId, groupId]),
      queryClient.invalidateQueries([QueryKeys.leafWorkOrder, accountId, groupId]),
      queryClient.invalidateQueries([QueryKeys.leafWorkOrderReferences, accountId, groupId]),
    ];
    if (conversationId && conversationId !== 'new')
      invalidations.push(
        queryClient.invalidateQueries([QueryKeys.leafRelatedWork, accountId, conversationId]),
      );
    await Promise.all(invalidations);
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
    return response;
  });
}

export function useLeafWorkOrderReferences(
  accountId: string,
  groupId: string | undefined,
  workOrderId: number,
  enabled = true,
  offset = 0,
  limit = 25,
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const unsubscribe = subscribeLeafSession(() =>
      queryClient.removeQueries([QueryKeys.leafWorkOrderReferences, accountId]),
    );
    return () => {
      unsubscribe();
      queryClient.removeQueries([QueryKeys.leafWorkOrderReferences, accountId, groupId]);
    };
  }, [accountId, groupId, queryClient]);
  return useQuery<LeafWorkOrderReferencesResponse, Error>(
    [QueryKeys.leafWorkOrderReferences, accountId, groupId, workOrderId, offset, limit],
    async () => {
      if (!groupId || !Number.isSafeInteger(workOrderId) || workOrderId < 1)
        throw new Error('LEAF_WORK_ORDER_ID_REQUIRED');
      if (!isValidWorkPageRequest(offset, limit)) throw new Error('LEAF_WORK_PAGE_INVALID');
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafWorkOrderReferences(
        groupId,
        workOrderId,
        offset,
        limit,
      );
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !result ||
        typeof result !== 'object' ||
        result.completeness !== 'bounded_captured_references' ||
        !result.linkedContent ||
        result.linkedContent.workOrders !== 'references_only' ||
        result.groupId !== groupId ||
        result.workOrderId !== workOrderId ||
        !Array.isArray(result.tasks) ||
        !isValidWorkPage(result.page, offset, limit, 'tasks', result.tasks.length) ||
        !result.tasks.every((task) => isValidLeafWorkTask(task, groupId)) ||
        result.tasks.some(
          (task) =>
            !task.subtasks.some((subtask) => subtask.work_order_id === workOrderId) ||
            task.subtasks.some(
              (subtask) =>
                subtask.work_order_id === workOrderId &&
                subtask.payload_integrity !== 'verified' &&
                subtask.payload_integrity !== 'unverified_legacy',
            ),
        )
      )
        throw new Error('LEAF_WORK_ORDER_REFERENCE_SCOPE_MISMATCH');
      return result;
    },
    {
      enabled:
        enabled &&
        !!accountId &&
        !!groupId &&
        Number.isSafeInteger(workOrderId) &&
        workOrderId > 0 &&
        isValidWorkPageRequest(offset, limit) &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
}

export function useLeafSystemWorkOrderTasks(
  accountId: string,
  groupId: string | undefined,
  workOrderId: number,
  enabled = true,
  offset = 0,
  limit = 25,
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const clear = () => queryClient.removeQueries([QueryKeys.leafSystemWorkOrderTasks, accountId]);
    const unsubscribe = subscribeLeafSession(clear);
    return () => {
      unsubscribe();
      queryClient.removeQueries([
        QueryKeys.leafSystemWorkOrderTasks,
        accountId,
        groupId,
        workOrderId,
      ]);
    };
  }, [accountId, groupId, queryClient, workOrderId]);
  return useQuery<LeafSystemWorkOrderTasksResponse, Error>(
    [QueryKeys.leafSystemWorkOrderTasks, accountId, groupId, workOrderId, offset, limit],
    async () => {
      if (!groupId || !Number.isSafeInteger(workOrderId) || workOrderId < 1)
        throw new Error('LEAF_WORK_ORDER_ID_REQUIRED');
      if (!isValidWorkPageRequest(offset, limit) || limit > 25)
        throw new Error('LEAF_WORK_PAGE_INVALID');
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafSystemWorkOrderTasks(
        groupId,
        workOrderId,
        limit,
        offset,
      );
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !result ||
        typeof result !== 'object' ||
        result.scope !== 'authorized_group_system_captures' ||
        (result.sourceCompleteness !== 'complete' &&
          result.sourceCompleteness !== 'not_established') ||
        result.groupId !== groupId ||
        result.workOrderId !== workOrderId ||
        !Array.isArray(result.tasks) ||
        !isValidWorkPage(result.page, offset, limit, 'tasks', result.tasks.length) ||
        result.tasks.some((task) => {
          if (
            !task ||
            task.scope !== 'authorized_group_system_captures' ||
            task.groupId !== groupId ||
            !Number.isSafeInteger(task.taskId) ||
            task.taskId < 1 ||
            !isRecord(task.sourcePayload) ||
            !Array.isArray(task.sourcePayload.ai_subtasks)
          )
            return true;
          const sourceTask = task.sourcePayload.ai_tasks;
          if (!isRecord(sourceTask) || sourceTask.ai_tasks_id !== task.taskId) return true;
          return !task.sourcePayload.ai_subtasks.some(
            (subtask) =>
              isRecord(subtask) &&
              Number.isSafeInteger(subtask.ai_subtasks_id) &&
              Number(subtask.ai_subtasks_id) > 0 &&
              subtask.ai_tasks_id === task.taskId &&
              subtask.id_work_order === workOrderId,
          );
        })
      )
        throw new Error('LEAF_WORK_ORDER_REFERENCE_SCOPE_MISMATCH');
      return result;
    },
    {
      enabled:
        enabled &&
        !!accountId &&
        !!groupId &&
        Number.isSafeInteger(workOrderId) &&
        workOrderId > 0 &&
        isValidWorkPageRequest(offset, limit) &&
        limit <= 25 &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
}

export function useLeafWorkOrder(
  accountId: string,
  groupId: string | undefined,
  workOrderId: number,
  offset = 0,
  limit = 25,
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const unsubscribe = subscribeLeafSession(() =>
      queryClient.removeQueries([QueryKeys.leafWorkOrder, accountId]),
    );
    return () => {
      unsubscribe();
      queryClient.removeQueries([QueryKeys.leafWorkOrder, accountId, groupId]);
    };
  }, [accountId, groupId, queryClient]);
  return useQuery<LeafWorkOrderDetailResponse, Error>(
    [QueryKeys.leafWorkOrder, accountId, groupId, workOrderId, offset, limit],
    async () => {
      if (!groupId || !Number.isSafeInteger(workOrderId) || workOrderId < 1)
        throw new Error('LEAF_WORK_ORDER_ID_REQUIRED');
      if (!isValidWorkPageRequest(offset, limit)) throw new Error('LEAF_WORK_PAGE_INVALID');
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafWorkOrder(groupId, workOrderId, offset, limit);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (result.groupId !== groupId || result.workOrderId !== workOrderId)
        throw new Error('LEAF_WORK_ORDER_SCOPE_MISMATCH');
      if (result.availability === 'reference_only' && result.snapshot === null) return result;
      if (
        result.availability !== 'captured_snapshot' ||
        !result.snapshot ||
        result.snapshot.group_id !== groupId ||
        result.snapshot.work_order_id !== workOrderId ||
        result.snapshot.reference_completeness !== 'captured_only_unconfirmed' ||
        !Array.isArray(result.snapshot.subtask_references) ||
        !isValidWorkPage(
          result.snapshot.subtask_references_page,
          offset,
          limit,
          'subtask_references',
          result.snapshot.subtask_references.length,
        ) ||
        result.snapshot.subtask_references.some(
          (reference) =>
            !reference ||
            typeof reference !== 'object' ||
            !Number.isSafeInteger(reference.task_id) ||
            reference.task_id < 1 ||
            !Number.isSafeInteger(reference.subtask_id) ||
            reference.subtask_id < 1 ||
            (reference.payload_integrity !== 'verified' &&
              reference.payload_integrity !== 'unverified_legacy'),
        )
      )
        throw new Error('LEAF_WORK_ORDER_SCOPE_MISMATCH');
      return result;
    },
    {
      enabled:
        !!accountId &&
        !!groupId &&
        Number.isSafeInteger(workOrderId) &&
        workOrderId > 0 &&
        isValidWorkPageRequest(offset, limit) &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
}

function isValidOptionalPayloadIntegrity(value: unknown): boolean {
  return value === undefined || value === 'verified' || value === 'unverified_legacy';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidLeafWorkSubtask(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const workOrderId = value.work_order_id;
  const sourceOrder = value.source_order;
  return (
    Number.isSafeInteger(value.subtask_id) &&
    Number(value.subtask_id) > 0 &&
    // LEAF uses 0 for an unresolved Work Order reference; the UI renders it as such.
    (workOrderId === null || (Number.isSafeInteger(workOrderId) && Number(workOrderId) >= 0)) &&
    (sourceOrder === null || (Number.isSafeInteger(sourceOrder) && Number(sourceOrder) >= 0)) &&
    isRecord(value.payload) &&
    isValidOptionalPayloadIntegrity(value.payload_integrity)
  );
}

function isValidLeafWorkTask(value: unknown, groupId: string): value is LeafWorkTask {
  if (!isRecord(value) || !Array.isArray(value.subtasks)) return false;
  return (
    value.group_id === groupId &&
    Number.isSafeInteger(value.task_id) &&
    Number(value.task_id) > 0 &&
    typeof value.capture_id === 'string' &&
    !!value.capture_id.trim() &&
    (typeof value.name === 'string' || value.name === null) &&
    (typeof value.status === 'string' || value.status === null) &&
    (value.house_id === undefined ||
      value.house_id === null ||
      (Number.isSafeInteger(value.house_id) && Number(value.house_id) >= 0)) &&
    (value.complaint_id === undefined ||
      value.complaint_id === null ||
      (Number.isSafeInteger(value.complaint_id) && Number(value.complaint_id) >= 0)) &&
    isRecord(value.task_payload) &&
    (value.source_payload === null || isRecord(value.source_payload)) &&
    typeof value.source_tool === 'string' &&
    !!value.source_tool.trim() &&
    typeof value.source_read_at === 'string' &&
    Number.isFinite(Date.parse(value.source_read_at)) &&
    typeof value.captured_at === 'string' &&
    Number.isFinite(Date.parse(value.captured_at)) &&
    (value.completeness === 'bounded_exact_id' ||
      value.completeness === 'legacy_incomplete_source') &&
    isValidOptionalPayloadIntegrity(value.payload_integrity) &&
    Number.isSafeInteger(value.subtask_count) &&
    Number(value.subtask_count) >= 0 &&
    typeof value.subtasks_may_be_truncated === 'boolean' &&
    value.subtasks.every(isValidLeafWorkSubtask)
  );
}

function isValidWorkPage(
  value: unknown,
  offset: number,
  limit: number,
  unit: LeafWorkPage['unit'],
  itemCount: number,
): value is LeafWorkPage {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const page = value as Partial<LeafWorkPage>;
  return (
    typeof page.offset === 'number' &&
    Number.isSafeInteger(page.offset) &&
    page.offset === offset &&
    typeof page.limit === 'number' &&
    Number.isSafeInteger(page.limit) &&
    page.limit === limit &&
    Number.isSafeInteger(itemCount) &&
    itemCount >= 0 &&
    itemCount <= page.limit &&
    page.unit === unit &&
    typeof page.total === 'number' &&
    Number.isSafeInteger(page.total) &&
    page.total >= 0 &&
    typeof page.hasMore === 'boolean' &&
    page.hasMore === offset + limit < page.total
  );
}

function isValidWorkPageRequest(offset: number, limit: number): boolean {
  return (
    Number.isSafeInteger(offset) &&
    offset >= 0 &&
    offset <= 1_000_000 &&
    Number.isSafeInteger(limit) &&
    limit >= 1 &&
    limit <= 50
  );
}

export function useLeafRelatedWork(
  accountId: string,
  conversationId: string | undefined,
  room: LeafRoom | null,
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    const clear = () => queryClient.removeQueries([QueryKeys.leafRelatedWork, accountId]);
    const unsubscribe = subscribeLeafSession(clear);
    return () => {
      unsubscribe();
      if (conversationId)
        queryClient.removeQueries([QueryKeys.leafRelatedWork, accountId, conversationId]);
    };
  }, [accountId, conversationId, queryClient]);
  const ready = room?.state === 'READY' && !!conversationId && conversationId !== 'new';
  return useQuery<LeafRelatedWorkResponse, Error>(
    [QueryKeys.leafRelatedWork, accountId, conversationId, room?.groupIds.join(':')],
    async () => {
      if (!conversationId || !room || room.state !== 'READY')
        throw new Error('LEAF_WORK_ROOM_REQUIRED');
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafRelatedWork(conversationId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !result ||
        typeof result !== 'object' ||
        result.completeness !== 'bounded_captured_tasks' ||
        !result.linkedContent ||
        result.linkedContent.workOrders !== 'references_only' ||
        !Array.isArray(result.tasks) ||
        result.tasks.some(
          (task) =>
            !isRecord(task) ||
            typeof task.group_id !== 'string' ||
            !room.groupIds.includes(task.group_id) ||
            !isValidLeafWorkTask(task, task.group_id) ||
            !isValidOptionalPayloadIntegrity(task.payload_integrity) ||
            task.subtasks.some(
              (subtask) => !isValidOptionalPayloadIntegrity(subtask.payload_integrity),
            ),
        )
      )
        throw new Error('LEAF_WORK_SCOPE_MISMATCH');
      return result;
    },
    {
      enabled: ready && isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
}

export function useLeafWorkRelation(
  accountId: string,
  conversationId: string | undefined,
  room: LeafRoom | null,
) {
  const queryClient = useQueryClient();
  const act = async (link: LeafWorkLink, send: typeof dataService.linkLeafWork) => {
    if (
      !conversationId ||
      conversationId === 'new' ||
      room?.state !== 'READY' ||
      !room.groupIds.includes(link.groupId) ||
      !Number.isSafeInteger(link.taskId) ||
      link.taskId < 1
    )
      throw new Error('LEAF_WORK_LINK_SCOPE_INVALID');
    const session = captureLeafSession(accountId);
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
    await send(conversationId, link);
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
    await queryClient.invalidateQueries([QueryKeys.leafRelatedWork, accountId, conversationId]);
    await queryClient.invalidateQueries([
      QueryKeys.leafTaskConversations,
      accountId,
      link.groupId,
      link.taskId,
    ]);
  };
  const link = useMutation((value: LeafWorkLink) => act(value, dataService.linkLeafWork));
  const unlink = useMutation((value: LeafWorkLink) => act(value, dataService.unlinkLeafWork));
  return { link, unlink };
}
