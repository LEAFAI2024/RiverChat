import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Archive, ArchiveRestore, Pencil, Trash2 } from 'lucide-react';
import {
  notebookDailyInputSchema,
  notebookDailyProvenanceSchema,
  notebookCategoryPathSchema,
  PermissionTypes,
  Permissions,
} from 'librechat-data-provider';
import {
  Button,
  Input,
  Label,
  Textarea,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  AlertDialog,
  AlertDialogContent,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
} from '@librechat/client';
import type { NotebookItem } from 'librechat-data-provider';
import OpenSidebar from '~/components/Chat/Menus/OpenSidebar';
import { useNotebook } from '~/data-provider/Notebook';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import NotebookCategories from './NotebookCategories';
import { useAuthContext } from '~/hooks/AuthContext';
import { formatDisplayDateTime } from '~/utils/date';
import useLocalize from '~/hooks/useLocalize';
import ActionLog from './ActionLog';

function conversationPath(item: NotebookItem): string | undefined {
  if (item.source.kind !== 'chat') return;
  const match = /^conversation:(\S+)$/.exec(item.source.reference);
  if (match) return `/c/${encodeURIComponent(match[1])}`;
}

function DailyCoverage({ item }: { item: NotebookItem }) {
  const localize = useLocalize();
  let source: unknown;
  try {
    source = JSON.parse(item.source.reference);
  } catch {
    source = null;
  }
  const provenance = notebookDailyProvenanceSchema.safeParse(source);
  if (!provenance.success) {
    return <p role="alert">{localize('com_ui_notebook_daily_source_unavailable')}</p>;
  }
  let notes = 0;
  let messages = 0;
  for (const entry of provenance.data.sources) {
    if (entry.kind === 'note') notes += 1;
    else messages += 1;
  }
  return (
    <div className="space-y-2">
      <dl className="text-text-secondary flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <div>
          <dt>{localize('com_ui_notebook_daily_captured_at')}</dt>
          <dd>
            <time dateTime={provenance.data.capturedAt}>
              {formatDisplayDateTime(new Date(provenance.data.capturedAt))}
            </time>
          </dd>
        </div>
        <div>
          <dt>{localize('com_ui_notebook_daily_notes_count')}</dt>
          <dd>{notes}</dd>
        </div>
        <div>
          <dt>{localize('com_ui_notebook_daily_messages_count')}</dt>
          <dd>{messages}</dd>
        </div>
      </dl>
      <p className="text-text-secondary text-sm">
        {localize('com_ui_notebook_daily_coverage_limit')}
      </p>
    </div>
  );
}

function browserSnapshotContext() {
  try {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!timezone) return;
    const parts = new Intl.DateTimeFormat('en', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((value) => value.type === type)?.value;
    const result = notebookDailyInputSchema.safeParse({
      day: `${part('year')}-${part('month')}-${part('day')}`,
      timezone,
    });
    if (result.success) return result.data;
  } catch {
    return;
  }
}

