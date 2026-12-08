import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Constants, dataService, MutationKeys, QueryKeys } from 'librechat-data-provider';
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  ChevronRight,
  Clock,
  House,
  KeyRound,
  RotateCw,
  Settings,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  Button,
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from '@librechat/client';
import type { BrowserPasswordCredentialSummary } from 'librechat-data-provider';
import type { BrowserViewerIndicatorStatus } from './state';
import type { TranslationKeys } from '~/hooks/useLocalize';
import type { PasswordDraftRequest } from './Passwords';
import type { BrowserIdentityScope } from './scope';
import {
  createBrowserRunStatusQueryKey,
  hasTrustedBrowserIdentity,
  isBrowserIdentityCurrent,
} from './scope';
import { getResponseErrorCode, getResponseStatus } from '~/utils/errors';
import { getBrowserIndicatorDotClass } from './indicator';
import { PasswordsPanel } from './Passwords';
import { useLocalize } from '~/hooks';
import cn from '~/utils/cn';

type ViewerAccess = {
  viewerToken: string;
  sessionId: string;
  expiresAt: string;
  accessMode: 'read_only' | 'interactive';
};
type PanelStatus = 'idle' | 'loading' | 'connecting' | 'connected' | 'error' | 'ended';
type ControlStatus = 'waiting' | 'assistant' | 'working' | 'needs_user' | 'human' | 'requesting';
type MenuPage = 'menu' | 'bookmarks' | 'history' | 'passwords' | 'settings';
type SavedBookmark = { url: string; title: string };
type DisplayBookmark = SavedBookmark & {
  credential?: BrowserPasswordCredentialSummary;
  credentialOnly: boolean;
};
const statusCopyKeys: Record<PanelStatus, TranslationKeys> = {
  idle: 'com_ui_browser_viewer_idle',
  loading: 'com_ui_browser_viewer_loading',
  connecting: 'com_ui_browser_viewer_connecting',
  connected: 'com_ui_browser_viewer_connected',
  error: 'com_ui_browser_viewer_error',
  ended: 'com_ui_browser_viewer_session_ended',
};
const controlCopyKeys: Record<ControlStatus, TranslationKeys> = {
  waiting: 'com_ui_browser_viewer_control_waiting',
  assistant: 'com_ui_browser_viewer_control_assistant',
  working: 'com_ui_browser_viewer_control_working',
  needs_user: 'com_ui_browser_viewer_control_needs_user',
  human: 'com_ui_browser_viewer_control_human',
  requesting: 'com_ui_browser_viewer_control_requesting',
};

function isViewerAccess(value: ViewerAccess): boolean {
  const expiresAt = Date.parse(value.expiresAt);
  return (
    /^[A-Za-z0-9_-]{43}$/.test(value.viewerToken) &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.sessionId) &&
    (value.accessMode === 'read_only' || value.accessMode === 'interactive') &&
    Number.isFinite(expiresAt) &&
    expiresAt > Date.now() &&
    expiresAt <= Date.now() + 15 * 60_000
  );
}

