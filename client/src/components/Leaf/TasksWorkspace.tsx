import { useState } from 'react';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  Button,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
  TableRowHeader,
} from '@librechat/client';
import type {
  LeafGroup,
  LeafWorkPage,
  LeafStoredWorkOrderSnapshot,
  LeafWorkObject,
  LeafWorkTask,
} from 'librechat-data-provider';
import {
  useCaptureLeafWork,
  useLeafLifecycle,
  useLeafConversationRoom,
  useLeafRelatedWork,
  useLeafTaskConversations,
  useLeafWorkOrder,
  useLeafWorkRelation,
  useLeafWorkOrderReferences,
  useLeafWorkAttempts,
  useLeafWorkTask,
  useLeafWorkTasks,
} from '~/data-provider/Leaf';
import FeatureAccess, { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
import { currentContext } from '~/data-provider/Leaf/context';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useAuthContext } from '~/hooks/AuthContext';
import { formatDisplayDateTime } from '~/utils/date';
import useLocalize from '~/hooks/useLocalize';
import { sortLeafGroups } from './groupSort';
import TaskSubtasks from './TaskSubtasks';
import TaskDetail from './TaskDetail';
import TaskEditor from './TaskEditor';
import WorkDate from './WorkDate';

const isUsable = (group: LeafGroup) =>
  !!group.snapshot && (group.state === 'FRESH' || group.state === 'CACHED');

function ReadFailure({
  message,
  retry,
  pending,
}: {
  message: string;
  retry: () => void;
  pending: boolean;
}) {
  const localize = useLocalize();
  return (
    <div role="alert" className="space-y-2">
      <p>{message}</p>
      <Button type="button" variant="outline" disabled={pending} onClick={retry}>
        {localize(pending ? 'com_ui_loading' : 'com_ui_retry')}
      </Button>
    </div>
  );
}

