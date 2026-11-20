import { useId, useMemo, useState } from 'react';
import { atom, useAtom } from 'jotai';
import * as Ariakit from '@ariakit/react';
import { ChevronDown, Plus } from 'lucide-react';
import { Alert, Button, DropdownPopup, Input, Label } from '@librechat/client';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { dataService, PermissionTypes, Permissions, QueryKeys } from 'librechat-data-provider';
import type { CalendarEventRecord, CalendarInput } from 'librechat-data-provider';
import type { MenuItemProps } from '@librechat/client';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import { useAuthContext, useLocalize } from '~/hooks';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { getResponseStatus } from '~/utils/errors';
import CalendarView from './View';

type View = 'day' | 'week' | 'month';
type State = {
  date: Date;
  view: View;
  editing?: CalendarEventRecord;
  open: boolean;
  invalid?: boolean;
  deletingId?: string;
  requestId?: string;
  conflict?: boolean;
  pending?: CalendarInput;
  createConflict?: boolean;
};

function localDateTime(value: string): string {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export default function CalendarWorkspace() {
  const { user } = useAuthContext();
  return <PersonalCalendar key={user?.id ?? 'anonymous'} userId={user?.id} />;
}

function PersonalCalendar({ userId }: { userId?: string }) {
  const localize = useLocalize();
  const pendingKey = `leaf-calendar-pending:${userId ?? 'anonymous'}`;
  const stateAtom = useMemo(
    () => atom<State>({ date: new Date(), view: 'month', open: false }),
    [],
  );
  const [state, setState] = useAtom(stateAtom);
  const mobileMenuId = useId();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const client = useQueryClient();
  const canCreate = useHasAccess({
    permissionType: PermissionTypes.LEAF_CALENDAR,
    permission: Permissions.CREATE,
  });
  const canUpdate = useHasAccess({
    permissionType: PermissionTypes.LEAF_CALENDAR,
    permission: Permissions.UPDATE,
  });
  const canDelete = useHasAccess({
    permissionType: PermissionTypes.LEAF_CALENDAR,
    permission: Permissions.DELETE,
  });
  const from = new Date(state.date.getFullYear(), state.date.getMonth(), -7).toISOString();
  const to = new Date(state.date.getFullYear(), state.date.getMonth() + 1, 9).toISOString();
  const query = useInfiniteQuery(
    [QueryKeys.calendar, userId, from, to],
    ({ pageParam }: { pageParam?: { start: string; id: string } }) =>
      dataService.getCalendarEvents(from, to, pageParam),
    { enabled: !!userId, retry: false, cacheTime: 0, getNextPageParam: (page) => page.nextCursor },
  );
  const save = useMutation(
    (input: CalendarInput) =>
      state.editing
        ? dataService.updateCalendarEvent(state.editing.id, state.editing.revision, input)
        : dataService.createCalendarEvent(input, state.requestId ?? ''),
    {
      onSuccess: async () => {
        if (!state.editing) sessionStorage.removeItem(pendingKey);
        await client.invalidateQueries([QueryKeys.calendar, userId]);
        setState((value) => ({
          ...value,
          open: false,
          editing: undefined,
          deletingId: undefined,
          pending: undefined,
        }));
      },
      onError: async (error) => {
        if (getResponseStatus(error) !== 409) return;
        await client.invalidateQueries([QueryKeys.calendar, userId]);
        setState((value) =>
          value.editing
            ? { ...value, open: false, editing: undefined, conflict: true }
            : { ...value, createConflict: true },
        );
      },
    },
  );
  const remove = useMutation(
    (event: CalendarEventRecord) => dataService.removeCalendarEvent(event.id, event.revision),
    {
      onSuccess: async () => {
        await client.invalidateQueries([QueryKeys.calendar, userId]);
        setState((value) => ({ ...value, open: false, editing: undefined, deletingId: undefined }));
      },
      onError: async (error) => {
        if (getResponseStatus(error) !== 409) return;
        await client.invalidateQueries([QueryKeys.calendar, userId]);
        setState((value) => ({ ...value, deletingId: undefined, conflict: true }));
      },
    },
  );
  const moveEvent = useMutation(
    ({ event, input }: { event: CalendarEventRecord; input: CalendarInput }) =>
      dataService.updateCalendarEvent(event.id, event.revision, input),
    {
      onSuccess: async () => {
        await client.invalidateQueries([QueryKeys.calendar, userId]);
      },
      onError: async (error) => {
        await client.invalidateQueries([QueryKeys.calendar, userId]);
        if (getResponseStatus(error) === 409) {
          setState((value) => ({ ...value, conflict: true }));
        }
      },
    },
  );
  const busy = save.isLoading || remove.isLoading || moveEvent.isLoading;
  const initialEvent = state.editing ?? state.pending;
  const viewLabels = {
    day: 'com_ui_calendar_day',
    week: 'com_ui_calendar_week',
    month: 'com_ui_calendar_month',
  } as const;
  const openCreateForm = () => {
    save.reset();
    let pending: { requestId: string; input: CalendarInput } | undefined;
    try {
      const stored = sessionStorage.getItem(pendingKey);
      if (stored) pending = JSON.parse(stored);
    } catch {
      sessionStorage.removeItem(pendingKey);
    }
    setState((value) => ({
      ...value,
      open: true,
      editing: undefined,
      invalid: false,
      requestId: pending?.requestId ?? crypto.randomUUID(),
      pending: pending?.input,
      conflict: false,
      createConflict: false,
    }));
  };
  const move = (direction: number) =>
    setState((value) => {
      const date = new Date(value.date);
      if (value.view === 'month') {
        date.setDate(1);
        date.setMonth(date.getMonth() + direction);
      } else date.setDate(date.getDate() + direction * (value.view === 'week' ? 7 : 1));
      return { ...value, date };
    });
  const mobilePeriodLabel = new Intl.DateTimeFormat(undefined, {
    month: 'short',
    year: 'numeric',
  }).format(state.date);
  const mobileControlItems: MenuItemProps[] = [
    {
      id: 'previous',
      label: localize('com_ui_calendar_previous'),
      onClick: () => move(-1),
    },
    {
      id: 'today',
      label: localize('com_ui_calendar_today'),
      onClick: () => setState((value) => ({ ...value, date: new Date() })),
    },
    {
      id: 'next',
      label: localize('com_ui_calendar_next'),
      onClick: () => move(1),
    },
    { separate: true },
    ...(['day', 'week', 'month'] as const).map((view) => ({
      id: `view-${view}`,
      label: localize(viewLabels[view]),
      ariaRole: 'menuitemradio' as const,
      ariaChecked: state.view === view,
      onClick: () => setState((value) => ({ ...value, view })),
    })),
  ];
  const byId = new Map<string, CalendarEventRecord>();
  for (const page of query.data?.pages ?? []) {
    for (const event of page.events) {
      const previous = byId.get(event.id);
      if (!previous || event.revision > previous.revision) byId.set(event.id, event);
    }
  }
  const records = Array.from(byId.values());
  const events = records.map((event) => ({
    id: event.id,
    text: event.title,
    start: new Date(event.start),
    end: new Date(event.end),
    allDay: event.allDay,
  }));

  return (
    <main className="bg-surface-primary text-text-primary flex h-full min-h-0 flex-col overflow-y-auto p-3 sm:p-4">
      <header className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <OpenSidebar className="md:hidden" testId="calendar-open-sidebar-button" />
          <h1 className="text-lg font-semibold">{localize('com_ui_calendar_title')}</h1>
          <span className="sr-only">{localize('com_ui_calendar_personal_scope')}</span>
        </div>
        <nav
          aria-label={localize('com_ui_calendar_navigation')}
          className="hidden flex-wrap items-center gap-1 md:flex"
        >
          <Button size="sm" variant="outline" onClick={() => move(-1)}>
            {localize('com_ui_calendar_previous')}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setState((value) => ({ ...value, date: new Date() }))}
          >
            {localize('com_ui_calendar_today')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => move(1)}>
            {localize('com_ui_calendar_next')}
          </Button>
          <span className="px-2 font-medium">
            {new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }).format(state.date)}
          </span>
          {(['day', 'week', 'month'] as const).map((view) => (
            <Button
              key={view}
              size="sm"
              variant="outline"
              aria-pressed={state.view === view}
              onClick={() => setState((value) => ({ ...value, view }))}
            >
              {localize(viewLabels[view])}
            </Button>
          ))}
        </nav>
        {canCreate && (
          <Button
            className="hidden md:inline-flex"
            size="sm"
            disabled={busy}
            onClick={openCreateForm}
          >
            {localize('com_ui_calendar_add')}
          </Button>
        )}
        <nav
          aria-label={localize('com_ui_calendar_navigation')}
          className="ml-auto min-w-0 md:hidden"
        >
          <DropdownPopup
            portal
            menuId={mobileMenuId}
            focusLoop
            unmountOnHide
            isOpen={isMobileMenuOpen}
            setIsOpen={setIsMobileMenuOpen}
            items={mobileControlItems}
            trigger={
              <Ariakit.MenuButton
                data-testid="calendar-mobile-controls"
                aria-label={`${mobilePeriodLabel}, ${localize(viewLabels[state.view])}, ${localize('com_ui_calendar_navigation')}`}
                render={
                  <Button
                    variant="outline"
                    className="max-w-full"
                    aria-expanded={isMobileMenuOpen}
                  />
                }
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate">{mobilePeriodLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span>{localize(viewLabels[state.view])}</span>
                  <ChevronDown className="icon-sm shrink-0" aria-hidden="true" />
                </span>
              </Ariakit.MenuButton>
            }
          />
        </nav>
      </header>
      {query.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
      {query.isError && (
        <Alert variant="error">
          {localize('com_ui_calendar_load_failed')}{' '}
          <Button variant="outline" onClick={() => void query.refetch()}>
            {localize('com_ui_retry')}
          </Button>
        </Alert>
      )}
      {state.conflict && <Alert variant="warning">{localize('com_ui_calendar_conflict')}</Alert>}
      {moveEvent.isError && (
        <Alert variant="error">{localize('com_ui_calendar_save_failed')}</Alert>
      )}
      <div className="flex min-h-0 flex-1 flex-col gap-4 lg:flex-row">
        <div className="min-h-[20rem] min-w-0 flex-1">
          {query.isSuccess && (
            <CalendarView
              events={events}
              date={state.date}
              view={state.view}
              onDateChange={(date) => setState((value) => ({ ...value, date }))}
              readOnly={!canUpdate || busy}
              onMoveEvent={(id, change) => {
                const event = records.find((record) => record.id === String(id));
                if (!event || !canUpdate || busy) return;
                const start = change.start ?? new Date(event.start);
                const end = change.end ?? new Date(event.end);
                if (
                  !(start instanceof Date) ||
                  !(end instanceof Date) ||
                  !Number.isFinite(start.getTime()) ||
                  !Number.isFinite(end.getTime()) ||
                  start >= end
                )
                  return;
                moveEvent.reset();
                moveEvent.mutate({
                  event,
                  input: {
                    title: event.title,
                    start: start.toISOString(),
                    end: end.toISOString(),
                    timezone: event.timezone,
                    allDay: change.allDay ?? event.allDay,
                  },
                });
              }}
              onSelectEvent={(id) => {
                const event = records.find((record) => record.id === String(id));
                if (!event || !canUpdate || event.allDay || busy) return;
                save.reset();
                setState((value) => ({ ...value, open: true, editing: event, invalid: false }));
              }}
            />
          )}
        </div>
        <aside
          className="min-h-0 overflow-y-auto lg:w-80 lg:shrink-0"
          aria-label={localize('com_ui_calendar_events')}
        >
          {query.hasNextPage && (
            <Button
              variant="outline"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              {localize('com_ui_calendar_more')}
            </Button>
          )}
          {query.isSuccess && events.length === 0 && (
            <p className="text-text-secondary mt-3">{localize('com_ui_calendar_empty')}</p>
          )}
          {!state.open && query.isSuccess && (canUpdate || canDelete) && records.length > 0 && (
            <section className="space-y-2">
              <h2 className="font-semibold">{localize('com_ui_calendar_events')}</h2>
              {records.map((event) => (
                <div
                  key={event.id}
                  className="border-border-light flex flex-wrap items-center justify-between gap-2 border-b py-2"
                >
                  <span>
                    {event.title} ·{' '}
                    {new Intl.DateTimeFormat(undefined, {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }).format(new Date(event.start))}
                  </span>
                  <div className="flex gap-2">
                    {canUpdate && !event.allDay && (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          save.reset();
                          setState((value) => ({
                            ...value,
                            open: true,
                            editing: event,
                            invalid: false,
                          }));
                        }}
                      >
                        {localize('com_ui_calendar_edit')}
                      </Button>
                    )}
                    {canDelete && state.deletingId !== event.id && (
                      <Button
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          remove.reset();
                          setState((value) => ({ ...value, deletingId: event.id }));
                        }}
                      >
                        {localize('com_ui_calendar_delete')}
                      </Button>
                    )}
                    {canDelete && state.deletingId === event.id && (
                      <>
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => remove.mutate(event)}
                        >
                          {localize('com_ui_calendar_confirm_delete')}
                        </Button>
                        <Button
                          variant="outline"
                          disabled={busy}
                          onClick={() => setState((value) => ({ ...value, deletingId: undefined }))}
                        >
                          {localize('com_ui_calendar_cancel')}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </section>
          )}
          {state.open && (
            <form
              key={state.editing?.id ?? state.requestId ?? 'new'}
              className="border-border-light mt-4 space-y-3 rounded-lg border p-4"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                const title = String(form.get('title') ?? '').trim();
                const startText = String(form.get('start') ?? '');
                const endText = String(form.get('end') ?? '');
                const sameStart = state.editing && startText === localDateTime(state.editing.start);
                const sameEnd = state.editing && endText === localDateTime(state.editing.end);
                const start = new Date(sameStart ? state.editing!.start : startText);
                const end = new Date(sameEnd ? state.editing!.end : endText);
                if (
                  !title ||
                  !Number.isFinite(start.getTime()) ||
                  !Number.isFinite(end.getTime()) ||
                  start >= end
                ) {
                  setState((value) => ({ ...value, invalid: true }));
                  return;
                }
                setState((value) => ({ ...value, invalid: false }));
                const input = {
                  title,
                  start: sameStart ? state.editing!.start : start.toISOString(),
                  end: sameEnd ? state.editing!.end : end.toISOString(),
                  timezone:
                    sameStart && sameEnd
                      ? state.editing!.timezone
                      : Intl.DateTimeFormat().resolvedOptions().timeZone,
                  allDay: state.editing?.allDay ?? false,
                };
                if (!state.editing && !sessionStorage.getItem(pendingKey)) {
                  sessionStorage.setItem(
                    pendingKey,
                    JSON.stringify({ requestId: state.requestId, input }),
                  );
                  setState((value) => ({ ...value, pending: input }));
                }
                save.mutate(input);
              }}
            >
              <h2 className="font-semibold">
                {localize(state.editing ? 'com_ui_calendar_edit' : 'com_ui_calendar_add')}
              </h2>
              <Label htmlFor="calendar-title">{localize('com_ui_calendar_event_title')}</Label>
              <Input
                id="calendar-title"
                name="title"
                required
                maxLength={256}
                defaultValue={state.editing?.title ?? state.pending?.title ?? ''}
              />
              <Label htmlFor="calendar-start">{localize('com_ui_calendar_start')}</Label>
              <Input
                id="calendar-start"
                name="start"
                type="datetime-local"
                required
                defaultValue={initialEvent ? localDateTime(initialEvent.start) : ''}
              />
              <Label htmlFor="calendar-end">{localize('com_ui_calendar_end')}</Label>
              <Input
                id="calendar-end"
                name="end"
                type="datetime-local"
                required
                defaultValue={initialEvent ? localDateTime(initialEvent.end) : ''}
              />
              {state.invalid && (
                <Alert variant="error">{localize('com_ui_calendar_invalid')}</Alert>
              )}
              {state.createConflict && (
                <Alert variant="warning">{localize('com_ui_calendar_create_conflict')}</Alert>
              )}
              {!state.editing && state.pending && save.isError && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    sessionStorage.removeItem(pendingKey);
                    save.reset();
                    setState((value) => ({
                      ...value,
                      pending: undefined,
                      requestId: crypto.randomUUID(),
                      createConflict: false,
                    }));
                  }}
                >
                  {localize('com_ui_calendar_start_different')}
                </Button>
              )}
              {(save.isError || remove.isError) && (
                <Alert variant="error">{localize('com_ui_calendar_save_failed')}</Alert>
              )}
              <div className="flex gap-2">
                <Button type="submit" disabled={busy}>
                  {localize('com_ui_calendar_save')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    setState((value) => ({ ...value, open: false, editing: undefined }))
                  }
                >
                  {localize('com_ui_calendar_cancel')}
                </Button>
              </div>
            </form>
          )}
          {remove.isError && !state.open && (
            <Alert variant="error">{localize('com_ui_calendar_save_failed')}</Alert>
          )}
        </aside>
      </div>
      {canCreate && !state.open && (
        <Button
          data-testid="calendar-mobile-add-event"
          variant="default"
          size="icon"
          aria-label={localize('com_ui_calendar_add')}
          title={localize('com_ui_calendar_add')}
          disabled={busy}
          onClick={openCreateForm}
          className="fixed right-4 bottom-[calc(env(safe-area-inset-bottom)+1rem)] z-30 size-14 md:hidden"
        >
          <Plus className="icon-md" aria-hidden="true" />
        </Button>
      )}
    </main>
  );
}
