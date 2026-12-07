import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@librechat/client';
import { Mail, MessageSquare, ClipboardList, FileText } from 'lucide-react';
import type { MatterSourceEvidence, MatterSourceLocator } from 'librechat-data-provider';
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
  createdAt?: string;
  updatedAt?: string;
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
    sourceOccurredAt?: string | null;
    sourceLocators?: MatterSourceLocator[];
    sourceEvidence?: MatterSourceEvidence[];
    /** Authorized host-owned references bound to this event, never matched by label. */
    evidence?: MatterEvidenceItem[];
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
  backInNavigation?: boolean;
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
  /** Closes the host panel before the conversation link navigates. */
  onOpenConversation?: (conversationId: string) => void;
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
  backInNavigation,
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
  onOpenConversation,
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
      : null;
  // List metadata is an immediate navigation shell, never a substitute for loaded detail.
  // An error (including revoked access) must clear this shell.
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
    <main className="bg-surface-primary text-text-primary h-full min-h-0 overflow-hidden">
      <section
        aria-labelledby="matter-list-heading"
        hidden={!!selectedId}
        className="h-full w-full overflow-auto px-5 py-5 sm:px-8"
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
                            <span className="max-w-full truncate text-sm leading-6 font-medium">
                              {item.title}
                            </span>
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
                                <time
                                  dateTime={date}
                                  title={date}
                                  aria-label={`${localize(item.sourceOccurredAt ? 'com_ui_matter_source_event_date' : 'com_ui_matter_created_date')}: ${formatDisplayDateTime(new Date(date), { dateStyle: 'medium' })}`}
                                >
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
        className="h-full w-full min-w-0 space-y-3 overflow-auto px-4 py-3"
      >
        {detail?.status === 'ready' && detail.stale && (
          <div role="alert">
            <span>{localize('com_ui_matter_stale')}</span>
          </div>
        )}
        {!selectedId && <p>{localize('com_ui_matter_select')}</p>}
        {selectedId && (
          <header className="border-border-light space-y-2 border-b pb-3">
            <div className="text-text-secondary flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              {!backInNavigation && (
                <Button type="button" variant="ghost" size="xs" onClick={() => selectMatter('')}>
                  {localize('com_ui_matter_back')}
                </Button>
              )}
              {headingItem && (
                <>
                  {headingItem.displayNumber && (
                    <span className="font-mono">{headingItem.displayNumber}</span>
                  )}
                  <span className="bg-accent-primary/10 text-accent-primary rounded-full px-2 py-0.5 font-medium">
                    {localize(matterStatusLabel(headingItem.status))}
                  </span>
                  <dl className="flex flex-wrap gap-x-3 gap-y-1">
                    {headingItem.createdAt && (
                      <div className="flex gap-1">
                        <dt>{localize('com_ui_matter_created_date')}</dt>
                        <dd>
                          <MatterTime value={headingItem.createdAt} />
                        </dd>
                      </div>
                    )}
                    {headingItem.updatedAt && (
                      <div className="flex gap-1">
                        <dt>{localize('com_ui_matter_column_updated')}</dt>
                        <dd>
                          <MatterTime value={headingItem.updatedAt} />
                        </dd>
                      </div>
                    )}
                  </dl>
                </>
              )}
            </div>
            {headingItem && (
              <h2
                ref={detailHeadingRef}
                tabIndex={-1}
                className="text-text-primary text-lg leading-snug font-semibold focus-visible:outline"
              >
                {headingItem.displayNumber && (
                  <span className="sr-only">{headingItem.displayNumber} </span>
                )}
                {headingItem.title}
              </h2>
            )}
          </header>
        )}
        {selectedId && !authorizedDetail && detail?.status !== 'error' && (
          <div
            className="border-border-light text-text-secondary flex items-center gap-3 rounded-lg border border-dashed px-4 py-6"
            aria-busy="true"
          >
            <progress className="h-1 w-16" aria-label={localize('com_ui_matter_loading')} />
            <p>{localize('com_ui_matter_loading')}</p>
          </div>
        )}
        {selectedId && detail?.status === 'error' && (
          <div ref={detailErrorRef} tabIndex={-1} role="alert" className="space-y-3 py-6">
            <p>{localize('com_ui_matter_detail_error')}</p>
            <Button type="button" variant="outline" onClick={detail.retry}>
              {localize('com_ui_matter_retry')}
            </Button>
          </div>
        )}
        {selectedId && authorizedDetail && (
          <>
            {authorizedDetail.summary && (
              <p className="text-text-secondary max-w-prose leading-relaxed whitespace-pre-wrap">
                {authorizedDetail.summary}
              </p>
            )}
            {(authorizedDetail.pendingEvents ?? 0) > 0 && (
              <p role="status">
                {localize('com_ui_matter_pending', { count: authorizedDetail.pendingEvents ?? 0 })}
              </p>
            )}
            <section aria-labelledby="matter-timeline-heading" className="pt-1">
              <h3
                id="matter-timeline-heading"
                className="text-text-primary mb-3 text-sm font-semibold"
              >
                {localize('com_ui_matter_timeline')}
              </h3>
              {authorizedDetail.timeline?.some(
                (event) => event.type === 'observation_recorded' && !event.sourceEvidence?.length,
              ) && (
                <p className="text-text-secondary mb-3 text-xs">
                  {localize('com_ui_matter_event_content_unavailable')}
                </p>
              )}
              {!authorizedDetail.timeline?.length ? (
                <p className="text-text-secondary border-border-light border-l-2 py-4 pl-6 text-sm">
                  {localize(
                    authorizedDetail.timeline == null
                      ? 'com_ui_matter_timeline_unavailable'
                      : 'com_ui_matter_timeline_empty',
                  )}
                </p>
              ) : (
                <ol className="ml-2">
                  {authorizedDetail.timeline.map((event) => {
                    const sourceEvidence = event.sourceEvidence ?? [];
                    const sourceLocators = event.sourceLocators ?? [];
                    const chatEvidence = sourceEvidence.map((source, index) => {
                      if (source.status === 'unavailable') return { source, locator: null, index };
                      const matches = sourceLocators.filter(
                        (
                          locator,
                        ): locator is Extract<MatterSourceLocator, { conversationId: string }> =>
                          isStoredChatLocator(locator) &&
                          locator.conversationId === source.conversationTarget.conversationId &&
                          locator.messageId === source.conversationTarget.sourceMessageId &&
                          locator.responseMessageId === source.conversationTarget.responseMessageId,
                      );
                      return { source, locator: matches.length === 1 ? matches[0] : null, index };
                    });
                    const firstSource = chatEvidence.find(
                      (item) => item.source.status === 'available',
                    );
                    const pairedLocators = new Set(
                      chatEvidence.flatMap((item) => (item.locator ? [item.locator] : [])),
                    );
                    return (
                      <li
                        key={event.id}
                        className="border-border-light relative border-l pb-4 pl-5 last:pb-1"
                      >
                        <span
                          aria-hidden="true"
                          className="border-accent-primary bg-surface-primary absolute top-1 -left-1.5 h-3 w-3 rounded-full border-2"
                        />
                        <div className="min-w-0 space-y-1">
                          {!!sourceLocators.length ||
                          !!event.evidence?.length ||
                          !!sourceEvidence.length ? (
                            <details className="block w-full min-w-0 text-xs">
                              <summary className="text-text-secondary block w-full cursor-pointer rounded py-1 focus-visible:outline focus-visible:outline-2">
                                <span className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1">
                                  <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                                    {!event.sourceOccurredAt && (
                                      <span>{localize(recordedTimeLabel(event.type))}</span>
                                    )}
                                    <MatterTime
                                      value={event.sourceOccurredAt ?? event.occurredAt}
                                    />
                                  </span>
                                  <span className="text-accent-primary font-medium">
                                    {localize('com_ui_matter_evidence')}
                                  </span>
                                </span>
                                <span className="mt-1 flex min-w-0 items-center gap-2">
                                  {firstSource?.source.status === 'available' ? (
                                    <>
                                      <MatterSource kind="riverchat_message" compact />
                                      <span className="text-text-primary min-w-0 truncate">
                                        {firstSource.source.sourceText ||
                                          localize('com_ui_matter_source_no_text')}
                                      </span>
                                    </>
                                  ) : null}
                                  {firstSource?.source.status !== 'available' &&
                                    sourceLocators[0] && (
                                      <>
                                        <MatterSource kind={sourceLocators[0].kind} />
                                        <span>
                                          {localize('com_ui_matter_source_references_recorded', {
                                            count: sourceLocators.length,
                                          })}
                                        </span>
                                      </>
                                    )}
                                  {firstSource?.source.status !== 'available' &&
                                    !sourceLocators[0] && (
                                      <span>{localize('com_ui_matter_source_unavailable')}</span>
                                    )}
                                </span>
                              </summary>
                              <div className="text-text-secondary border-border-light mt-2 w-full min-w-0 space-y-3 border-t pt-3">
                                {chatEvidence.map(({ source, locator, index }) => (
                                  <div
                                    key={sourceEvidenceKey(source, index)}
                                    className="min-w-0 space-y-2"
                                  >
                                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                                      {source.status === 'available' &&
                                      source.author?.displayName ? (
                                        <span className="text-text-primary max-w-full min-w-0 font-medium break-words">
                                          {source.author.displayName}
                                        </span>
                                      ) : (
                                        <MatterSource kind="riverchat_message" />
                                      )}
                                      {source.status === 'available' && (
                                        <Link
                                          className="text-accent-primary inline-flex min-h-6 shrink-0 items-center gap-1 rounded underline underline-offset-2 focus-visible:outline focus-visible:outline-2"
                                          to={`/c/${encodeURIComponent(source.conversationTarget.conversationId)}`}
                                          aria-label={localize(
                                            'com_ui_matter_open_source_conversation',
                                            {
                                              number: index + 1,
                                            },
                                          )}
                                          onClick={(click) => {
                                            if (
                                              click.defaultPrevented ||
                                              click.button !== 0 ||
                                              click.metaKey ||
                                              click.ctrlKey ||
                                              click.shiftKey ||
                                              click.altKey
                                            )
                                              return;
                                            onOpenConversation?.(
                                              source.conversationTarget.conversationId,
                                            );
                                          }}
                                        >
                                          <span aria-hidden="true">{'▸'}</span>
                                          {localize('com_ui_matter_source_link')}
                                        </Link>
                                      )}
                                      {locator && 'sourceCreatedAt' in locator ? (
                                        <MatterTime value={locator.sourceCreatedAt} />
                                      ) : (
                                        <span>{localize('com_ui_matter_date_unavailable')}</span>
                                      )}
                                    </div>
                                    {source.status === 'available' ? (
                                      <>
                                        <p className="text-text-secondary text-xs font-medium">
                                          {localize('com_ui_matter_original_message')}
                                        </p>
                                        <blockquote className="border-border-light text-text-primary min-w-0 border-l-2 pl-3 text-sm break-words whitespace-pre-wrap">
                                          {source.sourceText ||
                                            localize('com_ui_matter_source_no_text')}
                                        </blockquote>
                                      </>
                                    ) : (
                                      <p className="text-xs">
                                        {localize('com_ui_matter_event_content_unavailable')}
                                      </p>
                                    )}
                                  </div>
                                ))}
                                {sourceLocators.map((source, index) => {
                                  if (isStoredChatLocator(source) && pairedLocators.has(source))
                                    return null;
                                  const time = locatorTime(source);
                                  return (
                                    <div
                                      key={`${source.kind}-${index}`}
                                      className="flex flex-wrap items-center gap-2 text-xs"
                                    >
                                      <MatterSource kind={source.kind} />
                                      {time ? (
                                        <MatterTime value={time} />
                                      ) : (
                                        <span>{localize('com_ui_matter_date_unavailable')}</span>
                                      )}
                                      {isStoredChatLocator(source) && (
                                        <p className="basis-full text-xs">
                                          {localize('com_ui_matter_source_open_unavailable')}
                                        </p>
                                      )}
                                    </div>
                                  );
                                })}
                                {!!sourceLocators.length && (
                                  <p>
                                    {localize('com_ui_matter_source_references_recorded', {
                                      count: sourceLocators.length,
                                    })}
                                  </p>
                                )}
                                {event.evidence?.map((evidence) => (
                                  <div
                                    key={evidence.id}
                                    className="flex flex-wrap items-center gap-2"
                                  >
                                    <Button
                                      type="button"
                                      variant="outline"
                                      disabled={evidence.state !== 'available' || !openEvidence}
                                      onClick={() => openEvidence?.(evidence.id)}
                                    >
                                      {evidence.label}
                                    </Button>
                                    {(evidence.state !== 'available' || !openEvidence) && (
                                      <span className="text-xs">
                                        {localize(
                                          evidence.state === 'pending'
                                            ? 'com_ui_matter_evidence_pending'
                                            : 'com_ui_matter_evidence_unavailable',
                                        )}
                                      </span>
                                    )}
                                  </div>
                                ))}
                                {!!sourceLocators.length &&
                                  !event.evidence?.length &&
                                  event.sourceEvidence === undefined && (
                                    <p className="text-xs">
                                      {localize('com_ui_matter_source_open_unavailable')}
                                    </p>
                                  )}
                              </div>
                            </details>
                          ) : (
                            <p className="text-text-secondary flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs">
                              <span>{localize(recordedTimeLabel(event.type))}</span>
                              <MatterTime value={event.occurredAt} />
                            </p>
                          )}
                          <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 text-sm">
                            <MatterSource
                              kind={
                                firstSource?.locator?.kind ??
                                (firstSource
                                  ? 'riverchat_message'
                                  : (event.sourceKinds?.[0] ?? 'unknown'))
                              }
                              compact
                            />
                            <h4 className="text-text-primary min-w-0 font-medium">
                              {firstSource?.source.status === 'available' ? (
                                <>
                                  <span className="sr-only">
                                    {localize('com_ui_matter_original_message')}:{' '}
                                  </span>
                                  <span className="line-clamp-2 break-words whitespace-pre-wrap">
                                    {firstSource.source.sourceText ||
                                      localize('com_ui_matter_source_no_text')}
                                  </span>
                                </>
                              ) : (
                                localize(
                                  event.type === 'matter_created'
                                    ? 'com_ui_matter_created_event'
                                    : 'com_ui_matter_observation_event',
                                )
                              )}
                            </h4>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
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

function MatterTime({ value }: { value: string }) {
  const localize = useLocalize();
  if (!Number.isFinite(Date.parse(value)))
    return <span>{localize('com_ui_matter_date_unavailable')}</span>;
  return (
    <time dateTime={value} title={value}>
      {formatDisplayDateTime(new Date(value), { dateStyle: 'medium', timeStyle: 'short' })}
    </time>
  );
}

function MatterSource({ kind, compact = false }: { kind: string; compact?: boolean }) {
  const localize = useLocalize();
  const source = {
    riverchat_message: {
      Icon: MessageSquare,
      label: compact ? 'com_ui_matter_source_chat' : 'com_ui_matter_source_conversation',
    },
    email_message: { Icon: Mail, label: 'com_ui_matter_source_email' },
    whatsapp_message: { Icon: MessageSquare, label: 'com_ui_matter_source_whatsapp' },
    diary_entry: { Icon: ClipboardList, label: 'com_ui_matter_source_diary' },
    action_log: { Icon: ClipboardList, label: 'com_ui_matter_source_action' },
    filex_object: { Icon: FileText, label: 'com_ui_matter_source_file' },
  } as const;
  if (!Object.hasOwn(source, kind))
    return <span>{localize('com_ui_matter_source_unavailable')}</span>;
  const { Icon, label } = source[kind as keyof typeof source];
  return (
    <span className="inline-flex items-center gap-1.5">
      <Icon aria-hidden="true" className="h-3.5 w-3.5" />
      {localize(label)}
    </span>
  );
}

function isStoredChatLocator(
  locator: MatterSourceLocator,
): locator is Extract<MatterSourceLocator, { conversationId: string }> {
  return locator.kind === 'riverchat_message' && 'conversationId' in locator;
}

function sourceEvidenceKey(source: MatterSourceEvidence, index: number): string {
  if (source.status === 'unavailable') return `unavailable-${index}`;
  const { conversationId, sourceMessageId, responseMessageId } = source.conversationTarget;
  return JSON.stringify([conversationId, sourceMessageId, responseMessageId]);
}

function locatorTime(locator: MatterSourceLocator): string | undefined {
  if ('sourceCreatedAt' in locator && typeof locator.sourceCreatedAt === 'string') {
    return locator.sourceCreatedAt;
  }
  if ('occurredAt' in locator && typeof locator.occurredAt === 'string') {
    return locator.occurredAt;
  }
  return undefined;
}

function recordedTimeLabel(type: 'matter_created' | 'observation_recorded') {
  return type === 'matter_created' ? 'com_ui_matter_created_date' : 'com_ui_matter_recorded_date';
}

function matterStatusLabel(status: string) {
  if (status === 'open') return 'com_ui_matter_status_open';
  if (status === 'closed') return 'com_ui_matter_status_closed';
  return 'com_ui_matter_status_unavailable';
}