function TaskIndex({
  accountId,
  groupId,
  chatId,
  canReadWorkOrders,
}: {
  accountId: string;
  groupId: string;
  chatId: string | null;
  canReadWorkOrders: boolean;
}) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const [input, setInput] = useState('');
  const [query, setQuery] = useState('');
  const [statusInput, setStatusInput] = useState('');
  const [status, setStatus] = useState<string | undefined>();
  const [offset, setOffset] = useState(0);
  const result = useLeafWorkTasks(accountId, groupId, query, offset, status);
  const attempts = useLeafWorkAttempts(accountId, groupId);
  const tasks = result.isError ? undefined : result.data?.tasks;
  const page = result.isError ? undefined : result.data?.page;
  const open = (task: LeafWorkTask, details = false) => {
    const params = new URLSearchParams();
    if (details) params.set('view', 'details');
    if (chatId) params.set('chat', chatId);
    const queryString = params.toString();
    navigate(
      `/tasks/${encodeURIComponent(groupId)}/${task.task_id}${queryString ? `?${queryString}` : ''}`,
    );
  };
  return (
    <section className="flex min-w-0 flex-col gap-4">
      <form
        className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4"
        onSubmit={(event) => {
          event.preventDefault();
          setOffset(0);
          setQuery(input.trim());
          setStatus(statusInput.trim() || undefined);
        }}
      >
        <div className="min-w-0 space-y-1 lg:col-span-2">
          <Label htmlFor="leaf-task-search">{localize('com_ui_wo_search')}</Label>
          <Input
            id="leaf-task-search"
            value={input}
            maxLength={200}
            onChange={(event) => setInput(event.target.value)}
            className="min-w-0"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="leaf-task-status">{localize('com_ui_leaf_tasks_column_status')}</Label>
          <Input
            id="leaf-task-status"
            value={statusInput}
            maxLength={200}
            onChange={(event) => setStatusInput(event.target.value)}
            className="min-w-0"
          />
        </div>
        <Button type="submit" variant="outline">
          {localize('com_ui_leaf_work_search')}
        </Button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-text-secondary text-sm">
          {page && localize('com_ui_leaf_tasks_result_count', { count: page.total })}
        </p>
        <Button
          type="button"
          variant="outline"
          disabled={result.isFetching}
          onClick={() => void result.refetch()}
        >
          {localize(result.isFetching ? 'com_ui_loading' : 'com_ui_refresh')}
        </Button>
      </div>
      {result.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
      {result.isError && (
        <ReadFailure
          message={localize('com_ui_leaf_work_error')}
          pending={result.isFetching}
          retry={() => void result.refetch()}
        />
      )}
      {tasks?.length === 0 && <p role="status">{localize('com_ui_leaf_work_empty')}</p>}
      {tasks && (
        <>
          <div
            role="region"
            aria-label={localize('com_ui_leaf_tasks_title')}
            tabIndex={0}
            className="focus-visible:outline-border-heavy overflow-x-auto focus-visible:outline focus-visible:outline-2"
          >
            <Table
              unwrapped
              aria-label={localize('com_ui_leaf_tasks_title')}
              aria-describedby="leaf-task-index-scope"
              aria-busy={result.isFetching}
              className="w-max min-w-full"
            >
              <TableHeader>
                <TableRow>
                  {(
                    [
                      'com_ui_leaf_tasks_column_id',
                      'com_ui_wo_name',
                      'com_ui_leaf_tasks_column_status',
                      'com_ui_leaf_tasks_column_priority',
                      'com_ui_work_created_datetime',
                      'com_ui_work_target_datetime',
                      'com_ui_leaf_tasks_column_subtasks',
                      ...(canReadWorkOrders
                        ? (['com_ui_leaf_tasks_column_work_orders'] as const)
                        : []),
                      'com_ui_leaf_tasks_column_actions',
                    ] as const
                  ).map((key) => (
                    <TableHead key={key} scope="col" size="compact" className="whitespace-nowrap">
                      {localize(key)}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {tasks.map((task) => {
                  const references = task.subtasks.reduce<{
                    ids: Set<number>;
                    hasUnresolvedReference: boolean;
                    invalidReferences: { subtaskId: number; workOrderId: number }[];
                  }>(
                    (result, subtask) => {
                      const workOrderId = subtask.work_order_id;
                      if (workOrderId === 0) result.hasUnresolvedReference = true;
                      if (
                        workOrderId !== null &&
                        Number.isSafeInteger(workOrderId) &&
                        workOrderId > 0
                      ) {
                        result.ids.add(workOrderId);
                      } else if (workOrderId !== null && workOrderId !== 0) {
                        result.invalidReferences.push({
                          subtaskId: subtask.subtask_id,
                          workOrderId,
                        });
                      }
                      return result;
                    },
                    {
                      ids: new Set<number>(),
                      hasUnresolvedReference: false,
                      invalidReferences: [],
                    },
                  );
                  const workOrderIds = Array.from(references.ids);
                  const priority = task.task_payload.priority;
                  let priorityText: string | undefined;
                  if (priority !== undefined && priority !== null) {
                    priorityText =
                      typeof priority === 'object' ? JSON.stringify(priority) : String(priority);
                  }
                  const taskLabel = localize('com_ui_leaf_work_task_id', {
                    id: String(task.task_id),
                  });

                  return (
                    <TableRow key={task.capture_id}>
                      <TableRowHeader size="compact" className="align-top whitespace-nowrap">
                        <button
                          type="button"
                          aria-label={taskLabel}
                          className="text-link rounded-sm text-left font-medium underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
                          onClick={() => open(task)}
                        >
                          {task.task_id}
                        </button>
                      </TableRowHeader>
                      <TableCell size="compact" className="w-72 max-w-72 align-top">
                        <Link
                          className="text-link block truncate font-medium underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
                          title={task.name ?? undefined}
                          to={`/tasks/${encodeURIComponent(groupId)}/${task.task_id}${chatId ? `?chat=${encodeURIComponent(chatId)}` : ''}`}
                        >
                          {task.name}
                        </Link>
                        {task.completeness === 'legacy_incomplete_source' && (
                          <p className="text-text-secondary text-xs">
                            {localize('com_ui_leaf_work_legacy')}
                          </p>
                        )}
                      </TableCell>
                      <TableCell size="compact" className="align-top whitespace-nowrap">
                        {task.status}
                      </TableCell>
                      <TableCell size="compact" className="max-w-48 align-top break-words">
                        {priorityText}
                      </TableCell>
                      <TableCell size="compact" className="align-top whitespace-nowrap">
                        <WorkDate value={task.task_payload.entry_date} />
                      </TableCell>
                      <TableCell size="compact" className="align-top whitespace-nowrap">
                        <WorkDate value={task.task_payload.end_date} />
                      </TableCell>
                      <TableCell size="compact" className="align-top">
                        <span
                          aria-label={localize('com_ui_leaf_work_captured_subtasks', {
                            count: task.subtasks.length,
                          })}
                          aria-describedby={
                            task.subtasks_may_be_truncated ? 'leaf-task-subtask-scope' : undefined
                          }
                        >
                          {task.subtasks.length}
                          {task.subtasks_may_be_truncated && (
                            <span aria-hidden="true" className="text-text-secondary ml-1">
                              *
                            </span>
                          )}
                        </span>
                      </TableCell>
                      {canReadWorkOrders && (
                        <TableCell size="compact" className="min-w-44 align-top">
                          <span className="sr-only">
                            {localize('com_ui_leaf_work_order_reference_count', {
                              count: workOrderIds.length,
                            })}
                          </span>
                          {workOrderIds.length > 0 && (
                            <ul className="flex flex-wrap gap-x-3 gap-y-1">
                              {workOrderIds.map((workOrderId) => (
                                <li key={workOrderId}>
                                  <Link
                                    className="text-link font-medium whitespace-nowrap underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
                                    aria-label={localize('com_ui_leaf_work_order_reference_link', {
                                      id: String(workOrderId),
                                    })}
                                    to={`/tasks/${encodeURIComponent(groupId)}/work-orders/${workOrderId}?task=${task.task_id}`}
                                  >
                                    {localize('com_ui_leaf_work_order_group', {
                                      id: String(workOrderId),
                                    })}
                                  </Link>
                                </li>
                              ))}
                            </ul>
                          )}
                          {references.hasUnresolvedReference && (
                            <p className="text-text-secondary mt-1 text-xs">
                              {localize('com_ui_leaf_work_order_unresolved_zero_card')}
                            </p>
                          )}
                          {references.invalidReferences.map(({ subtaskId, workOrderId }) => (
                            <p key={subtaskId} className="text-text-secondary mt-1 text-xs">
                              {localize('com_ui_leaf_work_order_invalid_reference', {
                                subtaskId: String(subtaskId),
                                workOrderId: String(workOrderId),
                              })}
                            </p>
                          ))}
                        </TableCell>
                      )}
                      <TableCell size="compact" className="align-top">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label={`${localize('com_ui_details')} ${taskLabel}`}
                          onClick={() => open(task, true)}
                        >
                          {localize('com_ui_details')}
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          {page && <WorkPageControls page={page} onOffsetChange={setOffset} />}
          <details className="text-text-secondary text-sm">
            <summary>{localize('com_ui_wo_source')}</summary>
            <p id="leaf-task-index-scope">{localize('com_ui_leaf_tasks_index_scope')}</p>
            {tasks.some((task) => task.subtasks_may_be_truncated) && (
              <p id="leaf-task-subtask-scope">{localize('com_ui_leaf_work_subtasks_truncated')}</p>
            )}
          </details>
        </>
      )}
      <section
        className="text-text-secondary space-y-3 text-sm"
        aria-labelledby="leaf-work-attempts-title"
      >
        <details>
          <summary>
            <h2 id="leaf-work-attempts-title" className="font-semibold">
              {localize('com_ui_leaf_work_attempts_title')}
            </h2>
          </summary>
          <p className="text-text-secondary text-sm">
            {localize('com_ui_leaf_work_attempts_scope')}
          </p>
          {attempts.isLoading && (
            <p role="status">{localize('com_ui_leaf_work_attempts_loading')}</p>
          )}
          {attempts.isError && (
            <ReadFailure
              message={localize('com_ui_leaf_work_attempts_error')}
              pending={attempts.isFetching}
              retry={() => void attempts.refetch()}
            />
          )}
          {attempts.isSuccess && attempts.data?.attempts.length === 0 && (
            <p role="status">{localize('com_ui_leaf_work_attempts_empty')}</p>
          )}
          {attempts.isSuccess && attempts.data && attempts.data.attempts.length > 0 && (
            <ul className="space-y-2" aria-label={localize('com_ui_leaf_work_attempts_title')}>
              {attempts.data.attempts.map((attempt, index) => (
                <li
                  key={`${attempt.task_id}:${attempt.attempted_at}:${index}`}
                  className="border-border-light flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-md border p-3"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-medium">
                      {localize(
                        attempt.outcome === 'captured'
                          ? 'com_ui_leaf_work_attempt_captured'
                          : 'com_ui_leaf_work_attempt_failed',
                      )}
                    </span>
                    <span>
                      {localize('com_ui_leaf_work_task_id', { id: String(attempt.task_id) })}
                    </span>
                    {attempt.outcome === 'failed' && attempt.error_code && (
                      <span className="text-text-secondary text-sm">{attempt.error_code}</span>
                    )}
                  </div>
                  <time
                    className="text-text-secondary text-sm"
                    dateTime={new Date(attempt.attempted_at).toISOString()}
                  >
                    {formatDisplayDateTime(new Date(attempt.attempted_at))}
                  </time>
                </li>
              ))}
            </ul>
          )}
        </details>
      </section>
    </section>
  );
}

function TaskPageContent({
  task,
  canReadWorkOrders,
  accountId,
}: {
  task: LeafWorkTask;
  canReadWorkOrders: boolean;
  accountId: string;
}) {
  const localize = useLocalize();
  const [params] = useSearchParams();
  const listParams = new URLSearchParams(params);
  listParams.delete('view');
  listParams.delete('subtask');
  const query = listParams.toString();
  return params.get('view') === 'details' ? (
    <>
      <Link
        className="text-link inline-block underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
        to={`/tasks/${encodeURIComponent(task.group_id)}/${task.task_id}${query ? `?${query}` : ''}`}
      >
        {localize('com_ui_leaf_tasks_back_subtasks')}
      </Link>
      <TaskEditor task={task} accountId={accountId} />
      <TaskDetail task={task} canReadWorkOrders={canReadWorkOrders} />
    </>
  ) : (
    <TaskSubtasks task={task} canReadWorkOrders={canReadWorkOrders} accountId={accountId} />
  );
}

function TaskPage({
  accountId,
  groupId,
  taskId,
  chatId,
  groups,
  canReadWorkOrders,
}: {
  accountId: string;
  groupId: string;
  taskId: number;
  chatId: string | null;
  groups: LeafGroup[];
  canReadWorkOrders: boolean;
}) {
  const localize = useLocalize();
  const group = groups.find((entry) => entry.groupId === groupId && isUsable(entry));
  const canUpdateTasks = useHasAccess({
    permissionType: PermissionTypes.LEAF_TASKS,
    permission: Permissions.UPDATE,
  });
  const exactIdValid = Number.isSafeInteger(taskId) && taskId > 0;
  const result = useLeafWorkTask(accountId, exactIdValid ? group?.groupId : undefined, taskId);
  const task = result.isSuccess ? result.data : undefined;
  const [chatOffset, setChatOffset] = useState(0);
  const taskChats = useLeafTaskConversations(
    accountId,
    task ? group?.groupId : undefined,
    taskId,
    chatOffset,
  );
  const bound = useLeafConversationRoom(accountId, chatId ?? undefined, !!chatId && !!group);
  const room = bound.error || bound.data?.state !== 'READY' ? null : bound.data;
  const eligible = !!task && room?.groupIds.includes(groupId) === true;
  const related = useLeafRelatedWork(accountId, eligible ? (chatId ?? undefined) : undefined, room);
  const relation = useLeafWorkRelation(
    accountId,
    eligible ? (chatId ?? undefined) : undefined,
    room,
  );
  const capture = useCaptureLeafWork(
    accountId,
    exactIdValid ? group?.groupId : undefined,
    taskId,
    eligible ? (chatId ?? undefined) : undefined,
  );
  const linked = related.data?.tasks.some(
    (entry) => entry.group_id === groupId && entry.task_id === taskId,
  );
  const action = linked ? relation.unlink : relation.link;
  const returnUrl = chatId ? `/c/${encodeURIComponent(chatId)}` : '/tasks';
  return (
    <div className="min-w-0 space-y-4">
      <Link
        className="text-link inline-block underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
        to={returnUrl}
      >
        {localize(chatId ? 'com_ui_leaf_tasks_return_chat' : 'com_ui_leaf_tasks_return_list')}
      </Link>
      {!group && <p role="alert">{localize('com_ui_leaf_tasks_group_unavailable')}</p>}
      {group && !exactIdValid && <p role="alert">{localize('com_ui_leaf_tasks_invalid_id')}</p>}
      {group && exactIdValid && result.isLoading && (
        <p role="status">{localize('com_ui_loading')}</p>
      )}
      {group && result.isError && (
        <ReadFailure
          message={localize('com_ui_leaf_work_error')}
          pending={result.isFetching}
          retry={() => void result.refetch()}
        />
      )}
      {group && task && (
        <>
          <section className="space-y-2" aria-label={localize('com_ui_leaf_tasks_refresh_section')}>
            <Button variant="outline" disabled={capture.isLoading} onClick={() => capture.mutate()}>
              {localize(
                capture.isLoading ? 'com_ui_leaf_tasks_refreshing' : 'com_ui_leaf_tasks_refresh',
              )}
            </Button>
            <p className="text-text-secondary text-sm">
              {localize('com_ui_leaf_tasks_refresh_scope')}
            </p>
            {capture.isSuccess && (
              <p role="status">{localize('com_ui_leaf_tasks_refresh_success')}</p>
            )}
            {capture.isError && <p role="alert">{localize('com_ui_leaf_tasks_refresh_error')}</p>}
          </section>
          <TaskPageContent
            task={task}
            canReadWorkOrders={canReadWorkOrders}
            accountId={accountId}
          />
          <section
            className="border-border-medium space-y-3 border-t pt-4"
            aria-label={localize('com_ui_leaf_task_chats_title')}
          >
            <h3 className="font-semibold">{localize('com_ui_leaf_task_chats_title')}</h3>
            {taskChats.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
            {taskChats.isError && (
              <ReadFailure
                message={localize('com_ui_leaf_task_chats_error')}
                pending={taskChats.isFetching}
                retry={() => void taskChats.refetch()}
              />
            )}
            {taskChats.isSuccess && taskChats.data?.conversations.length === 0 && (
              <p role="status">
                {localize(
                  taskChats.data.page.candidateTotal === 0
                    ? 'com_ui_leaf_task_chats_empty'
                    : 'com_ui_leaf_task_chats_unavailable_page',
                )}
              </p>
            )}
            {taskChats.isSuccess && taskChats.data && (
              <>
                {taskChats.data.conversations.length > 0 && (
                  <ul className="space-y-2">
                    {taskChats.data.conversations.map((conversation) => (
                      <li
                        key={conversation.conversation_id}
                        className="border-border-medium flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
                      >
                        <Link
                          className="text-link break-all underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
                          to={`/c/${encodeURIComponent(conversation.conversation_id)}`}
                        >
                          {localize('com_ui_leaf_task_chat_open', {
                            id: conversation.conversation_id.slice(0, 8),
                          })}
                        </Link>
                        <span className="text-text-secondary text-sm">
                          {localize('com_ui_leaf_task_chat_linked', {
                            time: formatDisplayDateTime(new Date(conversation.linked_at)),
                          })}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <nav
                  aria-label={localize('com_ui_leaf_task_chats_pagination')}
                  className="flex items-center gap-3"
                >
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={chatOffset === 0}
                    onClick={() => setChatOffset(Math.max(0, chatOffset - 25))}
                  >
                    {localize('com_ui_leaf_work_previous')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!taskChats.data.page.hasMore}
                    onClick={() => setChatOffset(chatOffset + 25)}
                  >
                    {localize('com_ui_leaf_work_next')}
                  </Button>
                </nav>
              </>
            )}
          </section>
          {chatId && (
            <section
              className="border-border-medium border-t pt-4"
              aria-label={localize('com_ui_leaf_related_title')}
            >
              {bound.error && (
                <ReadFailure
                  message={localize('com_ui_leaf_tasks_link_unavailable')}
                  pending={bound.isFetching}
                  retry={() => void bound.refetch()}
                />
              )}
              {!eligible && !bound.error && (bound.isLoading || bound.isFetching) && (
                <p role="status">{localize('com_ui_loading')}</p>
              )}
              {!eligible && !bound.error && !bound.isLoading && !bound.isFetching && (
                <p role="status">{localize('com_ui_leaf_tasks_link_unavailable')}</p>
              )}
              {eligible && related.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
              {eligible && related.isError && (
                <ReadFailure
                  message={localize('com_ui_leaf_related_error')}
                  pending={related.isFetching}
                  retry={() => void related.refetch()}
                />
              )}
              {eligible && canUpdateTasks && !related.isError && related.data && (
                <Button
                  variant="outline"
                  disabled={action.isLoading}
                  onClick={() => action.mutate({ groupId, taskId })}
                >
                  {localize(
                    linked ? 'com_ui_leaf_tasks_unlink_chat' : 'com_ui_leaf_tasks_link_chat',
                  )}
                </Button>
              )}
              {action.isError && (
                <p role="alert">{localize('com_ui_leaf_related_action_failed')}</p>
              )}
            </section>
          )}
        </>
      )}
      {group && result.isSuccess && !task && (
        <p role="status">{localize('com_ui_leaf_tasks_exact_unavailable')}</p>
      )}
    </div>
  );
}

function WorkOrderReferencesPage({
  accountId,
  groupId,
  workOrderId,
  sourceTaskId,
  groups,
}: {
  accountId: string;
  groupId: string;
  workOrderId: number;
  sourceTaskId: string | null;
  groups: LeafGroup[];
}) {
  const localize = useLocalize();
  const [offset, setOffset] = useState(0);
  const group = groups.find((entry) => entry.groupId === groupId && isUsable(entry));
  const exactIdValid = Number.isSafeInteger(workOrderId) && workOrderId > 0;
  const parsedSourceTaskId =
    sourceTaskId && /^[1-9]\d*$/.test(sourceTaskId) ? Number(sourceTaskId) : NaN;
  const detail = useLeafWorkOrder(
    accountId,
    exactIdValid ? group?.groupId : undefined,
    workOrderId,
    offset,
  );
  const snapshot =
    !detail.isError && detail.data?.availability === 'captured_snapshot'
      ? detail.data.snapshot
      : null;
  const referenceOnly =
    exactIdValid && !detail.isError && detail.data?.availability === 'reference_only';
  const references = useLeafWorkOrderReferences(
    accountId,
    exactIdValid && referenceOnly ? group?.groupId : undefined,
    workOrderId,
    referenceOnly,
    offset,
  );
  const returnToTask = Number.isSafeInteger(parsedSourceTaskId) && parsedSourceTaskId > 0;

  return (
    <section className="min-w-0 space-y-4">
      <Link
        className="text-link inline-block underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
        to={returnToTask ? `/tasks/${encodeURIComponent(groupId)}/${parsedSourceTaskId}` : '/tasks'}
      >
        {localize(
          returnToTask ? 'com_ui_leaf_work_order_return_task' : 'com_ui_leaf_tasks_return_list',
          returnToTask ? { id: String(parsedSourceTaskId) } : undefined,
        )}
      </Link>
      {!group && <p role="alert">{localize('com_ui_leaf_tasks_group_unavailable')}</p>}
      {group && !exactIdValid && <p role="alert">{localize('com_ui_leaf_tasks_invalid_id')}</p>}
      {group && exactIdValid && (
        <>
          <header className="space-y-2">
            <h2 className="text-xl font-semibold">
              {localize('com_ui_leaf_work_order_detail_page', { id: String(workOrderId) })}
            </h2>
            <p className="text-text-secondary text-sm">
              {localize('com_ui_leaf_work_group', { name: group.name })}
            </p>
          </header>
          {detail.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
          {detail.isError && (
            <ReadFailure
              message={localize('com_ui_leaf_work_error')}
              pending={detail.isFetching}
              retry={() => void detail.refetch()}
            />
          )}
          {snapshot && (
            <WorkOrderSnapshot
              snapshot={snapshot}
              workOrderId={workOrderId}
              onOffsetChange={setOffset}
            />
          )}
          {referenceOnly && (
            <>
              <p className="text-text-secondary text-sm">
                {localize('com_ui_leaf_work_order_references_only')}
              </p>
              {references.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
              {references.isError && (
                <ReadFailure
                  message={localize('com_ui_leaf_work_error')}
                  pending={references.isFetching}
                  retry={() => void references.refetch()}
                />
              )}
            </>
          )}
          {referenceOnly && references.isSuccess && references.data?.page.total === 0 && (
            <p role="status">{localize('com_ui_leaf_work_order_reference_empty')}</p>
          )}
          {referenceOnly &&
            !references.isError &&
            references.data &&
            references.data.tasks.length > 0 && (
              <ul className="space-y-3">
                {references.data.tasks.map((task) => (
                  <li key={task.capture_id}>
                    <WorkOrderTaskReference task={task} workOrderId={workOrderId} />
                  </li>
                ))}
              </ul>
            )}
          {referenceOnly && !references.isError && references.data?.page && (
            <WorkPageControls page={references.data.page} onOffsetChange={setOffset} />
          )}
        </>
      )}
    </section>
  );
}

function WorkOrderSnapshot({
  snapshot,
  workOrderId,
  onOffsetChange,
}: {
  snapshot: LeafStoredWorkOrderSnapshot;
  workOrderId: number;
  onOffsetChange: (offset: number) => void;
}) {
  const localize = useLocalize();
  return (
    <article className="border-border-medium min-w-0 space-y-4 rounded-lg border p-4">
      <h3 className="text-lg font-semibold">
        {localize('com_ui_leaf_work_order_stored_snapshot')}
      </h3>
      {snapshot.source_payload?.completeness === 'summary_only' && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_leaf_work_order_summary_only')}
        </p>
      )}
      <dl className="grid grid-cols-1 gap-x-5 gap-y-2 sm:grid-cols-2">
        <SnapshotMetadata
          label={localize('com_ui_leaf_work_order_source_identity')}
          value={snapshot.source_identity}
        />
        <SnapshotMetadata
          label={localize('com_ui_leaf_work_order_source_tool')}
          value={snapshot.source_tool}
        />
        <SnapshotMetadata
          label={localize('com_ui_leaf_work_order_source_read_at')}
          value={formatDisplayDateTime(new Date(snapshot.source_read_at))}
        />
        <SnapshotMetadata
          label={localize('com_ui_leaf_work_order_captured_at')}
          value={formatDisplayDateTime(new Date(snapshot.captured_at))}
        />
        <SnapshotMetadata
          label={localize('com_ui_leaf_work_order_payload_hash')}
          value={snapshot.source_payload_hash}
        />
      </dl>
      <section className="space-y-2" aria-label={localize('com_ui_leaf_work_order_payload')}>
        <h4 className="text-sm font-medium">{localize('com_ui_leaf_work_order_payload')}</h4>
        <JsonFields value={snapshot.source_payload} />
      </section>
      <section className="space-y-2" aria-label={localize('com_ui_leaf_work_order_snapshot_links')}>
        <h4 className="text-sm font-medium">{localize('com_ui_leaf_work_order_snapshot_links')}</h4>
        <p className="text-text-secondary text-sm">
          {localize('com_ui_leaf_work_order_snapshot_links_completeness')}
        </p>
        <WorkPageControls page={snapshot.subtask_references_page} onOffsetChange={onOffsetChange} />
        {snapshot.subtask_references.length === 0 && (
          <p role="status" className="text-text-secondary text-sm">
            {localize('com_ui_leaf_work_order_snapshot_links_empty')}
          </p>
        )}
        {snapshot.subtask_references.length > 0 && (
          <ul className="space-y-2">
            {snapshot.subtask_references.map((reference) => (
              <li
                key={`${reference.task_capture_id}:${reference.subtask_id}`}
                className="border-border-light rounded-md border p-3"
              >
                <Link
                  className="text-link font-medium underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
                  to={`/tasks/${encodeURIComponent(snapshot.group_id)}/${reference.task_id}`}
                >
                  {localize('com_ui_leaf_work_task_id', { id: String(reference.task_id) })}
                </Link>
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_leaf_work_subtask_id', {
                    id: String(reference.subtask_id),
                  })}
                </p>
                <p className="text-text-secondary text-xs">
                  {localize(
                    reference.payload_integrity === 'verified'
                      ? 'com_ui_leaf_work_payload_integrity_verified'
                      : 'com_ui_leaf_work_payload_integrity_unverified_legacy',
                  )}
                </p>
                <JsonFields value={reference.subtask_payload} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="text-text-secondary text-xs">
        {localize('com_ui_leaf_work_order_snapshot_scope', { id: String(workOrderId) })}
      </p>
    </article>
  );
}

function WorkPageControls({
  page,
  onOffsetChange,
}: {
  page: LeafWorkPage;
  onOffsetChange: (offset: number) => void;
}) {
  const localize = useLocalize();
  const start = page.total === 0 ? 0 : Math.min(page.offset + 1, page.total);
  const end = Math.min(page.offset + page.limit, page.total);
  const summaryKey =
    page.unit === 'tasks'
      ? 'com_ui_leaf_work_page_summary_tasks'
      : 'com_ui_leaf_work_page_summary_references';
  return (
    <nav
      className="flex flex-wrap items-center justify-between gap-2"
      aria-label={localize('com_ui_leaf_work_pagination')}
    >
      <p className="text-text-secondary text-sm">
        {localize(summaryKey, {
          start: String(start),
          end: String(end),
          total: String(page.total),
        })}
      </p>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={page.offset === 0}
          onClick={() => onOffsetChange(Math.max(0, page.offset - page.limit))}
        >
          {localize('com_ui_leaf_work_previous')}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!page.hasMore}
          onClick={() => onOffsetChange(page.offset + page.limit)}
        >
          {localize('com_ui_leaf_work_next')}
        </Button>
      </div>
    </nav>
  );
}

function SnapshotMetadata({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-text-secondary text-xs font-medium">{label}</dt>
      <dd className="text-sm break-words">{value}</dd>
    </div>
  );
}

function JsonFields({ value }: { value: LeafWorkObject }) {
  return (
    <dl className="grid grid-cols-1 gap-x-5 gap-y-2 sm:grid-cols-2">
      {Object.entries(value).map(([field, content]) => (
        <div key={field} className="min-w-0">
          <dt className="text-text-secondary text-xs font-medium break-all">{field}</dt>
          <dd className="min-w-0 text-sm break-words">
            <pre className="font-sans text-sm break-words whitespace-pre-wrap">
              {typeof content === 'object' && content !== null
                ? JSON.stringify(content, null, 2)
                : String(content)}
            </pre>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function WorkOrderTaskReference({
  task,
  workOrderId,
}: {
  task: LeafWorkTask;
  workOrderId: number;
}) {
  const localize = useLocalize();
  const linkedSubtasks = task.subtasks.filter((subtask) => subtask.work_order_id === workOrderId);

  return (
    <article className="border-border-medium min-w-0 space-y-3 rounded-lg border p-4">
      <header className="space-y-1">
        <Link
          className="text-link font-medium underline underline-offset-4 focus-visible:ring-2 focus-visible:outline-none"
          to={`/tasks/${encodeURIComponent(task.group_id)}/${task.task_id}`}
        >
          {localize('com_ui_leaf_work_task_id', { id: String(task.task_id) })}
        </Link>
        {task.name && <h3 className="text-base font-medium break-words">{task.name}</h3>}
        {task.status && <p className="text-text-secondary text-sm">{task.status}</p>}
        {task.subtasks_may_be_truncated && (
          <p className="text-text-secondary text-sm">
            {localize('com_ui_leaf_work_order_links_partial')}
          </p>
        )}
        <p className="text-text-secondary text-xs">
          {localize('com_ui_leaf_work_captured', {
            time: formatDisplayDateTime(new Date(task.source_read_at)),
          })}
        </p>
      </header>
      <section aria-label={localize('com_ui_leaf_tasks_subtasks')} className="space-y-2">
        <h4 className="text-sm font-medium">{localize('com_ui_leaf_tasks_subtasks')}</h4>
        {linkedSubtasks.map((subtask) => (
          <div
            key={subtask.subtask_id}
            className="border-border-light space-y-2 rounded-md border p-3"
          >
            <p className="font-medium">
              {localize('com_ui_leaf_work_subtask_id', { id: String(subtask.subtask_id) })}
              {' → '}
              {localize('com_ui_leaf_work_order_reference', { id: String(workOrderId) })}
            </p>
            {subtask.payload_integrity && (
              <p className="text-text-secondary text-xs">
                {localize(
                  subtask.payload_integrity === 'verified'
                    ? 'com_ui_leaf_work_reference_integrity_verified'
                    : 'com_ui_leaf_work_reference_integrity_unverified_legacy',
                )}
              </p>
            )}
            <dl className="grid grid-cols-1 gap-x-5 gap-y-2 sm:grid-cols-2">
              {Object.entries(subtask.payload).map(([field, value]) => (
                <div key={field} className="min-w-0">
                  <dt className="text-text-secondary text-xs font-medium break-all">{field}</dt>
                  <dd className="min-w-0 text-sm break-words">
                    <pre className="font-sans text-sm break-words whitespace-pre-wrap">
                      {typeof value === 'object' && value !== null
                        ? JSON.stringify(value, null, 2)
                        : String(value)}
                    </pre>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </section>
    </article>
  );
}

export default function TasksWorkspace() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const canReadWorkOrders = useFeatureAccess(PermissionTypes.LEAF_WORK_ORDERS, true);
  const { groupId, taskId, workOrderId } = useParams();
  const [params] = useSearchParams();
  if (user?.provider !== 'leaf') return <Navigate to="/c/new" replace />;
  return (
    <AccountTasksWorkspace
      key={user.id}
      accountId={user.id}
      groupId={groupId}
      taskId={taskId}
      workOrderId={workOrderId}
      sourceTaskId={params.get('task')}
      chatId={params.get('chat')}
      title={localize('com_ui_leaf_tasks_title')}
      canReadWorkOrders={canReadWorkOrders}
    />
  );
}

function AccountTasksWorkspace({
  accountId,
  groupId,
  taskId,
  workOrderId,
  sourceTaskId,
  chatId,
  title,
  canReadWorkOrders,
}: {
  accountId: string;
  groupId?: string;
  taskId?: string;
  workOrderId?: string;
  sourceTaskId: string | null;
  chatId: string | null;
  title: string;
  canReadWorkOrders: boolean;
}) {
  const localize = useLocalize();
  const groupSelectionKey = `leaf:tasks:selected-group:v1:${accountId}`;
  const [selectedGroup, setSelectedGroup] = useState(() => {
    try {
      return window.localStorage.getItem(groupSelectionKey) ?? '';
    } catch {
      return '';
    }
  });
  const { context } = useLeafLifecycle(accountId);
  const view =
    context.data && !context.locked && !context.isError ? currentContext(context.data) : null;
  const groups = view?.accountId === accountId ? view.groups.filter(isUsable) : [];
  const sortedGroups = sortLeafGroups(
    groups,
    (group) => group.name || localize('com_ui_leaf_group_id', { id: group.groupId }),
  );
  const validGroup = groups.find((group) => group.groupId === selectedGroup);
  const selectGroup = (nextGroupId: string) => {
    setSelectedGroup(nextGroupId);
    try {
      window.localStorage.setItem(groupSelectionKey, nextGroupId);
    } catch {
      // Keep the current selection usable when browser storage is unavailable.
    }
  };
  const parsedTaskId = taskId && /^[1-9]\d*$/.test(taskId) ? Number(taskId) : NaN;
  const parsedWorkOrderId =
    workOrderId && /^[1-9]\d*$/.test(workOrderId) ? Number(workOrderId) : NaN;
  let contextLabel: 'com_ui_loading' | 'com_ui_leaf_session_locked' | 'com_ui_leaf_context_failed' =
    'com_ui_loading';
  if (context.locked) contextLabel = 'com_ui_leaf_session_locked';
  else if (context.isError) contextLabel = 'com_ui_leaf_context_failed';
  return (
    <main className="bg-surface-primary text-text-primary h-full min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-6">
      <div className="mx-auto w-full max-w-7xl space-y-5">
        <header className="flex items-center gap-3">
          <OpenSidebar className="md:hidden" testId="tasks-open-sidebar-button" />
          <h1 className="text-2xl font-semibold">{title}</h1>
        </header>
        {!view && context.isError && !context.locked && (
          <ReadFailure
            message={localize('com_ui_leaf_context_failed')}
            pending={context.isFetching}
            retry={() => void context.refetch()}
          />
        )}
        {!view && (!context.isError || context.locked) && (
          <p role={context.isError || context.locked ? 'alert' : 'status'}>
            {localize(contextLabel)}
          </p>
        )}
        {view && !groupId && (
          <>
            <div className="max-w-sm space-y-2">
              <Label htmlFor="leaf-tasks-group">{localize('com_ui_leaf_tasks_choose_group')}</Label>
              <Select value={validGroup?.groupId ?? ''} onValueChange={selectGroup}>
                <SelectTrigger
                  id="leaf-tasks-group"
                  aria-label={localize('com_ui_leaf_tasks_choose_group')}
                >
                  <SelectValue placeholder={localize('com_ui_leaf_tasks_choose_group')} />
                </SelectTrigger>
                <SelectContent>
                  {sortedGroups.map((group) => (
                    <SelectItem key={group.groupId} value={group.groupId}>
                      {group.name || localize('com_ui_leaf_group_id', { id: group.groupId })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {!validGroup && (
              <p className="text-text-secondary text-sm">
                {localize('com_ui_leaf_tasks_explicit_group')}
              </p>
            )}
            {validGroup && (
              <TaskIndex
                key={`${accountId}:${validGroup.groupId}`}
                accountId={accountId}
                groupId={validGroup.groupId}
                chatId={chatId}
                canReadWorkOrders={canReadWorkOrders}
              />
            )}
          </>
        )}
        {view && groupId && workOrderId !== undefined && (
          <FeatureAccess permissionType={PermissionTypes.LEAF_WORK_ORDERS} leafOnly>
            <WorkOrderReferencesPage
              key={`${accountId}:${groupId}:work-order:${workOrderId}`}
              accountId={accountId}
              groupId={groupId}
              workOrderId={parsedWorkOrderId}
              sourceTaskId={sourceTaskId}
              groups={groups}
            />
          </FeatureAccess>
        )}
        {view && groupId && workOrderId === undefined && taskId !== undefined && (
          <TaskPage
            key={`${accountId}:${groupId}:${taskId}`}
            accountId={accountId}
            groupId={groupId}
            taskId={parsedTaskId}
            chatId={chatId}
            groups={groups}
            canReadWorkOrders={canReadWorkOrders}
          />
        )}
      </div>
    </main>
  );
}