function DailySnapshot({
  userId,
  daily,
}: {
  userId: string | undefined;
  daily: ReturnType<typeof useNotebook>['daily'];
}) {
  const localize = useLocalize();
  const [context] = useState(browserSnapshotContext);
  const canCreate = useHasAccess({
    permissionType: PermissionTypes.LEAF_NOTEBOOK,
    permission: Permissions.CREATE,
  });
  const [day, setDay] = useState(context?.day ?? '');
  const [invalid, setInvalid] = useState(false);
  const submitting = useRef(false);
  const result = daily.data;
  const recorded = result && (result.status === 'empty' ? result : result.provenance);
  return (
    <form
      className="border-border-light space-y-3 border-b pb-4"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!canCreate || !userId || !context || daily.isLoading || submitting.current) return;
        const input = notebookDailyInputSchema.safeParse({ day, timezone: context.timezone });
        if (!input.success) {
          setInvalid(true);
          return;
        }
        setInvalid(false);
        submitting.current = true;
        try {
          await daily.mutateAsync(input.data);
        } catch {
          /* The mutation's explicit error state is rendered below. */
        } finally {
          submitting.current = false;
        }
      }}
    >
      {!context && <p role="alert">{localize('com_ui_notebook_daily_context_error')}</p>}
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor="notebook-daily-day">{localize('com_ui_notebook_daily_day')}</Label>
          <Input
            id="notebook-daily-day"
            type="date"
            value={day}
            max={context?.day}
            disabled={!canCreate || !context || daily.isLoading}
            required
            onChange={(event) => {
              setDay(event.target.value);
              setInvalid(false);
              daily.reset();
            }}
          />
        </div>
        {context && (
          <p className="text-text-secondary text-sm">
            {localize('com_ui_notebook_daily_timezone', { timezone: context.timezone })}
          </p>
        )}
        <Button type="submit" disabled={!canCreate || !userId || !context || daily.isLoading}>
          {localize('com_ui_notebook_daily_save')}
        </Button>
      </div>
      {invalid && <p role="alert">{localize('com_ui_notebook_daily_invalid')}</p>}
      {daily.isLoading && <p role="status">{localize('com_ui_notebook_daily_pending')}</p>}
      {daily.isError && <p role="alert">{localize('com_ui_notebook_daily_error')}</p>}
      {result && recorded && (
        <div role="status" className="text-text-secondary space-y-1 text-sm">
          <p>
            {localize(`com_ui_notebook_daily_${result.status}`, {
              day: recorded.day,
              timezone: recorded.timezone,
            })}
          </p>
          <time dateTime={recorded.capturedAt}>
            {formatDisplayDateTime(new Date(recorded.capturedAt))}
          </time>
          {result.status !== 'empty' && result.item.archived && (
            <p>{localize('com_ui_notebook_archived')}</p>
          )}
        </div>
      )}
    </form>
  );
}

export default function Notebook() {
  const { user } = useAuthContext();
  const userId = user?.id;
  return <NotebookForUser key={userId ?? 'anonymous'} userId={userId} />;
}

