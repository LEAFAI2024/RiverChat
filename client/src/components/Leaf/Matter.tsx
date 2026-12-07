import { useEffect, useRef, useState } from 'react';
import { Button } from '@librechat/client';
import type { FormEvent, ReactNode } from 'react';
import { formatDisplayDateTime } from '~/utils/date';
import useLocalize from '~/hooks/useLocalize';

/** Presentation-only contracts. A trusted host supplies authorized results and actions. */
export type MatterLoad<T> =
  | { status: 'loading' }
  | { status: 'error'; retry: () => void }
  | { status: 'ready'; scopeId: string; data: T; stale?: boolean; retry?: () => void };

export interface MatterListItem {
  id: string;
  displayNumber?: string;
  title: string;
  status: string;
  priority?: string | null;
  createdAt?: string;
  updatedAt?: string;
  sourceOccurredAt?: string | null;
  importanceScore?: number | null;
}
export interface MatterListQuery {
  searchBy: 'number' | 'name' | 'importance';
  search: string;
  sortBy: 'date' | 'number' | 'importance' | 'name';
}

export interface MatterIntentItem {
  id: string;
  summary: string;
  stage?: string | null;
  sourceLabel?: string | null;
}

export interface MatterEvidenceItem {
  id: string;
  label: string;
  state: 'available' | 'pending' | 'unavailable';
}

export interface MatterDetail {
  id: string;
  displayNumber?: string;
  title: string;
  status: string;
  summary: string | null;
  pendingEvents?: number | null;
  /** Manual text: it is neither verified evidence nor an AI-produced intent. */
  genericIntent?: string | null;
  aiIntent?: string | null;
  aiSource?: boolean;
  manualIntent?: string | null;
  manualSourceRef?: string | null;
  intents?: MatterIntentItem[] | null;
  evidence?: MatterEvidenceItem[] | null;
  timeline?: Array<{
    id: string;
    type: 'matter_created' | 'observation_recorded';
    sequence: number;
    occurredAt: string;
    intentSummary?: string | null;
    metaScore?: number | null;
    importanceScore?: number | null;
    sourceKinds?: string[];
  }> | null;
}

export interface ManualMatterInput {
  title: string;
  summary?: string;
  intentSummary?: string;
  sourceRef?: string;
}

export interface MatterWorkspaceProps {
  /** Host supplies authorized scopes. Selection is a request, not an authorization grant. */
  scopes: Array<{ id: string; label: string }>;
  selectedScopeId: string;
  /** When supplied, the host has already selected the active scope in the shell. */
  scopeDisplay?: string;
  projectsCoverage?: 'available_only';
  selectScope: (id: string) => void;
  /** Counts must be supplied by the authorized host, never inferred from one page. */
  statistics?: { scopeId: string; total: number; open: number } | null;
  list: MatterLoad<MatterListItem[]>;
  listQuery?: MatterListQuery;
  onListQueryChange?: (query: MatterListQuery) => void;
  selectedId: string | null;
  detail: MatterLoad<MatterDetail> | null;
  selectMatter: (id: string) => void;
  /** Prefetches a scoped detail when a row receives pointer or keyboard focus. */
  prefetchMatter?: (id: string) => void;
  loadPage?: (page: number) => Promise<void>;
  /** Host performs authorized mutation, scoped idempotency, and query invalidation. */
  createMatter?: (scopeId: string, input: ManualMatterInput, requestId: string) => Promise<void>;
  openEvidence?: (evidenceId: string) => void;
  /** The host owns and authorizes the matter-bound chat. */
  chat?: { scopeId: string; matterId: string; content: ReactNode };
}

