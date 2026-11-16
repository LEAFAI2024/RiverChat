import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@librechat/client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { dataService, MutationKeys, QueryKeys } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { useLocalize } from '~/hooks';

type ViewerAccess = {
  viewerToken: string;
  sessionId: string;
  expiresAt: string;
  accessMode: 'read_only' | 'interactive';
};
type PanelStatus = 'idle' | 'loading' | 'connecting' | 'connected' | 'error';
const statusCopyKeys: Record<PanelStatus, TranslationKeys> = {
  idle: 'com_ui_browser_viewer_idle',
  loading: 'com_ui_browser_viewer_loading',
  connecting: 'com_ui_browser_viewer_connecting',
  connected: 'com_ui_browser_viewer_connected',
  error: 'com_ui_browser_viewer_error',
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

export function BrowserViewerPanel({
  conversationId,
  createdAt,
  onClose,
}: {
  conversationId: string;
  createdAt: number | null;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const frame = useRef<HTMLIFrameElement>(null);
  const [status, setStatus] = useState<PanelStatus>('loading');
  const [retry, setRetry] = useState(0);
  const access = useRef<ViewerAccess>();
  const config = useQuery({
    queryKey: [QueryKeys.browserViewer],
    queryFn: ({ signal }) => dataService.getBrowserViewerConfig(signal),
    retry: false,
  });
  const exchange = useMutation({
    mutationKey: [MutationKeys.browserViewer],
    mutationFn: ({ signal, epoch }: { signal: AbortSignal; epoch: number }) =>
      dataService.exchangeBrowserViewer(
        { streamId: conversationId, expectedCreatedAt: epoch },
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
    if (config.isLoading) {
      setStatus('loading');
      return;
    }
    if (!viewer) {
      setStatus('error');
      return;
    }
    if (createdAt == null) {
      setStatus('idle');
      return;
    }
    const controller = new AbortController();
    let finished = false;
    let exchanging = false;
    setStatus('loading');

    const fail = () => {
      if (finished) return;
      finished = true;
      controller.abort();
      setStatus('error');
    };
    const timeout = window.setTimeout(fail, 30_000);
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== viewer.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'leaf-browser-viewer:ready') {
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
          .current({ signal: controller.signal, epoch: createdAt })
          .then((value) => {
            if (finished || controller.signal.aborted || !isViewerAccess(value)) return fail();
            access.current = value;
            frame.current?.contentWindow?.postMessage(
              { type: 'leaf-browser-viewer:connect', ...value },
              viewer.origin,
            );
          })
          .catch(fail);
      } else if (
        event.data?.type === 'leaf-browser-viewer:connected' &&
        access.current &&
        event.data.sessionId === access.current.sessionId
      ) {
        finished = true;
        window.clearTimeout(timeout);
        window.removeEventListener('message', onMessage);
        setStatus('connected');
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      finished = true;
      controller.abort();
      window.clearTimeout(timeout);
      window.removeEventListener('message', onMessage);
    };
  }, [config.isLoading, conversationId, createdAt, retry, viewer]);

  const statusCopy = localize(statusCopyKeys[status]);

  return (
    <section
      className="border-border-light bg-surface-primary flex min-h-0 min-w-0 flex-1 flex-col border-l"
      aria-label={localize('com_ui_browser_viewer_title')}
      data-testid="browser-viewer-panel"
    >
      <header className="border-border-light flex h-12 shrink-0 items-center justify-between border-b px-4">
        <h2 className="text-text-primary truncate text-sm font-semibold">
          {localize('com_ui_browser_viewer_title')}
        </h2>
        <Button
          variant="ghost"
          size="sm"
          aria-label={localize('com_ui_browser_viewer_close')}
          onClick={onClose}
        >
          {localize('com_ui_browser_viewer_close')}
        </Button>
      </header>
      <div className="relative min-h-0 min-w-0 flex-1 bg-black">
        {viewer && createdAt != null && (
          <iframe
            key={`${viewer.href}:${retry}`}
            ref={frame}
            title={localize('com_ui_browser_viewer_title')}
            src={viewer.href}
            className="h-full w-full border-0"
            allow="clipboard-read; clipboard-write"
            data-testid="browser-viewer-frame"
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
                  setStatus('loading');
                  setRetry((value) => value + 1);
                }}
              >
                {localize('com_ui_retry')}
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
