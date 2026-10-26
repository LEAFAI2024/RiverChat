import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Input, Label, Textarea } from '@librechat/client';
import { PermissionTypes, Permissions } from 'librechat-data-provider';
import type { TodoItem } from 'librechat-data-provider';
import { useWorkspaceSettings, useWorkspaceWindows } from '~/data-provider/Workspace/hooks';
import SchedulePanel from '~/components/SidePanel/Schedules/SchedulePanel';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { useAuthContext } from '~/hooks/AuthContext';
import { formatDisplayDateTime } from '~/utils/date';
import { getResponseStatus } from '~/utils/errors';
import { useTodos } from '~/data-provider/Todos';
import useLocalize from '~/hooks/useLocalize';

function localDate(value: string): string {
  const date = new Date(value);
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export default function Todos() {
  const { user } = useAuthContext();
  return <TodoWorkspace key={user?.id ?? 'anonymous'} userId={user?.id} />;
}

function TodoWorkspace({ userId }: { userId?: string }) {
  const localize = useLocalize();
  const canCreate = useHasAccess({
    permissionType: PermissionTypes.LEAF_TODOS,
    permission: Permissions.CREATE,
  });
  const canUpdate = useHasAccess({
    permissionType: PermissionTypes.LEAF_TODOS,
    permission: Permissions.UPDATE,
  });
  const { query, create, update } = useTodos(userId);
  const [editing, setEditing] = useState<TodoItem>();
  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('');
  const [time, setTime] = useState('');
  const [wakeTarget, setWakeTarget] = useState('');
  const settings = useWorkspaceSettings();
  const windows = useWorkspaceWindows('');
  const choices = windows.data?.pages.flatMap((page) => page.items) ?? [];
  const [invalidTime, setInvalidTime] = useState(false);
  const [filter, setFilter] = useState<'active' | 'finished'>('active');
  const [view, setView] = useState<'once' | 'recurring'>('once');
  const items = query.data?.pages.flatMap((page) => page.items) ?? [];
  const busy = create.isLoading || update.isLoading;
  const revisionConflict = getResponseStatus(update.error) === 409;
  const canSave = editing ? canUpdate : canCreate;
  const open = (item?: TodoItem) => {
    if (item ? !canUpdate : !canCreate) return;
    create.reset();
    update.reset();
    setEditing(item);
    setWakeTarget('');
    setInvalidTime(false);
    setTitle(item?.title ?? '');
    setPurpose(item?.purpose ?? '');
    setTime(item?.nextWakeAt ? localDate(item.nextWakeAt) : '');
    setFormOpen(true);
  };
  const shown = items.filter((item) =>
    filter === 'finished'
      ? item.status === 'completed' || item.status === 'cancelled'
      : item.status !== 'completed' && item.status !== 'cancelled',
  );
  return (
    <main className="bg-surface-primary text-text-primary h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <OpenSidebar className="md:hidden" testId="todo-open-sidebar-button" />
          <div>
            <h1 className="text-2xl font-semibold">{localize('com_ui_todo_title')}</h1>
            <p className="text-text-secondary mt-1 text-sm">{localize('com_ui_todo_scope')}</p>
          </div>
          {view === 'once' && (
            <Button onClick={() => open()} disabled={!canCreate || busy || formOpen}>
              {localize('com_ui_todo_add')}
            </Button>
          )}
        </header>
        <nav aria-label={localize('com_ui_todo_type')} className="flex gap-2">
          <Button
            variant="outline"
            aria-pressed={view === 'once'}
            disabled={busy || formOpen}
            onClick={() => setView('once')}
          >
            {localize('com_ui_todo_once')}
          </Button>
          <Button
            variant="outline"
            aria-pressed={view === 'recurring'}
            disabled={busy || formOpen}
            onClick={() => setView('recurring')}
          >
            {localize('com_ui_todo_recurring')}
          </Button>
        </nav>
        {view === 'recurring' ? (
          <section className="space-y-4">
            <p className="text-text-secondary text-sm">{localize('com_ui_todo_recurring_scope')}</p>
            <SchedulePanel />
          </section>
        ) : (
          <>
            {formOpen && (
              <form
                className="border-border-light space-y-4 border-b pb-6"
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (!canSave || busy || (editing != null && revisionConflict)) return;
                  const fields = new FormData(event.currentTarget);
                  const selectedTime = fields.get('time');
                  const date = new Date(typeof selectedTime === 'string' ? selectedTime : '');
                  if (!Number.isFinite(date.getTime())) {
                    setInvalidTime(true);
                    return;
                  }
                  setInvalidTime(false);
                  const input = {
                    title,
                    purpose,
                    nextWakeAt: date.toISOString(),
                    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                  };
                  const destination = choices.find(
                    (window) => window.conversationId === wakeTarget,
                  );
                  if (!editing && wakeTarget && wakeTarget !== 'master' && !destination) return;
                  try {
                    if (editing)
                      await update.mutateAsync({
                        id: editing.id,
                        input: { ...input, revision: editing.revision },
                      });
                    else
                      await create.mutateAsync({
                        ...input,
                        ...(wakeTarget && {
                          wake:
                            wakeTarget === 'master'
                              ? { target: 'master' as const }
                              : {
                                  target: 'window' as const,
                                  conversationId: destination!.conversationId,
                                  descriptionRevision: destination!.descriptionRevision,
                                },
                        }),
                      });
                    setFormOpen(false);
                    setEditing(undefined);
                  } catch {
                    /* Mutation state renders the save failure below. */
                  }
                }}
              >
                <div>
                  <Label htmlFor="todo-title">{localize('com_ui_todo_name')}</Label>
                  <Input
                    id="todo-title"
                    required
                    maxLength={256}
                    value={title}
                    disabled={!canSave || busy}
                    onChange={(event) => setTitle(event.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="todo-purpose">{localize('com_ui_todo_purpose')}</Label>
                  <Textarea
                    id="todo-purpose"
                    required
                    maxLength={8000}
                    value={purpose}
                    disabled={!canSave || busy}
                    onChange={(event) => setPurpose(event.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="todo-time">{localize('com_ui_todo_time')}</Label>
                  <Input
                    id="todo-time"
                    name="time"
                    type="datetime-local"
                    required
                    value={time}
                    disabled={!canSave || busy}
                    onChange={(event) => setTime(event.target.value)}
                  />
                </div>
                {invalidTime && <p role="alert">{localize('com_ui_todo_invalid_time')}</p>}
                {!editing && settings.data?.todoWakeEnabled && (
                  <div className="space-y-2">
                    <Label htmlFor="todo-wake">{localize('com_ui_todo_wake_target')}</Label>
                    <select
                      id="todo-wake"
                      value={wakeTarget}
                      disabled={busy || !canCreate}
                      className="border-border-light bg-surface-primary w-full rounded border p-2"
                      onChange={(event) => setWakeTarget(event.target.value)}
                    >
                      <option value="">{localize('com_ui_todo_wake_none')}</option>
                      <option value="master">{localize('com_ui_workspace_master')}</option>
                      {choices
                        .filter((window) => !window.isMaster && window.agentId)
                        .map((window) => (
                          <option key={window.conversationId} value={window.conversationId}>
                            {window.title}
                          </option>
                        ))}
                    </select>
                    {windows.hasNextPage && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={windows.isFetchingNextPage}
                        onClick={() => windows.fetchNextPage()}
                      >
                        {localize('com_ui_todo_more')}
                      </Button>
                    )}
                    <p className="text-text-secondary text-sm">
                      {localize('com_ui_todo_wake_help')}
                    </p>
                  </div>
                )}
                <div className="flex gap-2">
                  <Button
                    type="submit"
                    disabled={!canSave || busy || (editing != null && revisionConflict)}
                  >
                    {localize(busy ? 'com_ui_saving' : 'com_ui_save')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      create.reset();
                      update.reset();
                      setEditing(undefined);
                      setInvalidTime(false);
                      setFormOpen(false);
                    }}
                  >
                    {localize('com_ui_cancel')}
                  </Button>
                </div>
              </form>
            )}
            {busy && <p role="status">{localize('com_ui_saving')}</p>}
            {(create.isError || update.isError) && (
              <p role="alert">
                {localize(
                  revisionConflict ? 'com_ui_todo_revision_conflict' : 'com_ui_todo_save_error',
                )}
              </p>
            )}
            <nav aria-label={localize('com_ui_todo_filter')} className="flex gap-2">
              <Button
                variant="outline"
                aria-pressed={filter === 'active'}
                onClick={() => setFilter('active')}
              >
                {localize('com_ui_todo_active')}
              </Button>
              <Button
                variant="outline"
                aria-pressed={filter === 'finished'}
                onClick={() => setFilter('finished')}
              >
                {localize('com_ui_todo_finished')}
              </Button>
            </nav>
            {query.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
            {query.isError && (
              <div role="alert">
                <p>{localize('com_ui_todo_read_error')}</p>
                <Button variant="outline" onClick={() => query.refetch()}>
                  {localize('com_ui_retry')}
                </Button>
              </div>
            )}
            {query.isSuccess && shown.length === 0 && !query.hasNextPage && (
              <p className="text-text-secondary py-8">{localize('com_ui_todo_empty')}</p>
            )}
            <ul className="divide-border-light divide-y">
              {shown.map((item) => (
                <li key={item.id} className="space-y-2 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <h2 className="font-semibold break-words">{item.title}</h2>
                      <p className="text-text-secondary text-sm break-words whitespace-pre-wrap">
                        {item.purpose}
                      </p>
                    </div>
                    <span className="text-text-secondary text-sm">
                      {localize(`com_ui_todo_status_${item.status}`)}
                    </span>
                  </div>
                  {item.nextWakeAt && (
                    <time dateTime={item.nextWakeAt} className="block text-sm">
                      {formatDisplayDateTime(new Date(item.nextWakeAt))}
                    </time>
                  )}
                  {item.wakeState && (
                    <p className="text-sm">
                      <Link
                        className="underline"
                        to={`/c/${encodeURIComponent(item.wakeState.conversationId)}`}
                      >
                        {localize('com_ui_todo_wake_open')}
                      </Link>
                      {' · '}
                      {localize(`com_ui_todo_wake_${item.wakeState.phase}`)}
                      {item.wakeState.failureCode && (
                        <span role="alert"> · {item.wakeState.failureCode}</span>
                      )}
                    </p>
                  )}
                  {item.wakeFailureCode && (
                    <p role="alert" className="text-sm">
                      {item.wakeFailureCode}
                    </p>
                  )}
                  {item.work?.taskId && (
                    <Link
                      className="underline"
                      to={`/tasks/${encodeURIComponent(item.work.groupId)}/${encodeURIComponent(item.work.taskId)}`}
                    >
                      {localize('com_ui_todo_open_task')}
                    </Link>
                  )}
                  {item.work?.workOrderId && (
                    <Link
                      className="underline"
                      to={`/work-orders/${encodeURIComponent(item.work.groupId)}/${encodeURIComponent(item.work.workOrderId)}`}
                    >
                      {localize('com_ui_todo_open_work_order')}
                    </Link>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      disabled={!canUpdate || busy || formOpen || item.status === 'running'}
                      onClick={() => open(item)}
                    >
                      {localize('com_ui_edit')}
                    </Button>
                    {item.status !== 'completed' && item.status !== 'cancelled' && (
                      <>
                        <Button
                          variant="outline"
                          disabled={!canUpdate || busy || formOpen || item.status === 'running'}
                          onClick={() =>
                            canUpdate &&
                            update.mutate({
                              id: item.id,
                              input: { revision: item.revision, status: 'completed' },
                            })
                          }
                        >
                          {localize('com_ui_todo_complete')}
                        </Button>
                        <Button
                          variant="ghost"
                          disabled={!canUpdate || busy || formOpen || item.status === 'running'}
                          onClick={() =>
                            canUpdate &&
                            update.mutate({
                              id: item.id,
                              input: { revision: item.revision, status: 'cancelled' },
                            })
                          }
                        >
                          {localize('com_ui_cancel')}
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {query.hasNextPage && (
              <Button
                variant="outline"
                disabled={query.isFetchingNextPage}
                onClick={() => query.fetchNextPage()}
              >
                {localize('com_ui_todo_more')}
              </Button>
            )}
          </>
        )}
      </div>
    </main>
  );
}