function ManualMatterForm({
  scopeId,
  createMatter,
}: {
  scopeId: string;
  createMatter: NonNullable<MatterWorkspaceProps['createMatter']>;
}) {
  const localize = useLocalize();
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [intent, setIntent] = useState('');
  const [source, setSource] = useState('');
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const request = useRef<{ payload: string; id: string } | null>(null);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = title.trim();
    if (!value || inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setFailed(false);
    try {
      const input = {
        title: value,
        ...(summary.trim() ? { summary: summary.trim() } : {}),
        ...(intent.trim() ? { intentSummary: intent.trim() } : {}),
        ...(source.trim() ? { sourceRef: source.trim() } : {}),
      };
      const payload = JSON.stringify(input);
      if (request.current?.payload !== payload) {
        request.current = { payload, id: crypto.randomUUID() };
      }
      await createMatter(scopeId, input, request.current.id);
      request.current = null;
      setTitle('');
      setSummary('');
      setIntent('');
      setSource('');
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };
  return (
    <form onSubmit={submit} className="border-border-light mt-4 space-y-2 rounded-lg border p-3">
      <h2 className="font-semibold">{localize('com_ui_matter_create')}</h2>
      <label className="block text-sm" htmlFor="matter-create-title">
        {localize('com_ui_matter_create_title')}
      </label>
      <input
        id="matter-create-title"
        required
        maxLength={255}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        disabled={pending}
        className="border-border-light bg-surface-primary w-full rounded-lg border p-2"
      />
      <label className="block text-sm" htmlFor="matter-create-summary">
        {localize('com_ui_matter_create_summary')}
      </label>
      <textarea
        id="matter-create-summary"
        value={summary}
        onChange={(event) => setSummary(event.target.value)}
        disabled={pending}
        className="border-border-light bg-surface-primary w-full rounded-lg border p-2"
      />
      <label className="block text-sm" htmlFor="matter-create-intent">
        {localize('com_ui_matter_manual_intent')}
      </label>
      <input
        id="matter-create-intent"
        value={intent}
        onChange={(event) => setIntent(event.target.value)}
        disabled={pending}
        className="border-border-light bg-surface-primary w-full rounded-lg border p-2"
      />
      <label className="block text-sm" htmlFor="matter-create-source">
        {localize('com_ui_matter_manual_source')}
      </label>
      <input
        id="matter-create-source"
        value={source}
        onChange={(event) => setSource(event.target.value)}
        disabled={pending}
        className="border-border-light bg-surface-primary w-full rounded-lg border p-2"
      />
      {failed && <p role="alert">{localize('com_ui_matter_create_failed')}</p>}
      <Button type="submit" disabled={pending || !title.trim()}>
        {localize(pending ? 'com_ui_matter_creating' : 'com_ui_matter_create')}
      </Button>
    </form>
  );
}

export default function MatterWorkspace({
  scopes,
  selectedScopeId,
  scopeDisplay,
  statistics,
  projectsCoverage,
  selectScope,
  list,
  listQuery,
  onListQueryChange,
  selectedId,
  detail,
  selectMatter,
  prefetchMatter,
  loadPage,
  createMatter,
  openEvidence,
  chat,
}: MatterWorkspaceProps) {
  const localize = useLocalize();
  const [localListQuery, setLocalListQuery] = useState<MatterListQuery>({
    searchBy: 'name',
    search: '',
    sortBy: 'date',
  });
  const activeListQuery = listQuery ?? localListQuery;
  const updateListQuery = onListQueryChange ?? setLocalListQuery;
  const [searchField, setSearchField] = useState<MatterListQuery['searchBy']>(
    activeListQuery.searchBy,
  );
  const [searchValue, setSearchValue] = useState(activeListQuery.search);
  const [currentPage, setCurrentPage] = useState(1);
  const [loadingPage, setLoadingPage] = useState(false);
  const [failedPage, setFailedPage] = useState<number | null>(null);
  const sortBy = activeListQuery.sortBy;
  const previousSelection = useRef<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const detailHeadingRef = useRef<HTMLHeadingElement>(null);
  const detailErrorRef = useRef<HTMLDivElement>(null);
  const authorizedDetail =
    detail?.status === 'ready' &&
    detail.scopeId === selectedScopeId &&
    detail.data.id === selectedId
      ? detail.data
      : undefined;
  // Already-authorized list metadata is a navigation shell, never loaded detail.
  // An access/error response must not retain that shell.
  const selectedItem =
    detail?.status !== 'error' && list.status === 'ready' && list.scopeId === selectedScopeId
      ? list.data.find((item) => item.id === selectedId)
      : undefined;
  const headingItem = authorizedDetail ?? selectedItem;
  const detailId = headingItem?.id;
  useEffect(() => {
    setSearchField(activeListQuery.searchBy);
    setSearchValue(activeListQuery.search);
    setCurrentPage(1);
    setFailedPage(null);
  }, [activeListQuery.searchBy, activeListQuery.search]);
  useEffect(() => {
    setCurrentPage(1);
    setFailedPage(null);
  }, [selectedScopeId, activeListQuery.sortBy]);
  // The server sorts and searches the full authorized result before cursor pagination.
  // Sorting or filtering this page locally would hide matches on later pages and reorder only one page.
  const visibleItems = list.status === 'ready' && list.scopeId === selectedScopeId ? list.data : [];
  const totalItems =
    statistics?.scopeId === selectedScopeId ? statistics.total : visibleItems.length;
  const pageSize = 20;
  const pageCount = Math.max(1, Math.ceil(totalItems / pageSize));
  const pageItems = visibleItems.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const changePage = async (page: number) => {
    if (page < 1 || page > pageCount || page === currentPage || loadingPage) return;
    setLoadingPage(true);
    setFailedPage(null);
    try {
      await loadPage?.(page);
      setCurrentPage(page);
    } catch {
      setFailedPage(page);
    } finally {
      setLoadingPage(false);
    }
  };
  const pageNumbers = Array.from(
    { length: Math.min(5, pageCount) },
    (_, index) => Math.max(1, Math.min(currentPage - 2, pageCount - 4)) + index,
  );
  useEffect(() => {
    if (selectedId && detailId === selectedId) {
      detailHeadingRef.current?.focus({ preventScroll: true });
    } else if (!selectedId && previousSelection.current) {
      rowRefs.current.get(previousSelection.current)?.focus({ preventScroll: true });
    }
    previousSelection.current = selectedId;
  }, [selectedId, detailId]);
  useEffect(() => {
    if (selectedId && detail?.status === 'error') {
      detailErrorRef.current?.focus({ preventScroll: true });
    }
  }, [selectedId, detail?.status]);
  return (
    <main className="h-full min-h-0 overflow-hidden">
      <section
        aria-labelledby="matter-list-heading"
        hidden={!!selectedId}
        className="h-full w-full overflow-auto p-4"
      >
        <h3 id="matter-list-heading" className="sr-only">
          {localize('com_ui_matter_title')}
        </h3>
        {scopeDisplay === undefined && scopes.length > 0 && (
          <>
            <label htmlFor="matter-scope" className="mb-1 block text-sm font-medium">
              {localize('com_ui_matter_scope')}
            </label>
            <select
              id="matter-scope"
              value={selectedScopeId}
              onChange={(event) => selectScope(event.target.value)}
              className="border-border-light bg-surface-primary mb-2 w-full rounded-lg border p-2"
            >
              {scopes.map((scope) => (
                <option key={scope.id} value={scope.id}>
                  {scope.label}
                </option>
              ))}
            </select>
          </>
        )}
        {scopeDisplay === undefined && statistics?.scopeId === selectedScopeId && (
          <p className="text-text-secondary mb-2 text-sm">
            {localize('com_ui_matter_counts', { total: statistics.total, open: statistics.open })}
          </p>
        )}
        {projectsCoverage === 'available_only' && (
          <p className="text-text-secondary mb-2 text-sm">
            {localize('com_ui_matter_projects_limited')}
          </p>
        )}
        {list.status === 'ready' && list.stale && (
          <div role="alert">
            <span>{localize('com_ui_matter_stale')}</span>
          </div>
        )}
        {(list.status === 'loading' ||
          (list.status === 'ready' && list.scopeId !== selectedScopeId)) && (
          <p role="status">{localize('com_ui_matter_loading')}</p>
        )}
        {list.status === 'error' && (
          <div role="alert" className="space-y-2">
            <p>{localize('com_ui_matter_list_error')}</p>
            <Button type="button" variant="outline" onClick={list.retry}>
              {localize('com_ui_matter_retry')}
            </Button>
          </div>
        )}
        {list.status === 'ready' && list.scopeId === selectedScopeId && (
          <>
            <form
              role="search"
              className="mb-4 grid grid-cols-1 items-end gap-2 md:grid-cols-[minmax(8rem,0.8fr)_minmax(15rem,1.7fr)_minmax(11rem,1fr)]"
              onSubmit={(event) => {
                event.preventDefault();
                updateListQuery({
                  ...activeListQuery,
                  searchBy: searchField,
                  search: searchValue.trim(),
                });
              }}
            >
              <label className="text-text-secondary text-sm">
                {localize('com_ui_matter_search_by')}
                <select
                  aria-label={localize('com_ui_matter_search_by')}
                  value={searchField}
                  onChange={(event) => setSearchField(event.target.value as typeof searchField)}
                  className="border-border-light bg-surface-primary text-text-primary mt-1 h-10 w-full rounded-lg border px-3"
                >
                  <option value="number">{localize('com_ui_matter_search_number')}</option>
                  <option value="name">{localize('com_ui_matter_search_name')}</option>
                  <option value="importance">{localize('com_ui_matter_search_importance')}</option>
                </select>
              </label>
              <div className="text-text-secondary text-sm">
                <label htmlFor="matter-search">{localize('com_ui_matter_search')}</label>
                <div className="mt-1 flex gap-2">
                  <input
                    id="matter-search"
                    type="search"
                    value={searchValue}
                    onChange={(event) => setSearchValue(event.target.value)}
                    className="border-border-light bg-surface-primary text-text-primary h-10 min-w-0 flex-1 rounded-lg border px-3"
                  />
                  <Button type="submit" variant="outline" className="h-10 shrink-0">
                    {localize('com_ui_matter_search')}
                  </Button>
                  {searchValue && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setSearchValue('');
                        updateListQuery({ ...activeListQuery, search: '' });
                      }}
                    >
                      {localize('com_ui_matter_search_clear')}
                    </Button>
                  )}
                </div>
              </div>
              <label className="text-text-secondary text-sm">
                {localize('com_ui_matter_sort_by')}
                <select
                  aria-label={localize('com_ui_matter_sort_by')}
                  value={sortBy}
                  onChange={(event) =>
                    updateListQuery({
                      ...activeListQuery,
                      sortBy: event.target.value as MatterListQuery['sortBy'],
                    })
                  }
                  className="border-border-light bg-surface-primary text-text-primary mt-1 h-10 w-full rounded-lg border px-3"
                >
                  <option value="date">{localize('com_ui_matter_sort_date')}</option>
                  <option value="number">{localize('com_ui_matter_sort_number')}</option>
                  <option value="importance">{localize('com_ui_matter_sort_importance')}</option>
                  <option value="name">{localize('com_ui_matter_sort_name')}</option>
                </select>
              </label>
            </form>
            {visibleItems.length === 0 ? (
              <p role="status">
                {activeListQuery.search
                  ? localize('com_ui_matter_search_empty')
                  : localize('com_ui_matter_empty')}
              </p>
            ) : (
              <>
                <div className="text-text-secondary border-border-light grid grid-cols-[minmax(0,1fr)_auto] gap-3 border-b px-3 py-2 text-xs font-medium md:grid-cols-[minmax(0,1fr)_9rem_9rem_6rem]">
                  <span>{localize('com_ui_matter_column_matter')}</span>
                  <span className="flex flex-col items-end md:contents">
                    <span className="text-right">{localize('com_ui_matter_column_date')}</span>
                    <span className="text-right">{localize('com_ui_matter_column_updated')}</span>
                    <span className="text-right">
                      {localize('com_ui_matter_column_importance')}
                    </span>
                  </span>
                </div>
                <ul>
                  {pageItems.map((item) => {
                    const date = item.sourceOccurredAt ?? item.createdAt;
                    return (
                      <li key={item.id}>
                        <button
                          type="button"
                          ref={(node) => {
                            if (node) rowRefs.current.set(item.id, node);
                            else rowRefs.current.delete(item.id);
                          }}
                          aria-current={selectedId === item.id ? 'true' : undefined}
                          onClick={() => selectMatter(item.id)}
                          onMouseEnter={() => prefetchMatter?.(item.id)}
                          onFocus={() => prefetchMatter?.(item.id)}
                          className="border-border-light hover:bg-surface-hover grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b px-3 py-2 text-left font-normal focus-visible:outline focus-visible:outline-2 md:grid-cols-[minmax(0,1fr)_9rem_9rem_6rem]"
                        >
                          <span className="flex min-w-0 flex-col items-start">
                            <span className="max-w-full truncate font-medium">{item.title}</span>
                            {item.displayNumber && (
                              <span className="text-text-secondary text-xs font-normal">
                                {item.displayNumber}
                              </span>
                            )}
                          </span>
                          <span className="text-text-secondary flex shrink-0 flex-col items-end text-xs md:contents">
                            <span className="md:text-right">
                              <span className="sr-only">
                                {localize('com_ui_matter_column_date')}:{' '}
                              </span>
                              {date ? (
                                <time dateTime={date} title={date}>
                                  {formatDisplayDateTime(new Date(date), { dateStyle: 'medium' })}
                                </time>
                              ) : (
                                '—'
                              )}
                            </span>
                            <span className="md:text-right">
                              <span className="sr-only">
                                {localize('com_ui_matter_column_updated')}:{' '}
                              </span>
                              {item.updatedAt ? (
                                <time dateTime={item.updatedAt} title={item.updatedAt}>
                                  {formatDisplayDateTime(new Date(item.updatedAt), {
                                    dateStyle: 'medium',
                                  })}
                                </time>
                              ) : (
                                '—'
                              )}
                            </span>
                            <span className="md:text-right">
                              <span className="sr-only">
                                {localize('com_ui_matter_column_importance')}:{' '}
                              </span>
                              {item.importanceScore != null ? `${item.importanceScore}/5` : '—'}
                            </span>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {pageCount > 1 && (
                  <nav
                    aria-label={localize('com_ui_matter_pagination')}
                    className="border-border-light flex flex-wrap items-center justify-center gap-1 border-t py-3"
                  >
                    <Button
                      type="button"
                      variant="outline"
                      disabled={currentPage === 1 || loadingPage}
                      onClick={() => void changePage(currentPage - 1)}
                    >
                      {localize('com_ui_matter_previous_page')}
                    </Button>
                    {pageNumbers.map((page) => (
                      <Button
                        key={page}
                        type="button"
                        variant="outline"
                        aria-label={localize('com_ui_matter_go_to_page', { page })}
                        aria-current={currentPage === page ? 'page' : undefined}
                        disabled={loadingPage}
                        onClick={() => void changePage(page)}
                      >
                        {page}
                      </Button>
                    ))}
                    <Button
                      type="button"
                      variant="outline"
                      disabled={currentPage === pageCount || loadingPage}
                      onClick={() => void changePage(currentPage + 1)}
                    >
                      {localize('com_ui_matter_next_page')}
                    </Button>
                    <span className="text-text-secondary px-2 text-sm" aria-live="polite">
                      {localize('com_ui_matter_page_of', { page: currentPage, total: pageCount })}
                    </span>
                  </nav>
                )}
                {failedPage !== null && (
                  <div role="alert" className="flex items-center justify-center gap-2 py-2">
                    <span>{localize('com_ui_matter_page_failed')}</span>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => void changePage(failedPage)}
                    >
                      {localize('com_ui_matter_retry')}
                    </Button>
                  </div>
                )}
              </>
            )}
          </>
        )}
        {createMatter && selectedScopeId && (
          <ManualMatterForm
            key={selectedScopeId}
            scopeId={selectedScopeId}
            createMatter={createMatter}
          />
        )}
      </section>
      <section
        aria-label={localize('com_ui_matter_details')}
        hidden={!selectedId}
        className="h-full w-full min-w-0 space-y-4 overflow-auto p-4"
      >
        {selectedId && (
          <Button type="button" variant="outline" onClick={() => selectMatter('')}>
            {localize('com_ui_matter_back')}
          </Button>
        )}
        {detail?.status === 'ready' && detail.stale && (
          <div role="alert">
            <span>{localize('com_ui_matter_stale')}</span>
          </div>
        )}
        {!selectedId && <p>{localize('com_ui_matter_select')}</p>}
        {selectedId && headingItem && (
          <header>
            <h2 ref={detailHeadingRef} tabIndex={-1} className="text-base font-normal">
              {headingItem.displayNumber && (
                <span className="mr-2">{headingItem.displayNumber}</span>
              )}
              {headingItem.title}
            </h2>
            <p className="text-text-secondary text-sm">{headingItem.status}</p>
          </header>
        )}
        {selectedId &&
          (!detail ||
            detail.status === 'loading' ||
            (detail.status === 'ready' &&
              (detail.scopeId !== selectedScopeId || detail.data.id !== selectedId))) && (
            <p role="status">{localize('com_ui_matter_loading')}</p>
          )}
        {selectedId && detail?.status === 'error' && (
          <div ref={detailErrorRef} tabIndex={-1} role="alert" className="space-y-2">
            <p>{localize('com_ui_matter_detail_error')}</p>
            <Button type="button" variant="outline" onClick={detail.retry}>
              {localize('com_ui_matter_retry')}
            </Button>
          </div>
        )}
        {selectedId &&
          detail?.status === 'ready' &&
          detail.scopeId === selectedScopeId &&
          detail.data.id === selectedId && (
            <>
              <section aria-labelledby="matter-summary-heading" className="space-y-2">
                <h3 id="matter-summary-heading" className="font-semibold">
                  {localize('com_ui_matter_summary')}
                </h3>
                {detail.data.summary ? (
                  <p className="whitespace-pre-wrap">{detail.data.summary}</p>
                ) : (
                  <p>{localize('com_ui_matter_no_summary')}</p>
                )}
                {(detail.data.pendingEvents ?? 0) > 0 && (
                  <p role="status">
                    {localize('com_ui_matter_pending', { count: detail.data.pendingEvents ?? 0 })}
                  </p>
                )}
              </section>
              {detail.data.genericIntent !== undefined && (
                <section className="space-y-2">
                  <h3 className="font-semibold">{localize('com_ui_matter_generic_intent')}</h3>
                  <p>
                    {detail.data.genericIntent ?? localize('com_ui_matter_manual_not_provided')}
                  </p>
                </section>
              )}
              {detail.data.aiIntent !== undefined && (
                <section className="space-y-2">
                  <h3 className="font-semibold">{localize('com_ui_matter_ai_intent')}</h3>
                  <p className="whitespace-pre-wrap">
                    {detail.data.aiIntent ?? localize('com_ui_matter_manual_not_provided')}
                  </p>
                </section>
              )}
              {detail.data.aiSource && (
                <section className="space-y-2">
                  <h3 className="font-semibold">{localize('com_ui_matter_ai_source')}</h3>
                  <p>{localize('com_ui_matter_ai_source_recorded')}</p>
                </section>
              )}
              {detail.data.manualIntent !== undefined && (
                <section className="space-y-2">
                  <h3 className="font-semibold">{localize('com_ui_matter_manual_intent')}</h3>
                  <p className="whitespace-pre-wrap">
                    {detail.data.manualIntent ?? localize('com_ui_matter_manual_not_provided')}
                  </p>
                </section>
              )}
              {detail.data.manualSourceRef !== undefined && (
                <section className="space-y-2">
                  <h3 className="font-semibold">{localize('com_ui_matter_manual_source')}</h3>
                  <p className="whitespace-pre-wrap">
                    {detail.data.manualSourceRef ?? localize('com_ui_matter_manual_not_provided')}
                  </p>
                </section>
              )}
              <section aria-labelledby="matter-timeline-heading" className="space-y-2">
                <h3 id="matter-timeline-heading" className="font-semibold">
                  {localize('com_ui_matter_timeline')}
                </h3>
                {detail.data.timeline == null && (
                  <p>{localize('com_ui_matter_timeline_unavailable')}</p>
                )}
                {detail.data.timeline?.length === 0 && (
                  <p>{localize('com_ui_matter_timeline_empty')}</p>
                )}
                {detail.data.timeline && detail.data.timeline.length > 0 && (
                  <ol className="space-y-2">
                    {detail.data.timeline.map((event) => {
                      const eventLabel =
                        event.type === 'observation_recorded'
                          ? 'com_ui_matter_observation_event'
                          : 'com_ui_matter_created_event';
                      return (
                        <li key={event.id}>
                          <span>{localize(eventLabel)}</span>{' '}
                          <time dateTime={event.occurredAt} title={event.occurredAt}>
                            {formatDisplayDateTime(new Date(event.occurredAt), {
                              dateStyle: 'medium',
                              timeStyle: 'short',
                            })}
                          </time>
                          {event.type === 'observation_recorded' && event.intentSummary && (
                            <p>{event.intentSummary}</p>
                          )}
                          {event.type === 'observation_recorded' && event.metaScore != null && (
                            <p>
                              {localize('com_ui_matter_observation_meta_score', {
                                score: event.metaScore,
                              })}
                            </p>
                          )}
                          {event.type === 'observation_recorded' &&
                            event.importanceScore != null && (
                              <p>
                                {localize('com_ui_matter_observation_importance', {
                                  score: event.importanceScore,
                                })}
                              </p>
                            )}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </section>
              <section aria-labelledby="matter-intents-heading" className="space-y-2">
                <h3 id="matter-intents-heading" className="font-semibold">
                  {localize('com_ui_matter_intents')}
                </h3>
                {detail.data.intents == null && (
                  <p>{localize('com_ui_matter_intents_unavailable')}</p>
                )}
                {detail.data.intents?.length === 0 && <p>{localize('com_ui_matter_no_intents')}</p>}
                {detail.data.intents && detail.data.intents.length > 0 && (
                  <ul className="space-y-2">
                    {detail.data.intents.map((intent) => (
                      <li key={intent.id} className="border-border-light rounded-lg border p-3">
                        <p>{intent.summary}</p>
                        {intent.stage && (
                          <p className="text-text-secondary text-sm">{intent.stage}</p>
                        )}
                        {intent.sourceLabel && (
                          <p className="text-text-secondary text-sm">{intent.sourceLabel}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section aria-labelledby="matter-evidence-heading" className="space-y-2">
                <h3 id="matter-evidence-heading" className="font-semibold">
                  {localize('com_ui_matter_evidence')}
                </h3>
                {detail.data.evidence == null && (
                  <p>{localize('com_ui_matter_evidence_not_connected')}</p>
                )}
                {detail.data.evidence?.length === 0 && (
                  <p>{localize('com_ui_matter_no_evidence')}</p>
                )}
                {detail.data.evidence && detail.data.evidence.length > 0 && (
                  <ul className="space-y-2">
                    {detail.data.evidence.map((item) => (
                      <li key={item.id} className="flex items-center gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={item.state !== 'available' || !openEvidence}
                          onClick={() => openEvidence?.(item.id)}
                        >
                          {item.label}
                        </Button>
                        {item.state !== 'available' && (
                          <span className="text-text-secondary text-sm">
                            {localize(
                              item.state === 'pending'
                                ? 'com_ui_matter_evidence_pending'
                                : 'com_ui_matter_evidence_unavailable',
                            )}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
      </section>
      {selectedId &&
        detail?.status === 'ready' &&
        detail.scopeId === selectedScopeId &&
        detail.data.id === selectedId &&
        chat?.scopeId === selectedScopeId &&
        chat.matterId === selectedId && (
          <aside aria-label={localize('com_ui_matter_chat')} className="min-h-64 min-w-0 flex-1">
            {chat.content}
          </aside>
        )}
    </main>
  );
}
