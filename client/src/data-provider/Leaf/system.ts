import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QueryKeys, dataService } from 'librechat-data-provider';
import type {
  LeafSystemWorkTask,
  LeafSystemWorkTasksResponse,
  LeafTaskEditorValue,
  LeafWorkObject,
  LeafWorkValue,
} from 'librechat-data-provider';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';

function object(value: LeafWorkValue | undefined): value is LeafWorkObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Project only real source fields required by the editor; no synthetic capture metadata. */
export function systemTaskEditorValue(
  snapshot: LeafSystemWorkTask,
  groupId: string,
  taskId: number,
): LeafTaskEditorValue {
  if (
    !snapshot ||
    snapshot.scope !== 'authorized_group_system_captures' ||
    snapshot.groupId !== groupId ||
    snapshot.taskId !== taskId ||
    !['complete', 'not_established'].includes(snapshot.sourceCompleteness) ||
    typeof snapshot.sourceReadAt !== 'string' ||
    !Number.isFinite(Date.parse(snapshot.sourceReadAt)) ||
    !object(snapshot.sourcePayload)
  )
    throw new Error('LEAF_WORK_SCOPE_MISMATCH');
  const payload = snapshot.sourcePayload;
  const task = payload.ai_tasks;
  const children = payload.ai_subtasks;
  if (
    !object(task) ||
    task.ai_tasks_id !== taskId ||
    String(task.id_group) !== groupId ||
    (task.name !== null && typeof task.name !== 'string') ||
    !Array.isArray(children)
  )
    throw new Error('LEAF_WORK_SCOPE_MISMATCH');
  const seen = new Set<number>();
  const subtasks = children.map((child) => {
    if (
      !object(child) ||
      typeof child.ai_subtasks_id !== 'number' ||
      !Number.isSafeInteger(child.ai_subtasks_id) ||
      child.ai_subtasks_id < 1 ||
      child.ai_tasks_id !== taskId ||
      seen.has(child.ai_subtasks_id)
    )
      throw new Error('LEAF_WORK_SCOPE_MISMATCH');
    seen.add(child.ai_subtasks_id);
    const workOrderId = child.id_work_order;
    return {
      subtask_id: child.ai_subtasks_id,
      payload: child,
      ...(typeof workOrderId === 'number' ? { work_order_id: workOrderId } : {}),
    };
  });
  return {
    group_id: groupId,
    task_id: taskId,
    name: task.name,
    status: typeof task.status === 'string' ? task.status : null,
    task_payload: task,
    source_read_at: snapshot.sourceReadAt,
    source_completeness: snapshot.sourceCompleteness,
    subtasks_may_be_truncated: false,
    subtasks,
  };
}

export function useLeafSystemWorkTasks(
  accountId: string,
  groupId: string | undefined,
  query: string,
  offset: number,
  status?: string,
  assignment: 'mine' | 'all' = 'mine',
) {
  const client = useQueryClient();
  useEffect(() => {
    const clear = () => client.removeQueries([QueryKeys.leafSystemWorkTasks, accountId]);
    const unsubscribe = subscribeLeafSession(clear);
    return () => {
      unsubscribe();
      client.removeQueries([QueryKeys.leafSystemWorkTasks, accountId, groupId]);
    };
  }, [client, accountId, groupId]);
  return useQuery<
    Pick<LeafSystemWorkTasksResponse, 'scope' | 'sourceCompleteness' | 'page'> & {
      tasks: LeafTaskEditorValue[];
    },
    Error
  >(
    [QueryKeys.leafSystemWorkTasks, accountId, groupId, query, offset, status, assignment],
    async () => {
      if (!groupId || !Number.isSafeInteger(offset) || offset < 0)
        throw new Error('LEAF_WORK_GROUP_REQUIRED');
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const result = await dataService.getLeafSystemWorkTasks(
        groupId,
        query,
        status,
        25,
        offset,
        assignment,
      );
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      if (
        !result ||
        result.scope !== 'authorized_group_system_captures' ||
        !['complete', 'not_established'].includes(result.sourceCompleteness) ||
        !Array.isArray(result.tasks) ||
        !result.page ||
        result.page.unit !== 'tasks' ||
        result.page.limit !== 25 ||
        result.page.offset !== offset ||
        !Number.isSafeInteger(result.page.total) ||
        result.page.total < 0 ||
        result.tasks.length > 25 ||
        result.page.hasMore !== offset + result.tasks.length < result.page.total
      )
        throw new Error('LEAF_WORK_SCOPE_MISMATCH');
      const tasks = result.tasks.map((snapshot) =>
        systemTaskEditorValue(snapshot, groupId, snapshot.taskId),
      );
      return { ...result, tasks };
    },
    {
      enabled:
        !!accountId &&
        !!groupId &&
        Number.isSafeInteger(offset) &&
        offset >= 0 &&
        isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      keepPreviousData: false,
      cacheTime: 0,
      refetchOnWindowFocus: false,
    },
  );
}

export function useLeafSystemWorkTask(
  accountId: string,
  groupId: string | undefined,
  taskId: number,
) {
  const client = useQueryClient();
  useEffect(() => {
    const clear = () => client.removeQueries([QueryKeys.leafSystemWorkTask, accountId]);
    const unsubscribe = subscribeLeafSession(clear);
    return () => {
      unsubscribe();
      client.removeQueries([QueryKeys.leafSystemWorkTask, accountId, groupId, taskId]);
    };
  }, [client, accountId, groupId, taskId]);
  return useQuery<LeafTaskEditorValue | null, Error>(
    [QueryKeys.leafSystemWorkTask, accountId, groupId, taskId],
    async () => {
      if (!groupId || !Number.isSafeInteger(taskId) || taskId < 1)
        throw new Error('LEAF_WORK_TASK_ID_REQUIRED');
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const snapshot = await dataService.getLeafSystemWorkTask(groupId, taskId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      return snapshot === null ? null : systemTaskEditorValue(snapshot, groupId, taskId);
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