function NotebookForUser({ userId }: { userId: string | undefined }) {
  const localize = useLocalize();
  const canCreate = useHasAccess({
    permissionType: PermissionTypes.LEAF_NOTEBOOK,
    permission: Permissions.CREATE,
  });
  const canUpdate = useHasAccess({
    permissionType: PermissionTypes.LEAF_NOTEBOOK,
    permission: Permissions.UPDATE,
  });
  const canDelete = useHasAccess({
    permissionType: PermissionTypes.LEAF_NOTEBOOK,
    permission: Permissions.DELETE,
  });
  const [searchParams] = useSearchParams();
  const requestedNote = searchParams.get('note');
  const requestedEntryRef = useRef<HTMLLIElement>(null);
  const [kind, setKind] = useState<NotebookItem['kind']>('note');
  const [actionLogOpen, setActionLogOpen] = useState(false);
  useEffect(() => {
    if (!requestedNote) return;
    setActionLogOpen(false);
    setKind('note');
  }, [requestedNote]);

  const [search, setSearch] = useState('');
  const [state, setState] = useState<'active' | 'archived'>('active');
  const [categoryPath, setCategoryPath] = useState<string[]>();
  const { query, create, update, remove, daily, categories } = useNotebook(userId, kind, search, {
    state,
    ...(kind === 'note' && categoryPath !== undefined ? { categoryPath } : {}),
  });
  const [editing, setEditing] = useState<NotebookItem>();
  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState('');
  const [expanded, setExpanded] = useState<string>();
  const [deleting, setDeleting] = useState<NotebookItem>();
  const [deleteError, setDeleteError] = useState(false);
  const [categoryInvalid, setCategoryInvalid] = useState(false);
  const [writeError, setWriteError] = useState(false);
  const [archiveError, setArchiveError] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const submitting = useRef(false);
  const busy = create.isLoading || update.isLoading || remove.isLoading;
  const canSave = editing ? canUpdate : canCreate;
  const open = (item?: NotebookItem) => {
    if (item ? !canUpdate : !canCreate) return;
    setEditing(item);
    setTitle(item ? item.title : '');
    setContent(item ? item.content : '');
    setCategory((item?.categoryPath ?? categoryPath ?? []).join(' / '));
    setCategoryInvalid(false);
    setInvalid(false);
    setWriteError(false);
    setFormOpen(true);
  };
  const verifyingDaily = kind === 'daily_log' && query.isFetching && !query.isFetchingNextPage;
  const entries =
    query.isSuccess && !verifyingDaily
      ? query.data?.pages.flatMap((page) => page.items)
      : undefined;
  const requestedNoteLocated = entries?.some((item) => item.id === requestedNote) === true;
  useEffect(() => {
    if (!requestedNoteLocated) return;
    setExpanded(requestedNote ?? undefined);
    requestedEntryRef.current?.scrollIntoView({ block: 'nearest' });
    requestedEntryRef.current?.focus({ preventScroll: true });
  }, [requestedNote, requestedNoteLocated]);
  return (
    <main className="bg-surface-primary text-text-primary h-full overflow-y-auto p-4 sm:p-6">
      <div className="mx-auto max-w-6xl space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <OpenSidebar className="md:hidden" testId="notebook-open-sidebar-button" />
          <h1 className="flex-1 text-2xl font-semibold">{localize('com_ui_notebook_title')}</h1>
          {kind === 'note' && !actionLogOpen && (
            <Button disabled={!canCreate || busy || formOpen || !userId} onClick={() => open()}>
              {localize('com_ui_notebook_add')}
            </Button>
          )}
        </header>
        <Tabs
          value={actionLogOpen ? 'action_log' : kind}
          onValueChange={(value) => {
            if (value === 'action_log') {
              setActionLogOpen(true);
              return;
            }
            if (value !== 'note' && value !== 'daily_log') return;
            setActionLogOpen(false);
            setKind(value);
            setArchiveError(false);
          }}
        >
          <TabsList aria-label={localize('com_ui_notebook_tabs')}>
            <TabsTrigger value="note" disabled={formOpen || busy}>
              {localize('com_ui_notebook_notes')}
            </TabsTrigger>
            <TabsTrigger value="daily_log" disabled={formOpen || busy}>
              {localize('com_ui_notebook_daily')}
            </TabsTrigger>
            <TabsTrigger value="action_log" disabled={formOpen || busy}>
              {localize('com_ui_action_log_title')}
            </TabsTrigger>
          </TabsList>
          {!actionLogOpen && (
            <div className="my-4 flex flex-wrap items-end gap-3">
              <div className="min-w-0 flex-1">
                <Label htmlFor="notebook-search">{localize('com_ui_notebook_search')}</Label>
                <Input
                  id="notebook-search"
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
              <div
                className="flex gap-1"
                role="group"
                aria-label={localize('com_ui_notebook_state')}
              >
                {(['active', 'archived'] as const).map((value) => (
                  <Button
                    key={value}
                    variant={state === value ? 'secondary' : 'ghost'}
                    aria-pressed={state === value}
                    disabled={busy || formOpen}
                    onClick={() => {
                      setState(value);
                      setArchiveError(false);
                      setExpanded(undefined);
                    }}
                  >
                    {localize(`com_ui_notebook_${value}`)}
                  </Button>
                ))}
              </div>
            </div>
          )}
          <TabsContent value="action_log">
            {actionLogOpen && <ActionLog key={userId} userId={userId} />}
          </TabsContent>
          <TabsContent value={kind}>
            <div
              className={`-m-6 ${kind === 'note' ? 'grid gap-4 md:grid-cols-[15rem_minmax(0,1fr)]' : ''}`}
            >
              {kind === 'note' && (
                <aside className="md:border-border-light min-w-0 md:border-r md:pr-4">
                  <details open>
                    <summary className="mb-2 cursor-pointer font-medium">
                      {localize('com_ui_notebook_categories')}
                    </summary>
                    {categories.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
                    {categories.isError && (
                      <div role="alert">
                        <p>{localize('com_ui_notebook_categories_error')}</p>
                        <Button variant="ghost" onClick={() => categories.refetch()}>
                          {localize('com_ui_retry')}
                        </Button>
                      </div>
                    )}
                    <NotebookCategories
                      paths={categories.data?.paths ?? []}
                      selected={categoryPath}
                      disabled={busy || formOpen}
                      onSelect={(path) => {
                        setCategoryPath(path);
                        setExpanded(undefined);
                      }}
                    />
                  </details>
                </aside>
              )}
              <section
                className="min-w-0 space-y-4"
                aria-label={localize('com_ui_notebook_entries')}
              >
                {kind === 'note' && categoryPath !== undefined && (
                  <h2 className="text-sm font-medium break-words">
                    {categoryPath.length
                      ? categoryPath.join(' / ')
                      : localize('com_ui_notebook_unfiled')}
                  </h2>
                )}
                {kind === 'daily_log' && (
                  <>
                    <p className="text-text-secondary text-sm">
                      {localize('com_ui_notebook_daily_scope')}
                    </p>
                    <DailySnapshot key={userId} userId={userId} daily={daily} />
                  </>
                )}
                {kind === 'note' && formOpen && (
                  <form
                    className="border-border-light space-y-4 border-b pb-6"
                    onSubmit={async (event) => {
                      event.preventDefault();
                      if (!canSave || busy || submitting.current) return;
                      if (!title.trim() || !content.trim()) {
                        setInvalid(true);
                        return;
                      }
                      setInvalid(false);
                      setWriteError(false);
                      const parsedPath = notebookCategoryPathSchema.safeParse(
                        category.trim() ? category.split('/').map((segment) => segment.trim()) : [],
                      );
                      setCategoryInvalid(!parsedPath.success);
                      if (!parsedPath.success) return;
                      const oldPath = editing?.categoryPath ?? [];
                      const pathChanged =
                        JSON.stringify(oldPath) !== JSON.stringify(parsedPath.data);
                      const categoryInput =
                        parsedPath.data.length || pathChanged
                          ? { categoryPath: parsedPath.data }
                          : {};
                      submitting.current = true;
                      try {
                        if (editing) {
                          await update.mutateAsync({
                            id: editing.id,
                            input: { revision: editing.revision, title, content, ...categoryInput },
                          });
                        } else {
                          await create.mutateAsync({ title, content, ...categoryInput });
                        }
                        setFormOpen(false);
                        setEditing(undefined);
                      } catch {
                        setWriteError(true);
                      } finally {
                        submitting.current = false;
                      }
                    }}
                  >
                    <div>
                      <Label htmlFor="notebook-title">{localize('com_ui_notebook_name')}</Label>
                      <Input
                        id="notebook-title"
                        required
                        value={title}
                        disabled={!canSave || busy}
                        onChange={(event) => setTitle(event.target.value)}
                      />
                    </div>
                    <div>
                      <Label htmlFor="notebook-category">
                        {localize('com_ui_notebook_category')}
                      </Label>
                      <Input
                        id="notebook-category"
                        list="notebook-category-options"
                        value={category}
                        disabled={!canSave || busy}
                        aria-describedby="notebook-category-help"
                        onChange={(event) => setCategory(event.target.value)}
                      />
                      <datalist id="notebook-category-options">
                        {categories.data?.paths.map((path) => (
                          <option key={JSON.stringify(path)} value={path.join(' / ')} />
                        ))}
                      </datalist>
                      <p id="notebook-category-help" className="text-text-secondary text-sm">
                        {localize('com_ui_notebook_category_help')}
                      </p>
                      {categoryInvalid && (
                        <p role="alert">{localize('com_ui_notebook_category_invalid')}</p>
                      )}
                    </div>
                    <div>
                      <Label htmlFor="notebook-content">
                        {localize('com_ui_notebook_content')}
                      </Label>
                      <Textarea
                        id="notebook-content"
                        required
                        value={content}
                        disabled={!canSave || busy}
                        className="min-h-40"
                        onChange={(event) => setContent(event.target.value)}
                      />
                    </div>
                    {invalid && <p role="alert">{localize('com_ui_notebook_invalid')}</p>}
                    {writeError && <p role="alert">{localize('com_ui_notebook_write_error')}</p>}
                    <div className="flex gap-2">
                      <Button type="submit" disabled={!canSave || busy || !userId}>
                        {localize(busy ? 'com_ui_saving' : 'com_ui_save')}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setFormOpen(false)}
                      >
                        {localize('com_ui_cancel')}
                      </Button>
                    </div>
                  </form>
                )}
                {busy && <p role="status">{localize('com_ui_saving')}</p>}
                {archiveError && <p role="alert">{localize('com_ui_notebook_archive_error')}</p>}
                {(query.isLoading || verifyingDaily) && (
                  <p role="status">{localize('com_ui_loading')}</p>
                )}
                {query.isError && (
                  <div role="alert" className="space-y-2">
                    <p>{localize('com_ui_notebook_read_error')}</p>
                    <Button variant="outline" onClick={() => query.refetch()}>
                      {localize('com_ui_retry')}
                    </Button>
                  </div>
                )}
                {query.isSuccess && entries?.length === 0 && !query.hasNextPage && (
                  <p className="text-text-secondary py-8">
                    {localize(
                      kind === 'note'
                        ? 'com_ui_notebook_empty_notes'
                        : 'com_ui_notebook_empty_daily',
                    )}
                  </p>
                )}
                {requestedNote && query.isSuccess && !requestedNoteLocated && (
                  <p role="status" className="text-text-secondary text-sm">
                    {localize('com_ui_notebook_locate_pending', { id: requestedNote })}
                  </p>
                )}
                <ul className="divide-border-light divide-y">
                  {entries?.map((item) => (
                    <li
                      key={item.id}
                      ref={item.id === requestedNote ? requestedEntryRef : undefined}
                      tabIndex={item.id === requestedNote ? -1 : undefined}
                      aria-current={item.id === requestedNote ? true : undefined}
                      className={`py-2 ${item.id === requestedNote ? 'bg-surface-secondary px-2' : ''}`}
                    >
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <div className="min-w-0 flex-1">
                          <h3>
                            <Button
                              variant="hyperlink"
                              size="bare"
                              className="max-w-full min-w-0 break-words whitespace-normal"
                              aria-expanded={expanded === item.id}
                              aria-controls={`notebook-details-${item.id}`}
                              onClick={() =>
                                setExpanded(expanded === item.id ? undefined : item.id)
                              }
                            >
                              {item.title}
                            </Button>
                          </h3>
                          {expanded !== item.id && (
                            <p className="text-text-secondary truncate text-sm">
                              {item.content.slice(0, 160)}
                              {item.content.length > 160 ? '…' : ''}
                            </p>
                          )}
                          {item.categoryPath?.length ? (
                            <p className="text-text-secondary truncate text-xs">
                              {item.categoryPath.join(' / ')}
                            </p>
                          ) : null}
                        </div>
                        <time dateTime={item.updatedAt} className="text-text-secondary text-xs">
                          {formatDisplayDateTime(new Date(item.updatedAt))}
                        </time>
                        <div className="flex gap-1">
                          {item.kind === 'note' && !item.archived && (
                            <Button
                              variant="row-action"
                              size="icon-sm"
                              aria-label={localize('com_ui_edit')}
                              disabled={!canUpdate || busy || formOpen || !userId}
                              onClick={() => open(item)}
                            >
                              <Pencil className="size-4" aria-hidden="true" />
                            </Button>
                          )}
                          <Button
                            variant="row-action"
                            size="icon-sm"
                            aria-label={localize(
                              item.archived ? 'com_ui_notebook_restore' : 'com_ui_notebook_archive',
                            )}
                            disabled={!canUpdate || busy || formOpen || !userId}
                            onClick={async () => {
                              if (!canUpdate || submitting.current) return;
                              submitting.current = true;
                              setArchiveError(false);
                              try {
                                await update.mutateAsync({
                                  id: item.id,
                                  input: { revision: item.revision, archived: !item.archived },
                                });
                              } catch {
                                setArchiveError(true);
                              } finally {
                                submitting.current = false;
                              }
                            }}
                          >
                            {item.archived ? (
                              <ArchiveRestore className="size-4" aria-hidden="true" />
                            ) : (
                              <Archive className="size-4" aria-hidden="true" />
                            )}
                          </Button>
                          <Button
                            variant="row-action"
                            size="icon-sm"
                            aria-label={localize('com_ui_delete')}
                            disabled={!canDelete || busy || formOpen || !userId}
                            onClick={() => {
                              if (!canDelete) return;
                              setDeleting(item);
                              setDeleteError(false);
                            }}
                          >
                            <Trash2 className="size-4" aria-hidden="true" />
                          </Button>
                        </div>
                      </div>
                      {expanded === item.id && (
                        <div id={`notebook-details-${item.id}`} className="space-y-2 py-3">
                          <p className="text-text-secondary break-words whitespace-pre-wrap">
                            {item.content}
                          </p>
                          <dl className="text-text-secondary flex flex-wrap gap-x-6 gap-y-2 text-sm">
                            <div>
                              <dt>{localize('com_ui_notebook_created')}</dt>
                              <dd>
                                <time dateTime={item.createdAt}>
                                  {formatDisplayDateTime(new Date(item.createdAt))}
                                </time>
                              </dd>
                            </div>
                            <div>
                              <dt>{localize('com_ui_notebook_updated')}</dt>
                              <dd>
                                <time dateTime={item.updatedAt}>
                                  {formatDisplayDateTime(new Date(item.updatedAt))}
                                </time>
                              </dd>
                            </div>
                            <div className="min-w-0 break-words">
                              <dt>{localize('com_ui_notebook_source')}</dt>
                              <dd className="flex flex-wrap gap-x-2">
                                <span>
                                  {localize(`com_ui_notebook_source_${item.source.kind}`)}
                                </span>
                                {item.source.kind === 'chat' &&
                                  (conversationPath(item) ? (
                                    <Link className="underline" to={conversationPath(item)!}>
                                      {localize('com_ui_notebook_open_conversation')}
                                    </Link>
                                  ) : (
                                    <span>{item.source.reference}</span>
                                  ))}
                              </dd>
                            </div>
                          </dl>
                          {item.kind === 'daily_log' && <DailyCoverage item={item} />}
                          {item.archived && (
                            <p className="text-text-secondary text-sm">
                              {localize('com_ui_notebook_archived')}
                            </p>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {query.hasNextPage && (
                  <Button
                    variant="outline"
                    disabled={query.isFetchingNextPage}
                    onClick={() => query.fetchNextPage()}
                  >
                    {localize('com_ui_notebook_more')}
                  </Button>
                )}
              </section>
            </div>
          </TabsContent>
        </Tabs>
        <AlertDialog
          open={!!deleting}
          onOpenChange={(value) => {
            if (!value && !remove.isLoading) setDeleting(undefined);
          }}
        >
          <AlertDialogContent>
            <AlertDialogTitle>{localize('com_ui_notebook_delete_title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {localize('com_ui_notebook_delete_description', { title: deleting?.title })}
            </AlertDialogDescription>
            {deleteError && <p role="alert">{localize('com_ui_notebook_delete_error')}</p>}
            <AlertDialogFooter>
              <Button
                variant="outline"
                disabled={remove.isLoading}
                onClick={() => setDeleting(undefined)}
              >
                {localize('com_ui_cancel')}
              </Button>
              <Button
                variant="destructive"
                disabled={!canDelete || busy || !userId}
                onClick={async () => {
                  if (!canDelete || !deleting || submitting.current) return;
                  submitting.current = true;
                  setDeleteError(false);
                  try {
                    await remove.mutateAsync({ id: deleting.id, revision: deleting.revision });
                    setDeleting(undefined);
                  } catch {
                    setDeleteError(true);
                  } finally {
                    submitting.current = false;
                  }
                }}
              >
                {localize(remove.isLoading ? 'com_ui_saving' : 'com_ui_delete')}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </main>
  );
}
