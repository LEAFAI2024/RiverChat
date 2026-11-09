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
import type { LeafGroup, LeafWorkPage, LeafTaskEditorValue } from 'librechat-data-provider';
import {
  useLeafLifecycle,
  useLeafConversationRoom,
  useLeafRelatedWork,
  useLeafTaskConversations,
  useLeafWorkRelation,
  useLeafWorkAttempts,
} from '~/data-provider/Leaf';
import { useLeafSystemWorkTask, useLeafSystemWorkTasks } from '~/data-provider/Leaf/system';
import { useFeatureAccess } from '~/components/Leaf/FeatureAccess';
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
  const [assignment, setAssignment] = useState<'mine' | 'all'>('mine');
  const [offset, setOffset] = useState(0);
  const result = useLeafSystemWorkTasks(accountId, groupId, query, offset, status, assignment);
  const attempts = useLeafWorkAttempts(accountId, groupId);
  const tasks = result.isError ? undefined : result.data?.tasks;
  const unfilteredEmptyLabel =
    result.data?.sourceCompleteness === 'complete'
      ? localize('com_ui_leaf_group_work_empty')
      : localize('com_ui_leaf_group_work_empty_unverified');
  const page = result.isError ? undefined : result.data?.page;
  const open = (task: LeafTaskEditorValue, details = false) => {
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
        className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5"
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
        <div className="space-y-1">
          <Label htmlFor="leaf-task-assignment">{localize('com_ui_work_assignment')}</Label>
          <Select
            value={assignment}
            onValueChange={(value: 'mine' | 'all') => {
              setAssignment(value);
              setOffset(0);
            }}
          >
            <SelectTrigger
              id="leaf-task-assignment"
              aria-label={localize('com_ui_work_assignment')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="mine">{localize('com_ui_work_assigned_to_me')}</SelectItem>
              <SelectItem value="all">{localize('com_ui_work_all_assignments')}</SelectItem>
            </SelectContent>
          </Select>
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
      {result.data?.sourceCompleteness === 'not_established' && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_leaf_group_work_coverage_unverified')}
        </p>
      )}
      {result.data?.sourceCompleteness === 'complete' && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_leaf_group_work_coverage_complete')}
        </p>
      )}
      {result.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
      {result.isError && (
        <ReadFailure
          message={localize('com_ui_leaf_work_error')}
          pending={result.isFetching}
          retry={() => void result.refetch()}
        />
      )}
      {assignment === 'mine' && tasks !== undefined && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_leaf_tasks_assignment_unverified')}
        </p>
      )}
      {tasks?.length === 0 && (
        <p role="status">
          {assignment === 'mine' || query || status || offset > 0
            ? localize('com_ui_leaf_group_work_empty_filtered')
            : unfilteredEmptyLabel}
        </p>
      )}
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
                    invalidReferences: {
                      subtaskId: number;
                      workOrderId: number;
                    }[];
                  }>(
                    (result, subtask) => {
                      const workOrderId = subtask.work_order_id ?? null;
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
                    <TableRow key={`${task.group_id}:${task.task_id}`}>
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
                      </TableCell>
                      <TableCell size="compact" className="align-top whitespace-nowrap">
                        {task.status ??
                          (typeof task.task_payload.status === 'string'
                            ? task.task_payload.status
                            : '')}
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
                                    aria-label={localize('com_ui_leaf_work_order_detail_link', {
                                      id: String(workOrderId),
                                    })}
                                    to={`/work-orders/${encodeURIComponent(groupId)}/${workOrderId}?task=${task.task_id}`}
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
            <p id="leaf-task-index-scope">{localize('com_ui_leaf_group_tasks_index_scope')}</p>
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
                      {localize('com_ui_leaf_work_task_id', {
                        id: String(attempt.task_id),
                      })}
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
  task: LeafTaskEditorValue;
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
  const result = useLeafSystemWorkTask(
    accountId,
    exactIdValid ? group?.groupId : undefined,
    taskId,
  );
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

export default function TasksWorkspace() {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const canReadWorkOrders = useFeatureAccess(PermissionTypes.LEAF_WORK_ORDERS, true);
  const { groupId, taskId } = useParams();
  const [params] = useSearchParams();
  if (user?.provider !== 'leaf') return <Navigate to="/c/new" replace />;
  return (
    <AccountTasksWorkspace
      key={user.id}
      accountId={user.id}
      groupId={groupId}
      taskId={taskId}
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
  chatId,
  title,
  canReadWorkOrders,
}: {
  accountId: string;
  groupId?: string;
  taskId?: string;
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
        {view && groupId && taskId !== undefined && (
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