function browserAddress(input: string): string {
  const text = input.trim();
  if (!text) throw new Error('empty');
  if (
    /^[a-z][a-z0-9+.-]*:/i.test(text) &&
    !/^https?:\/\//i.test(text) &&
    !/^[^/:\s]+:\d+(?:[/?#]|$)/.test(text)
  ) {
    throw new Error('invalid scheme');
  }
  if (
    !/\s/.test(text) &&
    (/^https?:\/\//i.test(text) ||
      /^[^/\s]+\.[^/\s]+/.test(text) ||
      /^localhost(?::\d+)?(?:[/?#]|$)/i.test(text))
  ) {
    const parsed = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
      throw new Error('invalid address');
    return parsed.href;
  }
  throw new Error('invalid address');
}

function browserNavigation(input: string): string {
  const text = input.trim();
  if (!text) throw new Error('empty');
  if (
    /^[a-z][a-z0-9+.-]*:/i.test(text) ||
    (!/\s/.test(text) &&
      (/^[^/\s]+\.[^/\s]+/.test(text) || /^localhost(?::\d+)?(?:[/?#]|$)/i.test(text)))
  ) {
    return browserAddress(text);
  }
  const search = new URL('https://duckduckgo.com/');
  search.searchParams.set('q', text);
  return search.href;
}

function browserOrigin(input: string): string | null {
  try {
    return new URL(browserAddress(input)).origin;
  } catch {
    return null;
  }
}

function passwordSiteInput(input: string): string {
  return browserOrigin(input)?.replace(/^https:\/\//i, '') ?? input;
}

export function BrowserViewerPanel({
  conversationId,
  browserRunId,
  initialNavigationFailed,
  userId,
  createdAt,
  onClose,
  onEndSession,
  onStartBrowser,
  onStartNewBrowser = onStartBrowser,
  onStartNewBrowserForUnconfirmedRun,
  onReconnectBrowserSession,
  startOnOpen = false,
  onStartIntentConsumed,
  onStatusChange,
  openFailed = false,
  authSessionScope = '',
  identityScope,
  hasUnconfirmedRuns = false,
  onReplyToAssistant,
}: {
  conversationId: string;
  browserRunId?: string;
  initialNavigationFailed?: boolean;
  userId?: string;
  createdAt: number | null;
  onClose: () => void;
  onEndSession?: () => Promise<void>;
  onStartBrowser: (url: string) => boolean | Promise<boolean>;
  onStartNewBrowser?: (url: string) => boolean | Promise<boolean>;
  onStartNewBrowserForUnconfirmedRun?: (
    url: string,
    previousRunId: string,
  ) => boolean | Promise<boolean>;
  onReconnectBrowserSession?: (url: string) => boolean | Promise<boolean>;
  startOnOpen?: boolean;
  onStartIntentConsumed?: () => void;
  onStatusChange?: (status: BrowserViewerIndicatorStatus) => void;
  openFailed?: boolean;
  authSessionScope?: string;
  identityScope: BrowserIdentityScope;
  hasUnconfirmedRuns?: boolean;
  onReplyToAssistant: (message: string) => boolean;
}) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const identityIsTrusted = hasTrustedBrowserIdentity(identityScope);
  const isIdentityCurrent = useCallback(
    () => isBrowserIdentityCurrent(identityScope),
    [identityScope],
  );
  const runStatusQueryKey = useMemo(
    () => createBrowserRunStatusQueryKey(userId, authSessionScope, conversationId),
    [authSessionScope, conversationId, userId],
  );
  // A UI-owned browser outlives individual chat generations.
  const viewerCreatedAt = browserRunId ? null : createdAt;
  const viewerScopeKey = useMemo(
    () => JSON.stringify([userId, authSessionScope, conversationId, browserRunId, viewerCreatedAt]),
    [userId, authSessionScope, conversationId, browserRunId, viewerCreatedAt],
  );
  const currentViewerScope = useRef(viewerScopeKey);
  useLayoutEffect(() => {
    currentViewerScope.current = viewerScopeKey;
  }, [viewerScopeKey]);
  const frame = useRef<HTMLIFrameElement>(null);
  const [status, setStatus] = useState<PanelStatus>('loading');
  const [controlStatus, setControlStatus] = useState<ControlStatus>('waiting');
  const lastConfirmedControlStatus = useRef<Exclude<ControlStatus, 'requesting'>>('waiting');
  const [needsUserMessage, setNeedsUserMessage] = useState('');
  const [url, setUrl] = useState('https://duckduckgo.com/');
  const [pageUrl, setPageUrl] = useState('');
  const [reply, setReply] = useState('');
  const [formError, setFormError] = useState('');
  const [retry, setRetry] = useState(0);
  const retryContext = useRef({ active: true });
  useLayoutEffect(() => {
    const context = { active: true };
    retryContext.current = context;
    return () => {
      context.active = false;
    };
  }, [viewerScopeKey]);
  const starting = useRef(false);
  const closeRequested = useRef(false);
  const lifecycleRevision = useRef(0);
  const viewerAccessDeniedRef = useRef<string>();
  const [startInFlight, setStartInFlight] = useState(false);
  const [queuedUrl, setQueuedUrl] = useState<string>();
  const autoStarted = useRef(false);
  const closeInFlight = useRef(false);
  const closeContext = useRef<{ active: boolean }>();
  const previousBrowserRunId = useRef(browserRunId);
  const startNewRunOnRetry = useRef(false);
  const startNewRunAfterInitialOpen = useRef(false);
  const startOnOpenRef = useRef(startOnOpen);
  startOnOpenRef.current = startOnOpen;
  const startRef = useRef(onStartBrowser);
  startRef.current = onStartBrowser;
  const startNewRef = useRef(onStartNewBrowser);
  startNewRef.current = onStartNewBrowser;
  const requestStart = useCallback(
    async (
      operation: () => boolean | Promise<boolean>,
      options: { allowViewerAccessDenied?: boolean; requireIdleStatus?: boolean } = {},
    ) => {
      if (!isIdentityCurrent()) return false;
      const allowViewerAccessDenied = options.allowViewerAccessDenied === true;
      const requireIdleStatus = options.requireIdleStatus === true;
      const revision = lifecycleRevision.current;
      await queryClient.cancelQueries({ queryKey: runStatusQueryKey, exact: true });
      if (
        !isIdentityCurrent() ||
        closeRequested.current ||
        (!allowViewerAccessDenied && viewerAccessDeniedRef.current === viewerScopeKey) ||
        (requireIdleStatus &&
          queryClient.getQueryData<Awaited<ReturnType<typeof dataService.getBrowserRunStatus>>>(
            runStatusQueryKey,
          )?.status !== 'idle')
      )
        return false;
      const initiallyEnded =
        queryClient.getQueryData<Awaited<ReturnType<typeof dataService.getBrowserRunStatus>>>(
          runStatusQueryKey,
        )?.status === 'ended';
      const opened = await operation();
      if (
        !isIdentityCurrent() ||
        !opened ||
        closeRequested.current ||
        (!allowViewerAccessDenied && viewerAccessDeniedRef.current === viewerScopeKey) ||
        (requireIdleStatus &&
          queryClient.getQueryData<Awaited<ReturnType<typeof dataService.getBrowserRunStatus>>>(
            runStatusQueryKey,
          )?.status !== 'idle') ||
        lifecycleRevision.current !== revision
      )
        return false;
      if (
        !initiallyEnded &&
        queryClient.getQueryData<Awaited<ReturnType<typeof dataService.getBrowserRunStatus>>>(
          runStatusQueryKey,
        )?.status === 'ended'
      )
        return false;
      queryClient.setQueryData(runStatusQueryKey, { status: 'session-open' });
      return true;
    },
    [isIdentityCurrent, queryClient, runStatusQueryKey, viewerScopeKey],
  );
  const startRequestedBrowser = useCallback(
    (options: { mode?: 'new' | 'current'; reconnectAfterStart?: boolean } = {}) => {
      if (!isIdentityCurrent() || starting.current || closeInFlight.current) return;
      starting.current = true;
      setStartInFlight(true);
      setStatus('loading');
      void Promise.resolve()
        .then(() =>
          requestStart(() =>
            options.mode === 'new'
              ? startNewRef.current('https://duckduckgo.com/')
              : startRef.current('https://duckduckgo.com/'),
          ),
        )
        .then((ok) => {
          if (!isIdentityCurrent()) return;
          if (closeRequested.current) return;
          if (!ok) {
            setStatus('error');
          } else {
            autoStarted.current = true;
            if (options.reconnectAfterStart) setRetry((value) => value + 1);
          }
        })
        .catch(() => {
          if (isIdentityCurrent()) setStatus('error');
        })
        .finally(() => {
          if (!isIdentityCurrent()) return;
          starting.current = false;
          setStartInFlight(false);
        });
    },
    [isIdentityCurrent, requestStart],
  );
  const access = useRef<ViewerAccess>();
  const connectViewer = useRef<() => void>(() => undefined);
  const controlTimeout = useRef<number>();
  const pendingControl = useRef<{ action: 'takeover' | 'return-control'; requestId: string }>();
  const [controlError, setControlError] = useState(false);
  const [streamDisconnected, setStreamDisconnected] = useState(false);
  const [streamPaused, setStreamPaused] = useState(false);
  const [accessDenial, setAccessDenial] = useState<{
    scopeKey: string;
    reason: 'forbidden' | 'revoked';
  }>();
  const denialReason = accessDenial?.scopeKey === viewerScopeKey ? accessDenial.reason : undefined;
  const viewerAccessDenied = denialReason != null;
  const [viewportCaptureError, setViewportCaptureError] = useState(false);
  const viewportCaptureErrorSessionId = useRef<string>();
  const viewportStateAt = useRef<{ sessionId: string; at: number }>();
  const [ending, setEnding] = useState(false);
  const [endError, setEndError] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [confirmReconnect, setConfirmReconnect] = useState(false);
  const [endedNoticeOpen, setEndedNoticeOpen] = useState(false);
  const [menuPage, setMenuPage] = useState<MenuPage | null>(null);
  const [bookmarks, setBookmarks] = useState<SavedBookmark[]>([]);
  const [passwordDraftRequest, setPasswordDraftRequest] = useState<PasswordDraftRequest>();
  const passwordDraftSequence = useRef(0);
  const [bookmarkStatus, setBookmarkStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>(
    'idle',
  );
  const bookmarkRequest = useRef<string>();
  const bookmarkTimeout = useRef<number>();
  const bookmarkKey = userId ? `leaf-browser-bookmarks:${userId}` : undefined;
  const isBookmarked = bookmarks.some((bookmark) => bookmark.url === pageUrl);
  const reconnectBrowserSession = useCallback(async () => {
    if (
      !isIdentityCurrent() ||
      !onReconnectBrowserSession ||
      starting.current ||
      closeInFlight.current ||
      ending
    )
      return;
    const context = retryContext.current;
    let target: string;
    try {
      target = browserNavigation(pageUrl || url);
    } catch {
      setFormError(localize('com_ui_browser_viewer_invalid_url'));
      return;
    }
    starting.current = true;
    closeInFlight.current = true;
    closeRequested.current = false;
    setStartInFlight(true);
    setEnding(true);
    setStatus('loading');
    setFormError('');
    setEndError(false);
    try {
      const reconnected = await requestStart(() => onReconnectBrowserSession(target), {
        allowViewerAccessDenied: true,
      });
      if (!context.active || !isIdentityCurrent()) return;
      if (!reconnected) {
        closeRequested.current = true;
        setStatus('error');
        setFormError(localize('com_ui_browser_reconnect_error'));
        return;
      }
      setUrl(target);
      setPageUrl('');
      setStreamDisconnected(false);
      setStreamPaused(false);
      setViewportCaptureError(false);
    } catch {
      if (context.active && isIdentityCurrent()) {
        closeRequested.current = true;
        setStatus('error');
        setFormError(localize('com_ui_browser_reconnect_error'));
      }
    } finally {
      if (context.active && isIdentityCurrent()) {
        starting.current = false;
        closeInFlight.current = false;
        setStartInFlight(false);
        setEnding(false);
      }
    }
  }, [ending, isIdentityCurrent, localize, onReconnectBrowserSession, pageUrl, requestStart, url]);
  useEffect(() => {
    setBookmarks([]);
    if (!bookmarkKey) return;
    try {
      const raw = localStorage.getItem(bookmarkKey);
      const entries: unknown = raw ? JSON.parse(raw) : [];
      if (
        !Array.isArray(entries) ||
        !entries.every(
          (entry) =>
            entry &&
            typeof entry.url === 'string' &&
            typeof entry.title === 'string' &&
            browserAddress(entry.url) === entry.url,
        )
      )
        throw new Error('invalid bookmarks');
      setBookmarks(entries);
    } catch {
      setBookmarkStatus('error');
    }
  }, [bookmarkKey]);
  const config = useQuery({
    queryKey: [QueryKeys.browserViewer, conversationId],
    queryFn: ({ signal }) => dataService.getBrowserViewerConfig(conversationId, signal),
    retry: false,
  });
  const configErrorCode = getResponseErrorCode(config.error);
  const configErrorStatus = getResponseStatus(config.error);
  const projectBrowserDisabled = configErrorCode === 'BROWSER_PROJECT_DISABLED';
  const configAccessDenied =
    viewerAccessDenied || (configErrorStatus === 403 && !projectBrowserDisabled);
  const serverRunStatus = useQuery({
    queryKey: runStatusQueryKey,
    queryFn: ({ signal }) => dataService.getBrowserRunStatus(conversationId, signal),
    enabled: identityIsTrusted && !!userId && conversationId !== Constants.NEW_CONVO && !ending,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
    staleTime: 0,
  });
  const runStatusScopeKey = JSON.stringify([userId, authSessionScope, conversationId]);
  const runStatusUpdateCount = queryClient.getQueryState(runStatusQueryKey)?.dataUpdateCount ?? 0;
  const runStatusScopeBaseline = useRef({
    key: runStatusScopeKey,
    updateCount: runStatusUpdateCount,
  });
  if (runStatusScopeBaseline.current.key !== runStatusScopeKey) {
    runStatusScopeBaseline.current = { key: runStatusScopeKey, updateCount: runStatusUpdateCount };
  }
  const hasCurrentScopeStatus =
    serverRunStatus.isSuccess &&
    !serverRunStatus.isFetching &&
    runStatusUpdateCount > runStatusScopeBaseline.current.updateCount;
  const browserPasswordsQuery = useQuery({
    queryKey: [QueryKeys.browserPasswords, userId, conversationId],
    queryFn: ({ signal }) => dataService.getBrowserPasswords(conversationId, signal),
    enabled: !!userId,
    retry: false,
    staleTime: 0,
    cacheTime: 0,
  });
  const browserPasswordEntries = useMemo(
    () => browserPasswordsQuery.data?.entries ?? [],
    [browserPasswordsQuery.data?.entries],
  );
  const displayBookmarks = useMemo<DisplayBookmark[]>(() => {
    const entriesByOrigin = new Map(
      browserPasswordEntries.map((entry) => [entry.origin, entry] as const),
    );
    const bookmarkedOrigins = new Set<string>();
    const manual = bookmarks.map((bookmark) => {
      const origin = browserOrigin(bookmark.url);
      if (origin) bookmarkedOrigins.add(origin);
      return {
        ...bookmark,
        credential: origin ? entriesByOrigin.get(origin) : undefined,
        credentialOnly: false,
      };
    });
    const savedCredentials = browserPasswordEntries
      .filter((entry) => !bookmarkedOrigins.has(entry.origin))
      .map((entry) => ({
        url: entry.origin,
        title: entry.hostname,
        credential: entry,
        credentialOnly: true,
      }));
    return [...manual, ...savedCredentials];
  }, [bookmarks, browserPasswordEntries]);
  const exchange = useMutation({
    mutationKey: [MutationKeys.browserViewer],
    mutationFn: ({
      signal,
      runId,
      createdAt,
    }: {
      signal: AbortSignal;
      runId?: string;
      createdAt: number | null;
    }) =>
      dataService.exchangeBrowserViewer(
        runId
          ? { browserRunId: runId }
          : { streamId: conversationId, expectedCreatedAt: createdAt!, conversationId },
        signal,
      ),
  });
  const exchangeRef = useRef(exchange.mutateAsync);
  useEffect(() => {
    exchangeRef.current = exchange.mutateAsync;
  }, [exchange.mutateAsync]);
  const viewer = useMemo(() => {
    const configured = config.data?.viewerUrl;
    if (!configured) return undefined;
    try {
      const url = new URL(configured);
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.pathname !== '/viewer' ||
        url.search ||
        url.hash
      ) {
        return undefined;
      }
      return { href: url.href, origin: url.origin };
    } catch {
      return undefined;
    }
  }, [config.data?.viewerUrl]);

  useLayoutEffect(() => {
    starting.current = false;
    closeInFlight.current = false;
    closeRequested.current = false;
    setStartInFlight(false);
    setEnding(false);
    if (closeContext.current && !closeContext.current.active) {
      closeContext.current = undefined;
      closeInFlight.current = false;
      setEnding(false);
    }
    if (!closeInFlight.current) closeRequested.current = false;
    setEndError(false);
    setConfirmEnd(false);
    setConfirmReconnect(false);
    setEndedNoticeOpen(false);
  }, [viewerScopeKey]);

  useEffect(() => {
    viewportCaptureErrorSessionId.current = undefined;
    viewportStateAt.current = undefined;
    setViewportCaptureError(false);
  }, [conversationId, browserRunId, viewerCreatedAt]);

  useEffect(() => {
    access.current = undefined;
    pendingControl.current = undefined;
    setControlError(false);
    setStreamDisconnected(false);
    setStreamPaused(false);
    setControlStatus('waiting');
    lastConfirmedControlStatus.current = 'waiting';
    if (!identityIsTrusted || !isIdentityCurrent()) {
      setStatus('error');
      return;
    }
    if (config.isLoading) {
      setStatus('loading');
      return;
    }
    if (config.isError) {
      setStatus('error');
      return;
    }
    if (viewerAccessDenied) {
      setStatus('error');
      return;
    }
    if (viewerCreatedAt == null && !browserRunId) {
      setStatus('idle');
      return;
    }
    if (!viewer) {
      setStatus('error');
      return;
    }
    const controller = new AbortController();
    let finished = false;
    let exchanging = false;
    let retryTimer: number | undefined;
    let connectionTimeout: number | undefined;
    setStatus('loading');

    const fail = (nextStatus: 'error' | 'ended' = 'error') => {
      if (finished || !isIdentityCurrent()) return;
      finished = true;
      controller.abort();
      window.clearTimeout(connectionTimeout);
      access.current = undefined;
      pendingControl.current = undefined;
      window.clearTimeout(controlTimeout.current);
      lastConfirmedControlStatus.current = 'waiting';
      setControlStatus('waiting');
      setStreamDisconnected(true);
      setStreamPaused(false);
      setStatus(nextStatus);
      if (nextStatus === 'ended' && !closeRequested.current) {
        lifecycleRevision.current += 1;
        void queryClient.cancelQueries({ queryKey: runStatusQueryKey, exact: true });
        queryClient.setQueryData(runStatusQueryKey, { status: 'ended' });
      }
      if (
        nextStatus === 'ended' &&
        !closeRequested.current &&
        !startOnOpenRef.current &&
        !startNewRunAfterInitialOpen.current
      )
        setEndedNoticeOpen(true);
    };
    const denyAccess = (reason: 'forbidden' | 'revoked') => {
      if (
        finished ||
        controller.signal.aborted ||
        currentViewerScope.current !== viewerScopeKey ||
        !isIdentityCurrent()
      )
        return;
      viewerAccessDeniedRef.current = viewerScopeKey;
      lifecycleRevision.current += 1;
      setAccessDenial({ scopeKey: viewerScopeKey, reason });
      setMenuPage(null);
      fail();
    };
    const ensureConnectionTimeout = () => {
      if (connectionTimeout !== undefined) return;
      connectionTimeout = window.setTimeout(() => fail(), 30_000);
    };
    const connect = () => {
      if (finished || !isIdentityCurrent()) return;
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
      if (access.current) {
        frame.current?.contentWindow?.postMessage(
          { type: 'leaf-browser-viewer:connect', ...access.current },
          viewer.origin,
        );
        return;
      }
      if (exchanging) return;
      exchanging = true;
      setStatus('connecting');
      void exchangeRef
        .current({ signal: controller.signal, runId: browserRunId, createdAt: viewerCreatedAt })
        .then(async (value) => {
          if (
            finished ||
            controller.signal.aborted ||
            !isIdentityCurrent() ||
            !isViewerAccess(value)
          )
            return fail();
          access.current = value;
          if (viewportCaptureErrorSessionId.current !== value.sessionId) {
            viewportCaptureErrorSessionId.current = undefined;
            setViewportCaptureError(false);
          }
          await queryClient.cancelQueries({ queryKey: runStatusQueryKey, exact: true });
          if (finished || controller.signal.aborted || !isIdentityCurrent()) return;
          if (
            queryClient.getQueryData<Awaited<ReturnType<typeof dataService.getBrowserRunStatus>>>(
              runStatusQueryKey,
            )?.status === 'ended'
          ) {
            return fail('ended');
          }
          queryClient.setQueryData(runStatusQueryKey, { status: 'session-open' });
          frame.current?.contentWindow?.postMessage(
            { type: 'leaf-browser-viewer:connect', ...value },
            viewer.origin,
          );
        })
        .catch((error: unknown) => {
          if (!isIdentityCurrent()) return;
          const response = (error as { response?: { status?: number; data?: { code?: string } } })
            ?.response;
          if (response?.status === 409 && response.data?.code === 'BROWSER_SESSION_PENDING') {
            exchanging = false;
            if (!finished) retryTimer = window.setTimeout(connect, 1000);
            return;
          }
          if (response?.status === 403 && response.data?.code === 'BROWSER_VIEWER_FORBIDDEN') {
            denyAccess('forbidden');
            return;
          }
          if (response?.status === 403 && response.data?.code === 'BROWSER_ACCESS_REVOKED') {
            denyAccess('revoked');
            return;
          }
          if (response?.status === 410 && response.data?.code === 'BROWSER_SESSION_ENDED') {
            fail('ended');
            return;
          }
          fail();
        });
    };
    connectViewer.current = connect;
    ensureConnectionTimeout();
    const onMessage = (event: MessageEvent) => {
      if (!isIdentityCurrent()) return;
      if (event.origin !== viewer.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'leaf-browser-viewer:ready') {
        connect();
      } else if (
        access.current &&
        event.data?.sessionId === access.current.sessionId &&
        event.data.type === 'leaf-browser-viewer:access-revoked' &&
        event.data.code === 'BROWSER_ACCESS_REVOKED'
      ) {
        denyAccess('revoked');
      } else if (
        access.current &&
        event.data?.sessionId === access.current.sessionId &&
        event.data.type === 'leaf-browser-viewer:credential-required'
      ) {
        setStatus('connecting');
        ensureConnectionTimeout();
        access.current = undefined;
        exchanging = false;
        connect();
      } else if (
        access.current &&
        event.data?.sessionId === access.current.sessionId &&
        event.data.type === 'leaf-browser-viewer:stream-failed'
      ) {
        fail();
        setStatus('error');
      } else if (
        access.current &&
        event.data?.sessionId === access.current.sessionId &&
        event.data.type === 'leaf-browser-viewer:ended'
      ) {
        fail('ended');
      } else if (
        event.data?.type === 'leaf-browser-viewer:connected' &&
        access.current &&
        event.data.sessionId === access.current.sessionId
      ) {
        window.clearTimeout(connectionTimeout);
        connectionTimeout = undefined;
        startNewRunOnRetry.current = false;
        startNewRunAfterInitialOpen.current = false;
        setStreamDisconnected(false);
        setStreamPaused(false);
        setStatus('connected');
      } else if (
        event.data?.type === 'leaf-browser-viewer:stream-paused' &&
        access.current &&
        event.data.sessionId === access.current.sessionId
      ) {
        setStreamPaused(true);
        setStreamDisconnected(true);
        setStatus('connected');
      } else if (
        event.data?.type === 'leaf-browser-viewer:status' &&
        access.current &&
        event.data.sessionId === access.current.sessionId &&
        ['assistant', 'working', 'waiting', 'needs_user', 'human'].includes(event.data.status)
      ) {
        const nextStatus = event.data.status as Exclude<ControlStatus, 'requesting'>;
        lastConfirmedControlStatus.current = nextStatus;
        if (!pendingControl.current) setControlStatus(nextStatus);
        setNeedsUserMessage(
          nextStatus === 'needs_user' &&
            typeof event.data.message === 'string' &&
            event.data.message.length <= 500
            ? event.data.message
            : '',
        );
      } else if (
        event.data?.type === 'leaf-browser-viewer:viewport-state' &&
        access.current &&
        event.data.sessionId === access.current.sessionId &&
        typeof event.data.at === 'string' &&
        Number.isFinite(Date.parse(event.data.at))
      ) {
        const eventAt = Date.parse(event.data.at);
        const previousViewportEvent = viewportStateAt.current;
        if (
          previousViewportEvent?.sessionId === access.current.sessionId &&
          eventAt <= previousViewportEvent.at
        )
          return;
        viewportStateAt.current = { sessionId: access.current.sessionId, at: eventAt };
        if (event.data.state === 'live') {
          viewportCaptureErrorSessionId.current = undefined;
          setViewportCaptureError(false);
          setStreamDisconnected(false);
        } else if (
          event.data.state === 'error' &&
          event.data.error_code === 'BROWSER_VIEWPORT_CAPTURE_FAILED'
        ) {
          viewportCaptureErrorSessionId.current = access.current.sessionId;
          setViewportCaptureError(true);
          setStreamDisconnected(true);
        }
      } else if (
        access.current &&
        event.data?.sessionId === access.current.sessionId &&
        (event.data.type === 'leaf-browser-viewer:stream-disconnected' ||
          event.data.type === 'leaf-browser-viewer:stream-live')
      ) {
        const disconnected = event.data.type === 'leaf-browser-viewer:stream-disconnected';
        setStreamPaused(false);
        setStreamDisconnected(disconnected);
        if (disconnected) {
          setStatus('connecting');
        } else {
          setStatus('connected');
        }
      } else if (
        event.data?.type === 'leaf-browser-viewer:location' &&
        access.current &&
        event.data.sessionId === access.current.sessionId
      ) {
        try {
          const location = browserAddress(event.data.url);
          setUrl(location);
          setPageUrl(location);
          setFormError('');
          setEndError(false);
          setBookmarkStatus('idle');
        } catch {
          /* Ignore invalid remote locations. */
        }
      } else if (
        event.data?.type === 'leaf-browser-viewer:page-info-result' &&
        access.current &&
        bookmarkRequest.current &&
        event.data.sessionId === access.current.sessionId &&
        event.data.requestId === bookmarkRequest.current
      ) {
        bookmarkRequest.current = undefined;
        window.clearTimeout(bookmarkTimeout.current);
        try {
          if (
            !bookmarkKey ||
            event.data.error ||
            typeof event.data.url !== 'string' ||
            typeof event.data.title !== 'string' ||
            browserAddress(event.data.url) !== event.data.url
          )
            throw new Error('invalid page');
          const raw = localStorage.getItem(bookmarkKey);
          const existing: unknown = raw ? JSON.parse(raw) : [];
          if (
            !Array.isArray(existing) ||
            !existing.every(
              (entry) =>
                entry &&
                typeof entry.url === 'string' &&
                typeof entry.title === 'string' &&
                browserAddress(entry.url) === entry.url,
            )
          )
            throw new Error('invalid bookmarks');
          const next = [
            { url: event.data.url, title: event.data.title || event.data.url },
            ...existing.filter((entry) => entry.url !== event.data.url),
          ];
          localStorage.setItem(bookmarkKey, JSON.stringify(next));
          setPageUrl(event.data.url);
          setUrl(event.data.url);
          setBookmarks(next);
          setBookmarkStatus('saved');
        } catch {
          setBookmarkStatus('error');
        }
      } else if (
        event.data?.type === 'leaf-browser-viewer:control-result' &&
        access.current &&
        event.data.sessionId === access.current.sessionId &&
        (event.data.action === 'takeover' || event.data.action === 'return-control')
      ) {
        const pending = pendingControl.current;
        if (
          !pending ||
          pending.action !== event.data.action ||
          pending.requestId !== event.data.requestId
        )
          return;
        pendingControl.current = undefined;
        window.clearTimeout(controlTimeout.current);
        setControlError(!event.data.ok);
        if (event.data.action === 'takeover') {
          if (event.data.ok) {
            lastConfirmedControlStatus.current = 'human';
            setControlStatus('human');
          } else {
            const nextStatus =
              event.data.errorCode === 'CONTROL_STATUS_UNAVAILABLE'
                ? 'waiting'
                : lastConfirmedControlStatus.current;
            lastConfirmedControlStatus.current = nextStatus;
            setControlStatus(nextStatus);
          }
        } else if (event.data.ok) {
          lastConfirmedControlStatus.current = 'assistant';
          setControlStatus('assistant');
        } else {
          const nextStatus =
            event.data.errorCode === 'CONTROL_STATUS_UNAVAILABLE'
              ? 'waiting'
              : lastConfirmedControlStatus.current;
          lastConfirmedControlStatus.current = nextStatus;
          setControlStatus(nextStatus);
        }
      }
    };

    window.addEventListener('message', onMessage);
    // Retry must reconnect the existing frame, which will not fire another load event.
    if (retry > 0) connect();
    return () => {
      finished = true;
      controller.abort();
      window.clearTimeout(connectionTimeout);
      window.clearTimeout(retryTimer);
      window.clearTimeout(controlTimeout.current);
      window.clearTimeout(bookmarkTimeout.current);
      bookmarkRequest.current = undefined;
      window.removeEventListener('message', onMessage);
      connectViewer.current = () => undefined;
    };
  }, [
    config.isLoading,
    config.isError,
    isIdentityCurrent,
    identityIsTrusted,
    viewerAccessDenied,
    viewerScopeKey,
    browserRunId,
    conversationId,
    viewerCreatedAt,
    retry,
    viewer,
    bookmarkKey,
    queryClient,
    runStatusQueryKey,
  ]);

  const statusCopy = localize(statusCopyKeys[status]);
  const controlCopy = localize(controlCopyKeys[controlStatus]);
  let indicatorStatus: BrowserViewerIndicatorStatus = status;
  if (status === 'connected' && streamDisconnected) indicatorStatus = 'connecting';
  if (status === 'connected' && streamPaused) indicatorStatus = 'session-open';
  if (status === 'connected' && controlStatus === 'working' && !streamDisconnected)
    indicatorStatus = 'working';
  const serverLifecycle = serverRunStatus.data?.status;
  useEffect(() => {
    if (serverLifecycle === 'ended' && !closeInFlight.current) setEndError(false);
  }, [serverLifecycle, ending]);
  const sessionActionsBlocked = () =>
    !isIdentityCurrent() ||
    ending ||
    closeRequested.current ||
    closeInFlight.current ||
    serverLifecycle === 'ending' ||
    serverLifecycle === 'error';
  const canOpenNewBrowser =
    !!browserRunId &&
    !!userId &&
    status !== 'ended' &&
    hasCurrentScopeStatus &&
    serverLifecycle === 'idle' &&
    !sessionActionsBlocked() &&
    !startInFlight &&
    !!onStartNewBrowserForUnconfirmedRun;
  const browserNavigationBlocked =
    !!browserRunId &&
    serverLifecycle !== 'session-open' &&
    serverLifecycle !== 'ended' &&
    !canOpenNewBrowser;
  const frameBlocked =
    sessionActionsBlocked() ||
    streamDisconnected ||
    serverLifecycle === 'ended' ||
    status === 'ended';
  useLayoutEffect(() => {
    if (frame.current) frame.current.inert = frameBlocked;
  }, [frameBlocked, viewer?.href, viewerScopeKey]);
  let displayedControlCopy = controlCopy;
  if (serverLifecycle === 'ended' || status === 'ended')
    displayedControlCopy = localize('com_ui_browser_viewer_session_ended');
  else if (ending || serverLifecycle === 'ending')
    displayedControlCopy = localize('com_ui_browser_viewer_ending_session');
  else if (frameBlocked)
    displayedControlCopy = localize('com_ui_browser_viewer_controls_unavailable');
  if (
    serverLifecycle === 'session-open' &&
    ['idle', 'loading', 'connecting', 'session-open'].includes(indicatorStatus) &&
    !streamDisconnected
  ) {
    indicatorStatus = 'session-open';
  } else if (serverLifecycle === 'ending') {
    indicatorStatus = 'ending';
  } else if (serverLifecycle === 'error') {
    indicatorStatus = 'error';
  } else if (serverLifecycle === 'ended') {
    indicatorStatus = 'ended';
  }
  if (ending) indicatorStatus = 'ending';
  if (endError) indicatorStatus = 'error';
  if (viewportCaptureError && !ending && !endError && indicatorStatus !== 'ended')
    indicatorStatus = 'error';
  let indicatorCopy = statusCopy;
  if (indicatorStatus === 'working') {
    indicatorCopy = localize(controlCopyKeys.working);
  } else if (indicatorStatus === 'ending') {
    indicatorCopy = localize('com_ui_browser_viewer_ending_session');
  } else if (indicatorStatus === 'session-open') {
    indicatorCopy = localize('com_ui_browser_viewer_session_open');
  } else if (indicatorStatus === 'error') {
    indicatorCopy = localize(
      streamDisconnected ? 'com_ui_browser_viewer_connection_error' : 'com_ui_browser_viewer_error',
    );
  } else if (indicatorStatus === 'ended') {
    indicatorCopy = localize('com_ui_browser_viewer_session_ended');
  } else if (status === 'connecting' && streamDisconnected) {
    indicatorCopy = localize('com_ui_browser_viewer_reconnecting');
  } else {
    indicatorCopy = localize(statusCopyKeys[indicatorStatus]);
  }
  if (projectBrowserDisabled) indicatorCopy = localize('com_ui_browser_project_disabled');
  else if (denialReason === 'revoked') indicatorCopy = localize('com_ui_browser_access_revoked');
  else if (configAccessDenied) indicatorCopy = localize('com_ui_browser_access_denied');
  else if (endError) indicatorCopy = localize('com_ui_browser_viewer_end_error');
  else if (viewportCaptureError && indicatorStatus === 'error')
    indicatorCopy = localize('com_ui_browser_viewer_capture_error');

  let statusDetail = statusCopy;
  if (indicatorStatus === 'ended') statusDetail = indicatorCopy;
  else if (denialReason === 'revoked') statusDetail = localize('com_ui_browser_access_revoked');
  else if (viewerAccessDenied) statusDetail = localize('com_ui_browser_access_denied');
  else if (config.isError) {
    if (projectBrowserDisabled) statusDetail = localize('com_ui_browser_project_disabled');
    else if (configAccessDenied) statusDetail = localize('com_ui_browser_access_denied');
    else statusDetail = localize('com_ui_browser_viewer_config_error');
  } else if (viewportCaptureError) statusDetail = localize('com_ui_browser_viewer_capture_error');
  else if (streamPaused && status === 'connected')
    statusDetail = localize('com_ui_browser_viewer_stream_paused');
  else if (status === 'connecting' && streamDisconnected)
    statusDetail = localize('com_ui_browser_viewer_reconnecting');
  else if (streamDisconnected && status === 'error')
    statusDetail = localize('com_ui_browser_viewer_connection_error');

  let dialogTitle = localize('com_ui_browser_ended_title');
  let dialogDescription = localize('com_ui_browser_ended_description');
  if (confirmEnd) {
    dialogTitle = localize('com_ui_browser_close_confirm_title');
    dialogDescription = localize('com_ui_browser_close_confirm_description');
  } else if (confirmReconnect) {
    dialogTitle = localize('com_ui_browser_reconnect_title');
    dialogDescription = localize('com_ui_browser_reconnect_description');
  }
  const indicatorDotClass = getBrowserIndicatorDotClass(indicatorStatus);

  useEffect(() => {
    if (serverLifecycle !== 'ended' || status === 'ended' || startInFlight || ending) return;
    access.current = undefined;
    pendingControl.current = undefined;
    window.clearTimeout(controlTimeout.current);
    lastConfirmedControlStatus.current = 'waiting';
    setControlStatus('waiting');
    setStreamDisconnected(true);
    setStatus('ended');
    if (!closeRequested.current && !startOnOpenRef.current && !startNewRunAfterInitialOpen.current)
      setEndedNoticeOpen(true);
  }, [serverLifecycle, status, startInFlight, ending]);

  useLayoutEffect(() => {
    onStatusChange?.(indicatorStatus);
  }, [indicatorStatus, onStatusChange]);

  useEffect(() => {
    if (previousBrowserRunId.current && !browserRunId) autoStarted.current = false;
    previousBrowserRunId.current = browserRunId;
  }, [browserRunId]);

  useEffect(() => {
    if (config.isError || viewerAccessDenied) return;
    if (!startOnOpen) autoStarted.current = false;
    if (
      ending ||
      closeInFlight.current ||
      serverLifecycle === 'ending' ||
      serverLifecycle === 'error'
    )
      return;
    if (closeRequested.current) {
      if (!startOnOpen || serverLifecycle !== 'ended') return;
      closeRequested.current = false;
    }
    if (status === 'ended' && startNewRunAfterInitialOpen.current) {
      if (startInFlight) return;
      startNewRunAfterInitialOpen.current = false;
      startNewRunOnRetry.current = true;
      setEndedNoticeOpen(false);
      setEndError(false);
      startRequestedBrowser({ mode: 'new' });
      return;
    }

    if (!startOnOpen) return;
    if (autoStarted.current) return;
    closeRequested.current = false;
    setEndError(false);

    if (!browserRunId) {
      if (createdAt != null && status === 'connected') {
        autoStarted.current = true;
        onStartIntentConsumed?.();
      } else if (createdAt == null && status === 'idle') {
        autoStarted.current = true;
        onStartIntentConsumed?.();
        startNewRunAfterInitialOpen.current = true;
        startRequestedBrowser();
      } else if (status === 'ended') {
        autoStarted.current = true;
        onStartIntentConsumed?.();
        setEndedNoticeOpen(false);
        startNewRunOnRetry.current = true;
        startRequestedBrowser({ mode: 'new' });
      } else if (createdAt == null && status === 'error') {
        autoStarted.current = true;
        onStartIntentConsumed?.();
        startRequestedBrowser({ mode: 'new' });
      }
      return;
    }

    if (status === 'ended') {
      autoStarted.current = true;
      onStartIntentConsumed?.();
      setEndedNoticeOpen(false);
      setEndError(false);
      startNewRunOnRetry.current = true;
      startRequestedBrowser({ mode: 'new' });
      return;
    }

    if (status === 'connected') {
      if (openFailed) {
        autoStarted.current = true;
        onStartIntentConsumed?.();
        startRequestedBrowser({ mode: 'new' });
      } else if (initialNavigationFailed) {
        autoStarted.current = true;
        onStartIntentConsumed?.();
        startRequestedBrowser({ reconnectAfterStart: true });
      } else {
        autoStarted.current = true;
        onStartIntentConsumed?.();
      }
      return;
    }

    if (status === 'error') {
      autoStarted.current = true;
      onStartIntentConsumed?.();
      if (openFailed) startRequestedBrowser({ mode: 'new' });
      else if (initialNavigationFailed) startRequestedBrowser({ reconnectAfterStart: true });
      else setRetry((value) => value + 1);
    }
  }, [
    config.isError,
    status,
    viewerAccessDenied,
    browserRunId,
    createdAt,
    startOnOpen,
    onStartIntentConsumed,
    startRequestedBrowser,
    openFailed,
    initialNavigationFailed,
    startInFlight,
    ending,
    serverLifecycle,
    serverRunStatus.data?.status,
  ]);

  useEffect(() => {
    if (
      !isIdentityCurrent() ||
      !queuedUrl ||
      startInFlight ||
      ending ||
      closeInFlight.current ||
      closeRequested.current ||
      viewerAccessDenied ||
      serverRunStatus.data?.status === 'ending' ||
      !browserRunId
    )
      return;
    const target = queuedUrl;
    setQueuedUrl(undefined);
    starting.current = true;
    setStartInFlight(true);
    void Promise.resolve()
      .then(() => requestStart(() => startRef.current(target)))
      .then((opened) => {
        if (!isIdentityCurrent()) return;
        if (opened) setUrl(target);
        else setFormError(localize('com_ui_browser_viewer_error'));
      })
      .catch(() => {
        if (isIdentityCurrent()) setFormError(localize('com_ui_browser_viewer_error'));
      })
      .finally(() => {
        if (!isIdentityCurrent()) return;
        starting.current = false;
        setStartInFlight(false);
      });
  }, [
    queuedUrl,
    startInFlight,
    ending,
    browserRunId,
    localize,
    requestStart,
    isIdentityCurrent,
    viewerAccessDenied,
    serverRunStatus.data?.status,
  ]);

  const handleOpenNewBrowser = async () => {
    const startNewForUnconfirmedRun = onStartNewBrowserForUnconfirmedRun;
    if (
      !isIdentityCurrent() ||
      !canOpenNewBrowser ||
      !browserRunId ||
      !startNewForUnconfirmedRun ||
      starting.current
    )
      return;
    setFormError('');
    let target: string;
    try {
      target = browserNavigation(url);
    } catch {
      setFormError(localize('com_ui_browser_viewer_invalid_url'));
      return;
    }
    starting.current = true;
    setStartInFlight(true);
    const scope = viewerScopeKey;
    const context = retryContext.current;
    try {
      const refreshed = await serverRunStatus.refetch();
      if (!context.active || currentViewerScope.current !== scope || !isIdentityCurrent()) return;
      if (refreshed.isError || !refreshed.isSuccess || refreshed.data?.status !== 'idle') {
        setFormError(localize('com_ui_browser_viewer_error'));
        return;
      }
      const opened = await requestStart(() => startNewForUnconfirmedRun(target, browserRunId), {
        allowViewerAccessDenied: true,
        requireIdleStatus: true,
      });
      if (
        !opened &&
        context.active &&
        currentViewerScope.current === scope &&
        isIdentityCurrent()
      ) {
        setStatus('error');
        setFormError(localize('com_ui_browser_viewer_error'));
      } else if (
        opened &&
        context.active &&
        currentViewerScope.current === scope &&
        isIdentityCurrent()
      ) {
        setEndError(false);
        setFormError('');
      }
    } catch {
      if (context.active && currentViewerScope.current === scope && isIdentityCurrent()) {
        setStatus('error');
        setFormError(localize('com_ui_browser_viewer_error'));
      }
    } finally {
      if (context.active && currentViewerScope.current === scope && isIdentityCurrent()) {
        starting.current = false;
        setStartInFlight(false);
      }
    }
  };

  const handleStart = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isIdentityCurrent()) return;
    if (canOpenNewBrowser) {
      await handleOpenNewBrowser();
      return;
    }
    if (viewerAccessDenied) return;
    if (
      ending ||
      closeInFlight.current ||
      serverLifecycle === 'ending' ||
      serverLifecycle === 'error'
    )
      return;
    setFormError('');
    let target: string;
    try {
      target = browserNavigation(url);
    } catch {
      setFormError(localize('com_ui_browser_viewer_invalid_url'));
      return;
    }
    if (closeRequested.current) {
      if (serverLifecycle !== 'ended') return;
      closeRequested.current = false;
    }
    if (controlStatus === 'human') {
      if (
        !viewer ||
        !access.current ||
        status !== 'connected' ||
        streamDisconnected ||
        !frame.current?.contentWindow
      ) {
        setFormError(localize('com_ui_browser_viewer_error'));
        return;
      }
      frame.current.contentWindow.postMessage(
        {
          type: 'leaf-browser-viewer:navigate-url',
          sessionId: access.current.sessionId,
          url: target,
        },
        viewer.origin,
      );
      return;
    }
    if (starting.current) {
      setQueuedUrl(target);
      return;
    }
    starting.current = true;
    setStartInFlight(true);
    try {
      const start =
        status === 'ended' || serverLifecycle === 'ended' || startNewRunOnRetry.current
          ? onStartNewBrowser
          : onStartBrowser;
      const opened = await requestStart(() => start(target));
      if (!isIdentityCurrent()) return;
      if (closeRequested.current) return;
      if (!opened) {
        setStatus('error');
        setFormError(localize('com_ui_browser_viewer_error'));
        return;
      }
      setEndError(false);
      setUrl(target);
      if (!browserRunId && createdAt == null) setStatus('loading');
    } catch {
      if (isIdentityCurrent()) {
        setStatus('error');
        setFormError(localize('com_ui_browser_viewer_error'));
      }
    } finally {
      if (isIdentityCurrent()) {
        starting.current = false;
        setStartInFlight(false);
      }
    }
  };

  const handleReply = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isIdentityCurrent()) return;
    const message = reply.trim();
    if (!message) return;
    setFormError('');
    if (!onReplyToAssistant(message)) {
      setFormError(localize('com_ui_browser_viewer_send_error'));
      return;
    }
    setReply('');
  };

  const requestControl = () => {
    if (
      sessionActionsBlocked() ||
      ending ||
      serverRunStatus.data?.status === 'ending' ||
      !viewer ||
      !access.current ||
      status !== 'connected' ||
      streamDisconnected ||
      pendingControl.current
    )
      return;
    const action = controlStatus === 'human' ? 'return-control' : 'takeover';
    const requestId = crypto.randomUUID();
    pendingControl.current = { action, requestId };
    setControlError(false);
    setControlStatus('requesting');
    frame.current?.contentWindow?.postMessage(
      { type: `leaf-browser-viewer:${action}`, sessionId: access.current.sessionId, requestId },
      viewer.origin,
    );
    controlTimeout.current = window.setTimeout(() => {
      pendingControl.current = undefined;
      setControlStatus(lastConfirmedControlStatus.current);
      setControlError(true);
    }, 125_000);
  };

  const navigateControl = (action: 'back' | 'forward' | 'reload' | 'home') => {
    if (
      sessionActionsBlocked() ||
      ending ||
      serverRunStatus.data?.status === 'ending' ||
      !viewer ||
      !access.current ||
      status !== 'connected' ||
      streamDisconnected ||
      controlStatus !== 'human'
    )
      return;
    frame.current?.contentWindow?.postMessage(
      { type: 'leaf-browser-viewer:navigate-control', sessionId: access.current.sessionId, action },
      viewer.origin,
    );
  };
  const saveBookmark = () => {
    if (
      sessionActionsBlocked() ||
      !viewer ||
      !access.current ||
      !bookmarkKey ||
      status !== 'connected' ||
      streamDisconnected ||
      bookmarkRequest.current
    )
      return;
    const requestId = crypto.randomUUID();
    bookmarkRequest.current = requestId;
    setBookmarkStatus('saving');
    frame.current?.contentWindow?.postMessage(
      { type: 'leaf-browser-viewer:page-info', sessionId: access.current.sessionId, requestId },
      viewer.origin,
    );
    bookmarkTimeout.current = window.setTimeout(() => {
      bookmarkRequest.current = undefined;
      setBookmarkStatus('error');
    }, 10_000);
  };
  const openBookmark = async (target: string) => {
    if (sessionActionsBlocked()) return;
    if (!viewer || !access.current || streamDisconnected) {
      setBookmarkStatus('error');
      return;
    }
    if (controlStatus === 'human') {
      frame.current?.contentWindow?.postMessage(
        {
          type: 'leaf-browser-viewer:navigate-url',
          sessionId: access.current.sessionId,
          url: target,
        },
        viewer.origin,
      );
    } else {
      try {
        if (!(await requestStart(() => onStartBrowser(target)))) {
          setBookmarkStatus('error');
          return;
        }
      } catch {
        setBookmarkStatus('error');
        return;
      }
    }
    setMenuPage(null);
  };
  const removeBookmark = (target: string) => {
    if (!bookmarkKey) return;
    try {
      const next = bookmarks.filter((bookmark) => bookmark.url !== target);
      localStorage.setItem(bookmarkKey, JSON.stringify(next));
      setBookmarks(next);
      setBookmarkStatus('saved');
    } catch {
      setBookmarkStatus('error');
    }
  };
  const openPasswordDraft = (site: string, credentialId?: string) => {
    passwordDraftSequence.current += 1;
    setPasswordDraftRequest({
      requestId: passwordDraftSequence.current,
      site: passwordSiteInput(site),
      ...(credentialId ? { credentialId } : {}),
    });
    setMenuPage('passwords');
  };

  return (
    <section
      className="border-border-light bg-surface-primary flex min-h-0 min-w-0 flex-1 flex-col border-b lg:border-b-0 lg:border-l"
      aria-label={localize('com_ui_browser_viewer_title')}
      data-testid="browser-viewer-panel"
    >
      <header className="border-border-light flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <div className="flex shrink-0 items-center gap-2">
          <h2 className="text-text-primary text-sm font-semibold">
            {localize('com_ui_browser_viewer_title')}
          </h2>
          <span className="inline-flex items-center" role="status" aria-label={indicatorCopy}>
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${indicatorDotClass}`}
              aria-hidden="true"
            />
          </span>
        </div>
        {(
          [
            ['back', ArrowLeft, 'com_ui_browser_back'],
            ['forward', ArrowRight, 'com_ui_browser_forward'],
            ['reload', RotateCw, 'com_ui_browser_reload'],
            ['home', House, 'com_ui_browser_home'],
          ] as const
        ).map(([action, Icon, label]) => (
          <button
            key={action}
            type="button"
            aria-label={localize(label)}
            title={localize(label)}
            disabled={
              sessionActionsBlocked() ||
              status !== 'connected' ||
              controlStatus !== 'human' ||
              streamDisconnected
            }
            onClick={() => navigateControl(action)}
            className="text-text-primary rounded p-1 disabled:cursor-not-allowed"
          >
            <Icon size={16} />
          </button>
        ))}
        <form className="flex min-w-0 flex-1 items-center" onSubmit={handleStart}>
          <label className="sr-only" htmlFor="browser-viewer-start-url">
            {localize('com_ui_browser_viewer_url_label')}
          </label>
          <input
            id="browser-viewer-start-url"
            type="text"
            required
            value={url}
            disabled={
              (viewerAccessDenied && !canOpenNewBrowser) ||
              browserNavigationBlocked ||
              startInFlight ||
              ending ||
              closeInFlight.current ||
              (sessionActionsBlocked() && serverLifecycle !== 'ended')
            }
            onChange={(event) => {
              setUrl(event.target.value);
              setFormError('');
            }}
            placeholder={localize('com_ui_browser_viewer_url_label')}
            className="border-border-medium bg-surface-primary text-text-primary focus:border-border-heavy focus:ring-ring-primary h-7 min-w-0 flex-1 rounded-md border px-2 text-xs focus:ring-1"
            data-testid="browser-viewer-start-url"
          />
          <Button
            type={canOpenNewBrowser ? 'button' : 'submit'}
            variant="outline"
            size="sm"
            disabled={
              (viewerAccessDenied && !canOpenNewBrowser) ||
              browserNavigationBlocked ||
              startInFlight ||
              ending ||
              closeInFlight.current ||
              (sessionActionsBlocked() && serverLifecycle !== 'ended')
            }
            data-testid={
              canOpenNewBrowser ? 'browser-viewer-open-new-button' : 'browser-viewer-open-button'
            }
            onClick={canOpenNewBrowser ? () => void handleOpenNewBrowser() : undefined}
          >
            {localize(
              canOpenNewBrowser ? 'com_ui_browser_viewer_open_new' : 'com_ui_browser_viewer_start',
            )}
          </Button>
        </form>
        <button
          type="button"
          aria-label={localize('com_ui_browser_bookmark_add')}
          title={localize('com_ui_browser_bookmark_add')}
          disabled={
            sessionActionsBlocked() ||
            !bookmarkKey ||
            status !== 'connected' ||
            streamDisconnected ||
            bookmarkStatus === 'saving'
          }
          onClick={saveBookmark}
          aria-pressed={isBookmarked}
          className={
            isBookmarked
              ? 'text-link rounded p-1 disabled:cursor-not-allowed'
              : 'text-text-primary rounded p-1 disabled:cursor-not-allowed'
          }
        >
          <Star size={17} fill={isBookmarked ? 'currentColor' : 'none'} />
        </button>
        <button
          type="button"
          className="text-text-primary shrink-0 rounded px-2 text-xl"
          aria-label={localize('com_ui_browser_viewer_menu')}
          aria-expanded={menuPage !== null}
          disabled={viewerAccessDenied || sessionActionsBlocked()}
          onClick={() => setMenuPage((page) => (page === null ? 'menu' : null))}
        >
          {'⋯'}
        </button>
      </header>
      {hasUnconfirmedRuns && (
        <p className="text-text-secondary px-4 py-1 text-sm" role="status">
          {localize('com_ui_browser_viewer_previous_unconfirmed')}
        </p>
      )}
      {canOpenNewBrowser && (
        <p className="text-text-secondary px-4 py-1 text-sm" role="status">
          {localize('com_ui_browser_viewer_unconfirmed_available')}
        </p>
      )}
      {((formError && (status !== 'error' || formError !== statusDetail)) ||
        initialNavigationFailed) && (
        <p className="text-status-error px-4 py-1 text-sm" role="alert">
          {formError || localize('com_ui_browser_viewer_initial_navigation_error')}
        </p>
      )}
      {bookmarkStatus === 'error' && (
        <p className="text-status-error px-4 py-1 text-xs" role="alert">
          {localize('com_ui_browser_bookmark_error')}
        </p>
      )}
      <div className="bg-avatar-edge relative min-h-0 min-w-0 flex-1">
        {!viewerAccessDenied && viewer && (browserRunId != null || createdAt != null) && (
          <iframe
            key={viewerScopeKey}
            ref={frame}
            title={localize('com_ui_browser_viewer_title')}
            src={viewer.href}
            className={cn(
              'absolute inset-0 h-full w-full border-0',
              frameBlocked && 'pointer-events-none',
            )}
            tabIndex={frameBlocked ? -1 : 0}
            allow="clipboard-read; clipboard-write"
            data-testid="browser-viewer-frame"
            onLoad={() => {
              // A frame load can precede the Viewer `ready` message; start the exchange either way.
              connectViewer.current();
            }}
          />
        )}
        {!viewerAccessDenied && menuPage !== null && (
          <aside
            className="bg-surface-primary border-border-light text-text-primary absolute inset-y-0 right-0 z-20 flex w-[min(100%,320px)] flex-col border-l shadow-lg"
            aria-label={localize('com_ui_browser_viewer_menu')}
          >
            <div className="border-border-light flex h-12 shrink-0 items-center gap-2 border-b px-3">
              {menuPage !== 'menu' && (
                <button
                  type="button"
                  aria-label={localize('com_ui_browser_menu_back')}
                  onClick={() => setMenuPage('menu')}
                  className="rounded p-2"
                >
                  <ArrowLeft size={16} />
                </button>
              )}
              <h3 className="min-w-0 flex-1 text-sm font-semibold">
                {localize(
                  menuPage === 'menu'
                    ? 'com_ui_browser_viewer_menu'
                    : `com_ui_browser_menu_${menuPage}`,
                )}
              </h3>
              <button
                type="button"
                aria-label={localize('com_ui_browser_menu_dismiss')}
                onClick={() => setMenuPage(null)}
                className="rounded p-2"
              >
                <X size={16} />
              </button>
            </div>
            {menuPage === 'menu' && (
              <div className="flex flex-col gap-1 overflow-auto p-2">
                {(
                  [
                    ['bookmarks', Bookmark],
                    ['history', Clock],
                    ['passwords', KeyRound],
                    ['settings', Settings],
                  ] as const
                ).map(([page, Icon]) => (
                  <button
                    type="button"
                    key={page}
                    onClick={() => setMenuPage(page)}
                    className="hover:bg-surface-hover flex items-center gap-3 rounded-md px-3 py-3 text-left text-sm"
                  >
                    <Icon size={17} />
                    <span className="flex-1">{localize(`com_ui_browser_menu_${page}`)}</span>
                    <ChevronRight size={16} />
                  </button>
                ))}
              </div>
            )}
            {menuPage === 'bookmarks' && (
              <div className="overflow-auto p-4">
                <p className="text-text-secondary mb-3 text-xs">
                  {localize('com_ui_browser_bookmark_local')}
                </p>
                {displayBookmarks.length === 0 ? (
                  <p className="text-text-secondary text-sm">
                    {browserPasswordsQuery.isLoading
                      ? localize('com_ui_browser_password_loading')
                      : localize('com_ui_browser_bookmark_empty')}
                  </p>
                ) : (
                  <ul className="flex flex-col gap-1">
                    {displayBookmarks.map((item) => (
                      <li
                        key={item.url}
                        className="hover:bg-surface-hover flex items-start gap-1 rounded p-1"
                      >
                        <button
                          type="button"
                          onClick={() => void openBookmark(item.url)}
                          className="min-w-0 flex-1 rounded p-1 text-left text-sm"
                        >
                          <span className="block truncate">{item.title}</span>
                          <span className="text-text-secondary block truncate text-xs">
                            {item.url}
                          </span>
                        </button>
                        {item.credential ? (
                          <button
                            type="button"
                            aria-label={localize('com_ui_browser_password_manage_for_site', {
                              site: item.title,
                            })}
                            title={localize('com_ui_browser_password_manage_for_site', {
                              site: item.title,
                            })}
                            onClick={() => openPasswordDraft(item.url, item.credential?.id)}
                            className="text-text-secondary rounded p-2"
                          >
                            <KeyRound size={15} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            aria-label={localize('com_ui_browser_password_add_for_site', {
                              site: item.title,
                            })}
                            title={localize('com_ui_browser_password_add_for_site', {
                              site: item.title,
                            })}
                            onClick={() => openPasswordDraft(item.url)}
                            className="text-text-secondary rounded p-2"
                          >
                            <KeyRound size={15} />
                          </button>
                        )}
                        {!item.credentialOnly && (
                          <button
                            type="button"
                            aria-label={localize('com_ui_browser_bookmark_delete', {
                              site: item.title,
                            })}
                            title={localize('com_ui_browser_bookmark_delete', {
                              site: item.title,
                            })}
                            onClick={() => removeBookmark(item.url)}
                            className="text-status-error rounded p-2"
                          >
                            <Trash2 size={15} />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {menuPage === 'passwords' && (
              <PasswordsPanel
                userId={userId}
                conversationId={conversationId}
                entries={browserPasswordEntries}
                loading={browserPasswordsQuery.isLoading}
                loadFailed={browserPasswordsQuery.isError}
                draftRequest={passwordDraftRequest}
              />
            )}
            {menuPage !== 'menu' && menuPage !== 'bookmarks' && menuPage !== 'passwords' && (
              <p className="text-text-secondary p-4 text-sm" role="status">
                {localize('com_ui_browser_menu_not_available')}
              </p>
            )}
          </aside>
        )}
      </div>
      <footer className="border-border-light bg-surface-primary flex shrink-0 flex-col items-center gap-1.5 border-t px-3 py-2">
        <div className="grid w-full grid-cols-[auto_1fr] items-center gap-2 sm:grid-cols-3 sm:gap-4">
          <div
            className={
              status === 'connected' && !viewportCaptureError && !streamPaused
                ? 'hidden sm:block'
                : 'col-span-2 min-w-0 sm:col-span-1'
            }
          >
            {(status !== 'connected' || viewportCaptureError || streamPaused) && (
              <div
                className={`${viewportCaptureError ? 'text-status-warning-strong' : 'text-text-secondary'} flex min-w-0 flex-wrap items-center gap-2 text-left text-xs`}
                role={status === 'error' || viewportCaptureError ? 'alert' : 'status'}
              >
                <p>{statusDetail}</p>
                {(status === 'error' || viewportCaptureError) &&
                  indicatorStatus !== 'ended' &&
                  !configAccessDenied &&
                  !projectBrowserDisabled && (
                    <>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={config.isFetching || startInFlight || ending}
                        onClick={async () => {
                          if (!isIdentityCurrent()) return;
                          const context = retryContext.current;
                          if (config.isError) {
                            const refreshed = await config.refetch();
                            if (refreshed.isError || !context.active || !isIdentityCurrent())
                              return;
                          }
                          if (startNewRunOnRetry.current) {
                            startRequestedBrowser({ mode: 'new' });
                            return;
                          }
                          if (!browserRunId && createdAt == null) {
                            startRequestedBrowser();
                            return;
                          }
                          if (browserRunId && openFailed) {
                            startRequestedBrowser({ mode: 'new' });
                            return;
                          }
                          if (browserRunId && initialNavigationFailed) {
                            startRequestedBrowser({ reconnectAfterStart: true });
                            return;
                          }
                          setStatus('loading');
                          setRetry((value) => value + 1);
                        }}
                      >
                        {localize('com_ui_retry')}
                      </Button>
                    </>
                  )}
              </div>
            )}
          </div>
          <Button
            variant="outline"
            size="compact"
            disabled={
              sessionActionsBlocked() ||
              status !== 'connected' ||
              streamDisconnected ||
              controlStatus === 'requesting'
            }
            onClick={requestControl}
            data-testid="browser-takeover-button"
            className="relative h-9 min-h-9 justify-self-start before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] sm:h-auto sm:min-h-11 sm:justify-self-center sm:before:inset-y-0"
          >
            {localize(
              controlStatus === 'human'
                ? 'com_ui_browser_viewer_return_control'
                : 'com_ui_browser_viewer_takeover',
            )}
          </Button>
          <div className="flex items-center gap-2 justify-self-end">
            {browserRunId && onReconnectBrowserSession && (
              <Button
                type="button"
                variant="outline"
                size="compact"
                disabled={config.isFetching || startInFlight || ending}
                data-testid="browser-reconnect-button"
                onClick={() => setConfirmReconnect(true)}
              >
                {localize('com_ui_browser_reconnect')}
              </Button>
            )}
            {onEndSession && (
              <Button
                type="button"
                variant="outline"
                size="compact"
                disabled={ending}
                className="relative h-9 min-h-9 before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] sm:h-auto sm:min-h-11 sm:before:inset-y-0"
                onClick={() => setConfirmEnd(true)}
              >
                {localize(
                  ending
                    ? 'com_ui_browser_viewer_ending_session'
                    : 'com_ui_browser_viewer_end_session',
                )}
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="compact"
              onClick={onClose}
              className="relative h-9 min-h-9 justify-self-end before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] sm:h-auto sm:min-h-11 sm:before:inset-y-0"
            >
              {localize('com_ui_hide')}
            </Button>
          </div>
        </div>
        <AlertDialog
          open={confirmEnd || confirmReconnect || endedNoticeOpen}
          onOpenChange={(open) => {
            if (!open) {
              setConfirmEnd(false);
              setConfirmReconnect(false);
              setEndedNoticeOpen(false);
            }
          }}
        >
          <AlertDialogContent className="w-11/12 max-w-md">
            <AlertDialogHeader>
              <AlertDialogTitle>{dialogTitle}</AlertDialogTitle>
              <AlertDialogDescription>{dialogDescription}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{localize('com_ui_cancel')}</AlertDialogCancel>
              {endedNoticeOpen && (
                <AlertDialogAction
                  disabled={startInFlight}
                  onClick={() => {
                    setEndedNoticeOpen(false);
                    closeRequested.current = false;
                    setEndError(false);
                    startNewRunOnRetry.current = true;
                    startRequestedBrowser({ mode: 'new' });
                  }}
                >
                  {localize('com_ui_browser_viewer_open')}
                </AlertDialogAction>
              )}
              {confirmReconnect && (
                <AlertDialogAction
                  disabled={startInFlight || ending}
                  data-testid="browser-confirm-reconnect"
                  onClick={() => {
                    setConfirmReconnect(false);
                    void reconnectBrowserSession();
                  }}
                >
                  {localize('com_ui_browser_reconnect')}
                </AlertDialogAction>
              )}
              {confirmEnd && (
                <AlertDialogAction
                  disabled={ending}
                  onClick={async () => {
                    if (!isIdentityCurrent() || closeInFlight.current || !onEndSession) return;
                    const context = retryContext.current;
                    closeContext.current = context;
                    closeRequested.current = true;
                    closeInFlight.current = true;
                    setMenuPage(null);
                    setEndedNoticeOpen(false);
                    setEnding(true);
                    setEndError(false);
                    try {
                      await queryClient.cancelQueries({ queryKey: runStatusQueryKey, exact: true });
                      if (!context.active || !isIdentityCurrent()) return;
                      queryClient.setQueryData(runStatusQueryKey, { status: 'ending' });
                      await onEndSession();
                      if (!context.active || !isIdentityCurrent()) return;
                      if (conversationId !== Constants.NEW_CONVO) {
                        queryClient.setQueryData(runStatusQueryKey, { status: 'ended' });
                      }
                    } catch {
                      if (!context.active || !isIdentityCurrent()) return;
                      setEndError(true);
                      void queryClient.invalidateQueries({ queryKey: runStatusQueryKey });
                    } finally {
                      if (context.active && isIdentityCurrent()) {
                        closeContext.current = undefined;
                        closeInFlight.current = false;
                        setEnding(false);
                      }
                    }
                  }}
                >
                  {localize('com_ui_yes')}
                </AlertDialogAction>
              )}
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        {endError && (
          <p
            role="alert"
            className="text-status-error w-full text-left text-sm leading-5 font-medium"
          >
            {localize('com_ui_browser_viewer_end_error')}
          </p>
        )}
        <p
          className="text-text-secondary min-w-0 text-center text-xs"
          role="status"
          data-testid="browser-control-status"
        >
          {displayedControlCopy}
        </p>
        {controlError && (
          <p className="text-status-error text-xs" role="alert">
            {localize('com_ui_browser_viewer_control_error')}
          </p>
        )}
        {controlStatus === 'needs_user' && (
          <div className="flex flex-col gap-2">
            {needsUserMessage && (
              <p className="text-text-primary text-sm" data-testid="browser-viewer-user-question">
                {needsUserMessage}
              </p>
            )}
            <form className="flex flex-col gap-2 sm:flex-row" onSubmit={handleReply}>
              <label className="sr-only" htmlFor="browser-viewer-user-reply">
                {localize('com_ui_browser_viewer_reply_label')}
              </label>
              <input
                id="browser-viewer-user-reply"
                type="text"
                value={reply}
                onChange={(event) => setReply(event.target.value)}
                placeholder={localize('com_ui_browser_viewer_reply_placeholder')}
                className="border-border-medium bg-surface-primary text-text-primary focus:border-border-heavy focus:ring-ring-primary min-h-10 min-w-0 flex-1 rounded-md border px-3 py-2 focus:ring-1"
                data-testid="browser-viewer-user-reply"
              />
              <Button type="submit" variant="outline" size="sm" disabled={!reply.trim()}>
                {localize('com_ui_browser_viewer_reply_send')}
              </Button>
            </form>
          </div>
        )}
        {formError && controlStatus === 'needs_user' && (
          <p className="text-status-error text-sm" role="alert">
            {formError}
          </p>
        )}
      </footer>
    </section>
  );
}
