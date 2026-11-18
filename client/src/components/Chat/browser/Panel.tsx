import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@librechat/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from 'librechat-data-provider';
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
  X,
} from 'lucide-react';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { useLocalize } from '~/hooks';

type ViewerAccess = {
  viewerToken: string;
  sessionId: string;
  expiresAt: string;
  accessMode: 'read_only' | 'interactive';
};
type PanelStatus = 'idle' | 'loading' | 'connecting' | 'connected' | 'error';
type ControlStatus = 'waiting' | 'assistant' | 'working' | 'needs_user' | 'human' | 'requesting';
type MenuPage = 'menu' | 'bookmarks' | 'history' | 'passwords' | 'settings';
const statusCopyKeys: Record<PanelStatus, TranslationKeys> = {
  idle: 'com_ui_browser_viewer_idle',
  loading: 'com_ui_browser_viewer_loading',
  connecting: 'com_ui_browser_viewer_connecting',
  connected: 'com_ui_browser_viewer_connected',
  error: 'com_ui_browser_viewer_error',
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

export function BrowserViewerPanel({
  conversationId,
  browserRunId,
  createdAt,
  onClose,
  onStartBrowser,
  onReplyToAssistant,
}: {
  conversationId: string;
  browserRunId?: string;
  createdAt: number | null;
  onClose: () => void;
  onStartBrowser: (url: string) => boolean | Promise<boolean>;
  onReplyToAssistant: (message: string) => boolean;
}) {
  const localize = useLocalize();
  const frame = useRef<HTMLIFrameElement>(null);
  const [status, setStatus] = useState<PanelStatus>('loading');
  const [controlStatus, setControlStatus] = useState<ControlStatus>('waiting');
  const lastConfirmedControlStatus = useRef<Exclude<ControlStatus, 'requesting'>>('waiting');
  const [needsUserMessage, setNeedsUserMessage] = useState('');
  const [url, setUrl] = useState('');
  const [reply, setReply] = useState('');
  const [formError, setFormError] = useState('');
  const [retry, setRetry] = useState(0);
  const starting = useRef(false);
  const autoStarted = useRef(false);
  const startRef = useRef(onStartBrowser);
  startRef.current = onStartBrowser;
  const access = useRef<ViewerAccess>();
  const connectViewer = useRef<() => void>(() => undefined);
  const controlTimeout = useRef<number>();
  const pendingControl = useRef<'takeover' | 'return-control'>();
  const [controlError, setControlError] = useState(false);
  const [streamDisconnected, setStreamDisconnected] = useState(false);
  const [menuPage, setMenuPage] = useState<MenuPage | null>(null);
  const config = useQuery({
    queryKey: [QueryKeys.browserViewer],
    queryFn: ({ signal }) => dataService.getBrowserViewerConfig(signal),
    retry: false,
  });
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
          : { streamId: conversationId, expectedCreatedAt: createdAt! },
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

  useEffect(() => {
    access.current = undefined;
    pendingControl.current = undefined;
    setControlError(false);
    setStreamDisconnected(false);
    setControlStatus('waiting');
    lastConfirmedControlStatus.current = 'waiting';
    if (config.isLoading) {
      setStatus('loading');
      return;
    }
    if (createdAt == null && !browserRunId) {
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
    setStatus('loading');

    const fail = () => {
      if (finished) return;
      finished = true;
      controller.abort();
      setStatus('error');
    };
    const connect = () => {
      if (finished) return;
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
        .current({ signal: controller.signal, runId: browserRunId, createdAt })
        .then((value) => {
          if (finished || controller.signal.aborted || !isViewerAccess(value)) return fail();
          access.current = value;
          frame.current?.contentWindow?.postMessage(
            { type: 'leaf-browser-viewer:connect', ...value },
            viewer.origin,
          );
        })
        .catch((error: unknown) => {
          const response = (error as { response?: { status?: number; data?: { code?: string } } })
            ?.response;
          if (response?.status === 409 && response.data?.code === 'BROWSER_SESSION_PENDING') {
            exchanging = false;
            if (!finished) retryTimer = window.setTimeout(connect, 1000);
            return;
          }
          fail();
        });
    };
    connectViewer.current = connect;
    const timeout = window.setTimeout(fail, 30_000);
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== viewer.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'leaf-browser-viewer:ready') {
        connect();
      } else if (
        access.current &&
        event.data?.sessionId === access.current.sessionId &&
        event.data.type === 'leaf-browser-viewer:stream-failed'
      ) {
        fail();
        setStatus('error');
      } else if (
        event.data?.type === 'leaf-browser-viewer:connected' &&
        access.current &&
        event.data.sessionId === access.current.sessionId
      ) {
        finished = true;
        window.clearTimeout(timeout);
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
        access.current &&
        event.data?.sessionId === access.current.sessionId &&
        (event.data.type === 'leaf-browser-viewer:stream-disconnected' ||
          event.data.type === 'leaf-browser-viewer:stream-live')
      ) {
        setStreamDisconnected(event.data.type === 'leaf-browser-viewer:stream-disconnected');
      } else if (
        event.data?.type === 'leaf-browser-viewer:control-result' &&
        access.current &&
        event.data.sessionId === access.current.sessionId &&
        (event.data.action === 'takeover' || event.data.action === 'return-control')
      ) {
        if (pendingControl.current && pendingControl.current !== event.data.action) return;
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
    return () => {
      finished = true;
      controller.abort();
      window.clearTimeout(timeout);
      window.clearTimeout(retryTimer);
      window.clearTimeout(controlTimeout.current);
      window.removeEventListener('message', onMessage);
      connectViewer.current = () => undefined;
    };
  }, [config.isLoading, browserRunId, conversationId, createdAt, retry, viewer]);

  const statusCopy = localize(statusCopyKeys[status]);
  const controlCopy = localize(controlCopyKeys[controlStatus]);

  useEffect(() => {
    if (status !== 'idle' || autoStarted.current || browserRunId || createdAt != null) return;
    autoStarted.current = true;
    starting.current = true;
    setUrl('https://duckduckgo.com/');
    setStatus('loading');
    void Promise.resolve(startRef.current('https://duckduckgo.com/'))
      .then((ok) => {
        if (!ok) setStatus('error');
      })
      .catch(() => setStatus('error'))
      .finally(() => {
        starting.current = false;
      });
  }, [status, browserRunId, createdAt]);

  const handleStart = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (starting.current) return;
    setFormError('');
    let target: string;
    try {
      target = browserAddress(url);
    } catch {
      setFormError(localize('com_ui_browser_viewer_invalid_url'));
      return;
    }
    starting.current = true;
    try {
      if (!(await onStartBrowser(target))) {
        setFormError(localize('com_ui_browser_viewer_error'));
        return;
      }
      setUrl(target);
      if (!browserRunId && createdAt == null) setStatus('loading');
    } finally {
      starting.current = false;
    }
  };

  const handleReply = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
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
    if (!viewer || !access.current || status !== 'connected' || pendingControl.current) return;
    const action = controlStatus === 'human' ? 'return-control' : 'takeover';
    pendingControl.current = action;
    setControlError(false);
    setControlStatus('requesting');
    frame.current?.contentWindow?.postMessage(
      { type: `leaf-browser-viewer:${action}`, sessionId: access.current.sessionId },
      viewer.origin,
    );
    controlTimeout.current = window.setTimeout(() => {
      pendingControl.current = undefined;
      setControlStatus(lastConfirmedControlStatus.current);
      setControlError(true);
    }, 15_000);
  };

  const navigateControl = (action: 'back' | 'forward' | 'reload' | 'home') => {
    if (!viewer || !access.current || status !== 'connected' || controlStatus !== 'human') return;
    frame.current?.contentWindow?.postMessage(
      { type: 'leaf-browser-viewer:navigate-control', sessionId: access.current.sessionId, action },
      viewer.origin,
    );
  };

  return (
    <section
      className="border-border-light bg-surface-primary flex min-h-0 min-w-0 flex-1 flex-col border-l"
      aria-label={localize('com_ui_browser_viewer_title')}
      data-testid="browser-viewer-panel"
    >
      <header className="border-border-light flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <div className="flex shrink-0 items-center gap-2">
          <h2 className="text-text-primary text-sm font-semibold">
            {localize('com_ui_browser_viewer_title')}
          </h2>
          {status === 'connected' && (
            <span
              className="text-text-secondary inline-flex items-center gap-1.5 truncate text-xs"
              role="status"
              aria-label={streamDisconnected ? localize(statusCopyKeys.connecting) : statusCopy}
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${streamDisconnected ? 'bg-file-code' : 'bg-file-sheet'}`}
                aria-hidden="true"
              />
            </span>
          )}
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
            disabled={status !== 'connected' || controlStatus !== 'human' || streamDisconnected}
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
            onChange={(event) => setUrl(event.target.value)}
            placeholder="example.com"
            className="border-border-medium bg-surface-primary text-text-primary focus:border-border-heavy focus:ring-ring-primary h-7 min-w-0 flex-1 rounded-md border px-2 text-xs focus:ring-1"
            data-testid="browser-viewer-start-url"
          />
        </form>
        <button
          type="button"
          className="text-text-primary shrink-0 rounded px-2 text-xl"
          aria-label={localize('com_ui_browser_viewer_menu')}
          aria-expanded={menuPage !== null}
          onClick={() => setMenuPage((page) => (page === null ? 'menu' : null))}
        >
          {'⋯'}
        </button>
      </header>
      {formError && (
        <p className="text-status-error px-4 py-1 text-sm" role="alert">
          {formError}
        </p>
      )}
      <div className="relative min-h-0 min-w-0 flex-1 bg-black">
        {viewer && (browserRunId != null || createdAt != null) && (
          <iframe
            key={`${viewer.href}:${retry}`}
            ref={frame}
            title={localize('com_ui_browser_viewer_title')}
            src={viewer.href}
            className="absolute inset-0 h-full w-full border-0"
            allow="clipboard-read; clipboard-write"
            data-testid="browser-viewer-frame"
            onLoad={() => {
              // A frame load can precede the Viewer `ready` message; start the exchange either way.
              connectViewer.current();
            }}
          />
        )}
        {status !== 'connected' && (
          <div
            className="bg-surface-primary/95 text-text-secondary absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-sm"
            role={status === 'error' ? 'alert' : 'status'}
          >
            <p>{statusCopy}</p>
            {status === 'error' && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  if (!browserRunId && createdAt == null) {
                    autoStarted.current = false;
                    setStatus('idle');
                    return;
                  }
                  setStatus('loading');
                  setRetry((value) => value + 1);
                }}
              >
                {localize('com_ui_retry')}
              </Button>
            )}
          </div>
        )}
        {menuPage !== null && (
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
            {menuPage === 'menu' ? (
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
                <button
                  type="button"
                  onClick={onClose}
                  className="hover:bg-surface-hover mt-2 rounded-md px-3 py-3 text-left text-sm"
                >
                  {localize('com_ui_browser_viewer_close')}
                </button>
              </div>
            ) : (
              <p className="text-text-secondary p-4 text-sm" role="status">
                {localize('com_ui_browser_menu_not_available')}
              </p>
            )}
          </aside>
        )}
      </div>
      <footer className="border-border-light bg-surface-primary flex shrink-0 flex-col items-center gap-1.5 border-t px-3 py-2">
        <div className="flex justify-center">
          <Button
            variant="outline"
            size="sm"
            disabled={status !== 'connected' || controlStatus === 'requesting'}
            onClick={requestControl}
            data-testid="browser-takeover-button"
          >
            {localize(
              controlStatus === 'human'
                ? 'com_ui_browser_viewer_return_control'
                : 'com_ui_browser_viewer_takeover',
            )}
          </Button>
        </div>
        <p
          className="text-text-secondary min-w-0 text-center text-xs"
          role="status"
          data-testid="browser-control-status"
        >
          {controlCopy}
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
