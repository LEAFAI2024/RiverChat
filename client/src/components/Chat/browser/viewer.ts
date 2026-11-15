type ViewerAccess = { viewerToken: string; sessionId: string; expiresAt: string };

/** Called directly from a user gesture so the visible Viewer is not blocked as a popup. */
export function openBrowserViewer(input: {
  viewerUrl: string;
  /** Origin from trusted deployment configuration, never from a user or model. */
  trustedViewerOrigin: string;
  getAccess: (signal: AbortSignal) => Promise<ViewerAccess>;
  signal: AbortSignal;
}): Promise<void> {
  let url: URL;
  try {
    url = new URL(input.viewerUrl);
  } catch {
    return Promise.reject(new Error('BROWSER_VIEWER_UNAVAILABLE'));
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.origin !== input.trustedViewerOrigin ||
    url.pathname !== '/viewer' ||
    url.search ||
    url.hash
  ) {
    return Promise.reject(new Error('BROWSER_VIEWER_UNAVAILABLE'));
  }
  if (input.signal.aborted) return Promise.reject(new Error('BROWSER_VIEWER_UNAVAILABLE'));
  const popup = window.open(url.href, '_blank');
  if (!popup) return Promise.reject(new Error('BROWSER_VIEWER_POPUP_BLOCKED'));
  const viewer = popup;

  const controller = new AbortController();
  return new Promise((resolve, reject) => {
    let access: ViewerAccess | undefined;
    let ready = false;
    let sent = false;
    let finished = false;
    const timeout = window.setTimeout(() => fail(), 30_000);
    const poll = window.setInterval(() => {
      if (viewer.closed) fail();
    }, 500);
    function cleanup() {
      window.clearTimeout(timeout);
      window.clearInterval(poll);
      window.removeEventListener('message', onMessage);
      input.signal.removeEventListener('abort', fail);
      controller.abort();
    }
    function fail() {
      if (finished) return;
      finished = true;
      cleanup();
      if (!viewer.closed) viewer.close();
      reject(new Error('BROWSER_VIEWER_UNAVAILABLE'));
    }
    function connect() {
      if (!ready || !access || finished || sent) return;
      if (
        !/^[A-Za-z0-9_-]{43}$/.test(access.viewerToken) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(access.sessionId) ||
        Date.parse(access.expiresAt) <= Date.now() ||
        Date.parse(access.expiresAt) > Date.now() + 15 * 60_000 ||
        !Number.isFinite(Date.parse(access.expiresAt))
      )
        return fail();
      try {
        viewer.postMessage({ type: 'leaf-browser-viewer:connect', ...access }, url.origin);
        sent = true;
      } catch {
        fail();
      }
    }
    function onMessage(event: MessageEvent) {
      if (event.origin !== url.origin || event.source !== viewer) return;
      if (event.data?.type === 'leaf-browser-viewer:ready') {
        ready = true;
        connect();
      } else if (
        sent &&
        event.data?.type === 'leaf-browser-viewer:connected' &&
        event.data.sessionId === access?.sessionId
      ) {
        finished = true;
        cleanup();
        resolve();
      }
    }
    window.addEventListener('message', onMessage);
    input.signal.addEventListener('abort', fail, { once: true });
    if (input.signal.aborted) return fail();
    Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        return input.getAccess(controller.signal);
      })
      .then((value) => {
        access = value;
        connect();
      }, fail);
  });
}
