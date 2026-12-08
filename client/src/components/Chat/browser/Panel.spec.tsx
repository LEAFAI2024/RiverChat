import { useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  beginAuthAttempt,
  captureAuthAttempt,
  capturePublishedAuthIdentity,
  dataService,
  finishAuthAttempt,
  publishAuthIdentity,
  retirePublishedAuthIdentity,
  QueryKeys,
} from 'librechat-data-provider';
import type { ComponentProps } from 'react';
import {
  createBrowserIdentityScope,
  createBrowserRunStatusQueryKey,
  useBrowserIdentityScope,
} from './scope';
import { BrowserViewerPanel as BrowserViewerPanelImplementation } from './Panel';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const viewerUrl = 'http://127.0.0.1:8325/viewer';

function BrowserViewerPanel(
  props: Omit<ComponentProps<typeof BrowserViewerPanelImplementation>, 'identityScope'>,
) {
  const userId = props.userId ?? 'test-user';
  const provider = 'local';
  const current = capturePublishedAuthIdentity();
  const [, setRevision] = useState(0);
  useEffect(() => {
    if (current?.userId === userId && current.provider === provider) return;
    const attempt = beginAuthAttempt('login');
    finishAuthAttempt(attempt);
    publishAuthIdentity(attempt, userId, provider);
    setRevision((revision) => revision + 1);
  }, [current, provider, userId]);
  const identityScope = useBrowserIdentityScope(userId, provider);
  return (
    <BrowserViewerPanelImplementation {...props} userId={userId} identityScope={identityScope} />
  );
}

function renderPanel(
  createdAt: number | null,
  onStartBrowser = jest.fn(() => true),
  onReplyToAssistant = jest.fn(() => true),
  browserRunId?: string,
  onClose = jest.fn(),
  onEndSession?: () => Promise<void>,
  startOnOpen = false,
  onStartIntentConsumed = jest.fn(),
  initialNavigationFailed = false,
  openFailed = false,
  onStatusChange = jest.fn(),
  onReconnectBrowserSession?: (url: string) => boolean | Promise<boolean>,
  onStartNewBrowser = onStartBrowser,
  onStartNewBrowserForUnconfirmedRun?: (
    url: string,
    previousRunId: string,
  ) => boolean | Promise<boolean>,
  authSessionScope = '',
  hasUnconfirmedRuns = false,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BrowserViewerPanel
        conversationId="conversation-1"
        browserRunId={browserRunId}
        hasUnconfirmedRuns={hasUnconfirmedRuns}
        authSessionScope={authSessionScope}
        userId="test-user"
        createdAt={createdAt}
        onClose={onClose}
        onEndSession={onEndSession}
        onReconnectBrowserSession={onReconnectBrowserSession}
        onStartBrowser={onStartBrowser}
        onStartNewBrowser={onStartNewBrowser}
        onStartNewBrowserForUnconfirmedRun={onStartNewBrowserForUnconfirmedRun}
        startOnOpen={startOnOpen}
        onStartIntentConsumed={onStartIntentConsumed}
        onStatusChange={onStatusChange}
        initialNavigationFailed={initialNavigationFailed}
        openFailed={openFailed}
        onReplyToAssistant={onReplyToAssistant}
      />
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

function renderIdentityScopedPanel(
  props: Omit<
    ComponentProps<typeof BrowserViewerPanelImplementation>,
    'identityScope' | 'authSessionScope'
  >,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const Harness = () => {
    const identityScope = useBrowserIdentityScope(props.userId, 'local');
    return (
      <QueryClientProvider client={queryClient}>
        <BrowserViewerPanelImplementation
          {...props}
          authSessionScope={identityScope.key}
          identityScope={identityScope}
        />
      </QueryClientProvider>
    );
  };
  const view = render(<Harness />);
  return {
    ...view,
    queryClient,
    rerenderWithCurrentIdentity: () => view.rerender(<Harness />),
  };
}

describe('BrowserViewerPanel', () => {
  it('reports a failed manual open as an error and leaves Hide available', async () => {
    const onStatusChange = jest.fn();
    const onClose = jest.fn();
    renderPanel(
      null,
      jest.fn(() => false),
      undefined,
      undefined,
      onClose,
      undefined,
      false,
      undefined,
      false,
      false,
      onStatusChange,
    );
    const address = screen.getByTestId('browser-viewer-start-url');
    await waitFor(() => expect(address).toBeEnabled());
    fireEvent.change(address, { target: { value: 'https://example.com' } });
    fireEvent.submit(address.closest('form')!);
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('error'));
    expect(onStatusChange).not.toHaveBeenCalledWith('ended');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_hide' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  beforeEach(() => {
    const attempt = beginAuthAttempt('login');
    finishAuthAttempt(attempt);
    publishAuthIdentity(attempt, 'test-user', 'local');
    localStorage.clear();
    jest.spyOn(dataService, 'getBrowserViewerConfig').mockResolvedValue({ viewerUrl });
    jest.spyOn(dataService, 'getBrowserPasswords').mockResolvedValue({ entries: [] });
    jest.spyOn(dataService, 'getBrowserRunStatus').mockResolvedValue({ status: 'idle' });
    jest.spyOn(dataService, 'exchangeBrowserViewer').mockResolvedValue({
      viewerToken: 'a'.repeat(43),
      sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      accessMode: 'read_only',
    });
  });

  it('loads Viewer configuration and saved passwords scoped to the active conversation', async () => {
    renderPanel(null);

    await waitFor(() => {
      expect(dataService.getBrowserViewerConfig).toHaveBeenCalledWith(
        'conversation-1',
        expect.any(AbortSignal),
      );
      expect(dataService.getBrowserPasswords).toHaveBeenCalledWith(
        'conversation-1',
        expect.any(AbortSignal),
      );
    });
  });

  it('does not reconnect a UI-owned browser when another chat generation starts', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const panel = (createdAt: number) => (
      <QueryClientProvider client={queryClient}>
        <BrowserViewerPanel
          conversationId="conversation-1"
          browserRunId="browser-run-1"
          createdAt={createdAt}
          onClose={jest.fn()}
          onStartBrowser={jest.fn()}
          onReplyToAssistant={jest.fn()}
        />
      </QueryClientProvider>
    );
    const view = render(panel(100));
    const frame = await screen.findByTestId('browser-viewer-frame');
    fireEvent.load(frame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1));
    view.rerender(panel(200));
    expect(screen.getByTestId('browser-viewer-frame')).toBe(frame);
    expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1);
  });

  it('reloads failed Viewer settings before reconnecting the existing Browser run', async () => {
    const config = jest
      .spyOn(dataService, 'getBrowserViewerConfig')
      .mockRejectedValueOnce(new Error('temporarily unavailable'));
    const onStartBrowser = jest.fn(() => true);
    renderPanel(null, onStartBrowser, undefined, 'browser-run-1');

    await screen.findByText('com_ui_browser_viewer_config_error');
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_retry' }));

    const frame = await screen.findByTestId('browser-viewer-frame');
    fireEvent.load(frame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalled());
    expect(config).toHaveBeenCalledTimes(2);
    expect(onStartBrowser).not.toHaveBeenCalled();
  });

  it('keeps failed settings visible and does not start a Browser while settings remain unavailable', async () => {
    const config = jest
      .spyOn(dataService, 'getBrowserViewerConfig')
      .mockRejectedValue(new Error('unavailable'));
    const onStartBrowser = jest.fn(() => true);
    renderPanel(null, onStartBrowser, undefined, 'browser-run-1');

    await screen.findByText('com_ui_browser_viewer_config_error');
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_retry' }));

    await waitFor(() => expect(config).toHaveBeenCalledTimes(2));
    expect(screen.getByText('com_ui_browser_viewer_config_error')).toBeInTheDocument();
    expect(onStartBrowser).not.toHaveBeenCalled();
    expect(dataService.exchangeBrowserViewer).not.toHaveBeenCalled();
  });

  it('explains a disabled Project and does not offer an ineffective Retry', async () => {
    const error = Object.assign(new Error('forbidden'), {
      isAxiosError: true,
      response: { status: 403, data: { code: 'BROWSER_PROJECT_DISABLED' } },
    });
    jest.spyOn(dataService, 'getBrowserViewerConfig').mockRejectedValue(error);
    const onStartBrowser = jest.fn(() => true);
    renderPanel(null, onStartBrowser, undefined, 'browser-run-1');

    expect(await screen.findByText('com_ui_browser_project_disabled')).toBeInTheDocument();
    expect(
      screen.getByRole('status', { name: 'com_ui_browser_project_disabled' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument();
    expect(onStartBrowser).not.toHaveBeenCalled();
    expect(dataService.exchangeBrowserViewer).not.toHaveBeenCalled();
  });

  it('shows a generic permission message for other Viewer 403 responses', async () => {
    const error = Object.assign(new Error('forbidden'), {
      isAxiosError: true,
      response: { status: 403, data: { code: 'BROWSER_VIEWER_FORBIDDEN' } },
    });
    jest.spyOn(dataService, 'getBrowserViewerConfig').mockRejectedValue(error);
    renderPanel(null, undefined, undefined, 'browser-run-1');

    expect(await screen.findByText('com_ui_browser_access_denied')).toBeInTheDocument();
    expect(
      screen.getByRole('status', { name: 'com_ui_browser_access_denied' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument();
  });

  it('waits for settings recovery before creating a Browser on the first explicit open', async () => {
    jest
      .spyOn(dataService, 'getBrowserViewerConfig')
      .mockRejectedValueOnce(new Error('temporarily unavailable'));
    const onStartBrowser = jest.fn(() => true);
    renderPanel(null, onStartBrowser, undefined, undefined, undefined, undefined, true);

    await screen.findByText('com_ui_browser_viewer_config_error');
    expect(onStartBrowser).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_retry' }));
    await waitFor(() => expect(onStartBrowser).toHaveBeenCalledTimes(1));
  });

  it('does not create a Browser when a settings retry resolves after the panel unmounts', async () => {
    let recover!: (value: { viewerUrl: string }) => void;
    const recovery = new Promise<{ viewerUrl: string }>((resolve) => {
      recover = resolve;
    });
    const config = jest
      .spyOn(dataService, 'getBrowserViewerConfig')
      .mockRejectedValueOnce(new Error('temporarily unavailable'))
      .mockReturnValueOnce(recovery);
    const onStartBrowser = jest.fn(() => true);
    const view = renderPanel(null, onStartBrowser);

    await screen.findByText('com_ui_browser_viewer_config_error');
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_retry' }));
    await waitFor(() => expect(config).toHaveBeenCalledTimes(2));
    view.unmount();
    await act(async () => {
      recover({ viewerUrl });
      await recovery;
    });
    expect(onStartBrowser).not.toHaveBeenCalled();
  });

  it('hides the viewer without ending the browser session', () => {
    const onClose = jest.fn();
    renderPanel(null, undefined, undefined, 'browser-run-1', onClose);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_hide' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows the server-confirmed session as open while the Viewer handshake is still connecting', async () => {
    jest.spyOn(dataService, 'getBrowserRunStatus').mockResolvedValue({ status: 'session-open' });
    const onStatusChange = jest.fn();
    renderPanel(
      null,
      undefined,
      undefined,
      'browser-run-1',
      undefined,
      undefined,
      false,
      undefined,
      false,
      false,
      onStatusChange,
    );

    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('session-open'));
    expect(
      screen.getByRole('status', { name: 'com_ui_browser_viewer_session_open' }),
    ).toBeInTheDocument();
  });

  it('retries an unavailable run without declaring it ended or creating a replacement', async () => {
    const unavailable = Object.assign(new Error('unavailable'), {
      response: { status: 503, data: { code: 'BROWSER_VIEWER_UNAVAILABLE' } },
    });
    jest.spyOn(dataService, 'getBrowserRunStatus').mockRejectedValue(unavailable);
    jest.spyOn(dataService, 'exchangeBrowserViewer').mockRejectedValue(unavailable);
    const onStartBrowser = jest.fn(() => true);
    const onEndSession = jest.fn(async () => undefined);
    const onStatusChange = jest.fn();
    renderPanel(
      null,
      onStartBrowser,
      undefined,
      'browser-run-1',
      undefined,
      onEndSession,
      false,
      undefined,
      false,
      false,
      onStatusChange,
    );
    fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_retry' }));
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(2));
    for (const [request] of jest.mocked(dataService.exchangeBrowserViewer).mock.calls) {
      expect(request).toEqual({ browserRunId: 'browser-run-1' });
    }
    expect(onStatusChange).not.toHaveBeenCalledWith('ended');
    expect(onStartBrowser).not.toHaveBeenCalled();
    expect(onEndSession).not.toHaveBeenCalled();
  });

  it('removes revoked Viewer access without closing or replacing the Browser', async () => {
    jest.useFakeTimers();
    const onStartBrowser = jest.fn(() => true);
    const onEndSession = jest.fn(async () => undefined);
    const onStatusChange = jest.fn();
    let view: ReturnType<typeof renderPanel> | undefined;
    try {
      view = renderPanel(
        null,
        onStartBrowser,
        undefined,
        'browser-run-1',
        undefined,
        onEndSession,
        false,
        undefined,
        false,
        false,
        onStatusChange,
      );
      const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
      const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');
      fireEvent.load(frame);
      await waitFor(() =>
        expect(postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'leaf-browser-viewer:connect' }),
          new URL(viewerUrl).origin,
        ),
      );
      const notify = (sessionId: string, code: string, origin = new URL(viewerUrl).origin) =>
        window.dispatchEvent(
          new MessageEvent('message', {
            origin,
            source: frame.contentWindow,
            data: { type: 'leaf-browser-viewer:access-revoked', sessionId, code },
          }),
        );
      act(() => notify('other-session', 'BROWSER_ACCESS_REVOKED'));
      act(() => notify('9be132f1-9543-4978-87b2-4a34ca6c3f75', 'UNTRUSTED_CODE'));
      act(() =>
        notify(
          '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          'BROWSER_ACCESS_REVOKED',
          'https://untrusted.test',
        ),
      );
      expect(screen.getByTestId('browser-viewer-frame')).toBeInTheDocument();
      act(() => notify('9be132f1-9543-4978-87b2-4a34ca6c3f75', 'BROWSER_ACCESS_REVOKED'));
      await screen.findByText('com_ui_browser_access_revoked');
      expect(screen.queryByTestId('browser-viewer-frame')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument();
      expect(
        view.queryClient.getQueryData([
          QueryKeys.browserRunStatus,
          'test-user',
          '',
          'conversation-1',
        ]),
      ).toEqual({ status: 'session-open' });
      await act(async () => jest.advanceTimersByTime(61 * 60_000));
      expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1);
      expect(onStartBrowser).not.toHaveBeenCalled();
      expect(onEndSession).not.toHaveBeenCalled();
      expect(onStatusChange).not.toHaveBeenCalledWith('ended');
    } finally {
      view?.unmount();
      jest.useRealTimers();
    }
  });

  it.each(['revoked', 'late-forbidden'])(
    'keeps %s Viewer access scoped to the original user and run',
    async (reason) => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const sessionA = '9be132f1-9543-4978-87b2-4a34ca6c3f75';
      const sessionB = '8be132f1-9543-4978-87b2-4a34ca6c3f75';
      const accessFor = (sessionId: string) => ({
        viewerToken: 'a'.repeat(43),
        sessionId,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        accessMode: 'read_only' as const,
      });
      let rejectOldExchange!: (error: Error) => void;
      const exchange = jest.spyOn(dataService, 'exchangeBrowserViewer');
      if (reason === 'revoked') exchange.mockResolvedValueOnce(accessFor(sessionA));
      else
        exchange.mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectOldExchange = reject;
            }),
        );
      exchange.mockResolvedValueOnce(accessFor(sessionB));
      const panel = (scope: string) => (
        <QueryClientProvider client={queryClient}>
          <BrowserViewerPanel
            conversationId={`conversation-${scope}`}
            browserRunId={`run-${scope}`}
            userId={`owner-${scope}`}
            createdAt={null}
            onClose={jest.fn()}
            onStartBrowser={jest.fn(() => true)}
            onReplyToAssistant={jest.fn()}
          />
        </QueryClientProvider>
      );
      const view = render(panel('A'));
      const oldFrame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
      const oldPost = jest.spyOn(oldFrame.contentWindow!, 'postMessage');
      fireEvent.load(oldFrame);
      await waitFor(() => expect(exchange).toHaveBeenCalledTimes(1));
      if (reason === 'revoked') {
        await waitFor(() =>
          expect(oldPost).toHaveBeenCalledWith(
            expect.objectContaining({ type: 'leaf-browser-viewer:connect', sessionId: sessionA }),
            new URL(viewerUrl).origin,
          ),
        );
        act(() =>
          window.dispatchEvent(
            new MessageEvent('message', {
              origin: new URL(viewerUrl).origin,
              source: oldFrame.contentWindow,
              data: {
                type: 'leaf-browser-viewer:access-revoked',
                sessionId: sessionA,
                code: 'BROWSER_ACCESS_REVOKED',
              },
            }),
          ),
        );
        await screen.findByText('com_ui_browser_access_revoked');
      }
      view.rerender(panel('B'));
      const newFrame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
      const newPost = jest.spyOn(newFrame.contentWindow!, 'postMessage');
      fireEvent.load(newFrame);
      await waitFor(() =>
        expect(newPost).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'leaf-browser-viewer:connect', sessionId: sessionB }),
          new URL(viewerUrl).origin,
        ),
      );
      if (reason === 'late-forbidden') {
        await act(async () =>
          rejectOldExchange(
            Object.assign(new Error('forbidden'), {
              response: { status: 403, data: { code: 'BROWSER_VIEWER_FORBIDDEN' } },
            }),
          ),
        );
        expect(
          queryClient.getQueryData([QueryKeys.browserRunStatus, 'owner-A', '', 'conversation-A']),
        ).toEqual({ status: 'idle' });
      }
      expect(screen.getByTestId('browser-viewer-frame')).toBe(newFrame);
      expect(screen.queryByText('com_ui_browser_access_revoked')).not.toBeInTheDocument();
      expect(screen.queryByText('com_ui_browser_access_denied')).not.toBeInTheDocument();
      expect(
        queryClient.getQueryData([QueryKeys.browserRunStatus, 'owner-B', '', 'conversation-B']),
      ).toEqual({ status: 'session-open' });
    },
  );

  it('does not offer Viewer retry when the server confirms an ended session after an exchange error', async () => {
    jest.spyOn(dataService, 'getBrowserRunStatus').mockResolvedValue({ status: 'ended' });
    jest.spyOn(dataService, 'exchangeBrowserViewer').mockRejectedValue(new Error('unavailable'));
    const onStatusChange = jest.fn();
    const onStartBrowser = jest.fn(() => true);
    renderPanel(
      null,
      onStartBrowser,
      undefined,
      'browser-run-1',
      undefined,
      undefined,
      false,
      undefined,
      false,
      false,
      onStatusChange,
    );
    const frame = await screen.findByTestId('browser-viewer-frame');
    fireEvent.load(frame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalled());
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('ended'));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument(),
    );
    expect(screen.queryByText('com_ui_browser_viewer_connection_error')).not.toBeInTheDocument();
    expect(screen.getAllByText('com_ui_browser_viewer_session_ended').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_cancel' }));
    const address = screen.getByTestId('browser-viewer-start-url');
    fireEvent.change(address, { target: { value: 'https://example.com' } });
    fireEvent.submit(address.closest('form')!);
    await waitFor(() => expect(onStartBrowser).toHaveBeenCalledWith('https://example.com/'));
  });

  it('opens a new run after the previous run ended in the same conversation', async () => {
    jest.spyOn(dataService, 'getBrowserRunStatus').mockResolvedValue({ status: 'ended' });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onStartBrowser = jest.fn(async () => true);
    const onStatusChange = jest.fn();
    const panel = (runId: string) => (
      <QueryClientProvider client={queryClient}>
        <BrowserViewerPanel
          conversationId="conversation-1"
          browserRunId={runId}
          userId="test-user"
          createdAt={null}
          onClose={jest.fn()}
          onStartBrowser={onStartBrowser}
          onReplyToAssistant={jest.fn()}
          onStatusChange={onStatusChange}
        />
      </QueryClientProvider>
    );
    const view = render(panel('old-run'));
    await screen.findByText('com_ui_browser_ended_title');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_open' }));
    await waitFor(() => expect(onStartBrowser).toHaveBeenCalledWith('https://duckduckgo.com/'));
    view.rerender(panel('new-run'));
    fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalled());
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('session-open'));
    expect(
      queryClient.getQueryData([QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1']),
    ).toEqual({ status: 'session-open' });
  });

  it.each(['dialog', 'address'])(
    'does not let a late %s open response overwrite a completed close',
    async (entry) => {
      jest.spyOn(dataService, 'getBrowserRunStatus').mockResolvedValue({ status: 'ended' });
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      let finishOpening!: (opened: boolean) => void;
      const onStartBrowser = jest.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finishOpening = resolve;
          }),
      );
      const onEndSession = jest.fn(async () => undefined);
      const view = render(
        <QueryClientProvider client={queryClient}>
          <BrowserViewerPanel
            conversationId="conversation-1"
            browserRunId="old-run"
            userId="test-user"
            createdAt={null}
            onClose={jest.fn()}
            onStartBrowser={onStartBrowser}
            onEndSession={onEndSession}
            onReplyToAssistant={jest.fn()}
          />
        </QueryClientProvider>,
      );
      await screen.findByText('com_ui_browser_ended_title');
      if (entry === 'dialog') {
        fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_open' }));
      } else {
        fireEvent.click(screen.getByRole('button', { name: 'com_ui_cancel' }));
        const address = screen.getByTestId('browser-viewer-start-url');
        fireEvent.change(address, { target: { value: 'https://example.com/' } });
        fireEvent.submit(address.closest('form')!);
      }
      await waitFor(() => expect(onStartBrowser).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
      fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
      await waitFor(() => expect(onEndSession).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(
          queryClient.getQueryData([QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1']),
        ).toEqual({ status: 'ended' }),
      );
      view.unmount();
      await act(async () => finishOpening(true));
      expect(
        queryClient.getQueryData([QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1']),
      ).toEqual({ status: 'ended' });
    },
  );

  it.each(['viewer', 'status', 'revocation'])(
    'does not let a late navigation response overwrite a %s lifecycle event',
    async (source) => {
      jest.spyOn(dataService, 'getBrowserRunStatus').mockResolvedValue({ status: 'session-open' });
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      let finishNavigation!: (opened: boolean) => void;
      const onStartBrowser = jest.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finishNavigation = resolve;
          }),
      );
      render(
        <QueryClientProvider client={queryClient}>
          <BrowserViewerPanel
            conversationId="conversation-1"
            browserRunId="same-run"
            userId="test-user"
            createdAt={null}
            onClose={jest.fn()}
            onStartBrowser={onStartBrowser}
            onReplyToAssistant={jest.fn()}
          />
        </QueryClientProvider>,
      );
      const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
      fireEvent.load(frame);
      await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1));
      const address = screen.getByTestId('browser-viewer-start-url');
      fireEvent.change(address, { target: { value: 'https://example.com/' } });
      fireEvent.submit(address.closest('form')!);
      await waitFor(() => expect(onStartBrowser).toHaveBeenCalledTimes(1));
      act(() =>
        source === 'status'
          ? queryClient.setQueryData(
              [QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1'],
              {
                status: 'ended',
              },
            )
          : window.dispatchEvent(
              new MessageEvent('message', {
                origin: new URL(viewerUrl).origin,
                source: frame.contentWindow,
                data: {
                  type:
                    source === 'revocation'
                      ? 'leaf-browser-viewer:access-revoked'
                      : 'leaf-browser-viewer:ended',
                  sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
                  ...(source === 'revocation' && { code: 'BROWSER_ACCESS_REVOKED' }),
                },
              }),
            ),
      );
      await act(async () => finishNavigation(true));
      expect(
        queryClient.getQueryData([QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1']),
      ).toEqual({ status: source === 'revocation' ? 'session-open' : 'ended' });
    },
  );

  it('does not let a late Viewer exchange resurrect a server-confirmed ended session', async () => {
    jest.spyOn(dataService, 'getBrowserRunStatus').mockResolvedValue({ status: 'session-open' });
    let finishExchange!: (
      value: Awaited<ReturnType<typeof dataService.exchangeBrowserViewer>>,
    ) => void;
    jest.spyOn(dataService, 'exchangeBrowserViewer').mockReturnValue(
      new Promise((resolve) => {
        finishExchange = resolve;
      }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onStatusChange = jest.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <BrowserViewerPanel
          conversationId="conversation-1"
          browserRunId="browser-run-1"
          userId="test-user"
          createdAt={null}
          onClose={jest.fn()}
          onStartBrowser={jest.fn()}
          onReplyToAssistant={jest.fn()}
          onStatusChange={onStatusChange}
        />
      </QueryClientProvider>,
    );
    fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1));
    act(() =>
      queryClient.setQueryData([QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1'], {
        status: 'ended',
      }),
    );
    await act(async () =>
      finishExchange({
        viewerToken: 'a'.repeat(43),
        sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        accessMode: 'read_only',
      }),
    );
    expect(
      queryClient.getQueryData([QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1']),
    ).toEqual({ status: 'ended' });
    expect(onStatusChange).toHaveBeenLastCalledWith('ended');
  });

  it('lets the server ended state retire a stale connected Viewer', async () => {
    jest.spyOn(dataService, 'getBrowserRunStatus').mockResolvedValue({ status: 'session-open' });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onStatusChange = jest.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <BrowserViewerPanel
          conversationId="conversation-1"
          browserRunId="browser-run-1"
          userId="test-user"
          createdAt={null}
          onClose={jest.fn()}
          onStartBrowser={jest.fn(() => true)}
          onStatusChange={onStatusChange}
          onReplyToAssistant={jest.fn(() => true)}
        />
      </QueryClientProvider>,
    );
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    fireEvent.load(frame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1));
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:connected',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      ),
    );
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('connected'));

    act(() =>
      queryClient.setQueryData([QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1'], {
        status: 'ended',
      }),
    );
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('ended'));
    expect(await screen.findByText('com_ui_browser_ended_title')).toBeInTheDocument();
  });

  it('ignores a stale lifecycle poll that finishes after Browser close', async () => {
    let resolveInitialStatus!: (value: { status: 'session-open' }) => void;
    const initialStatus = new Promise<{ status: 'session-open' }>((resolve) => {
      resolveInitialStatus = resolve;
    });
    const getStatus = jest
      .spyOn(dataService, 'getBrowserRunStatus')
      .mockImplementationOnce(() => initialStatus)
      .mockResolvedValue({ status: 'ended' });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onEndSession = jest.fn().mockResolvedValue(undefined);
    const onStatusChange = jest.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <BrowserViewerPanel
          conversationId="conversation-1"
          browserRunId="browser-run-1"
          userId="test-user"
          createdAt={null}
          onClose={jest.fn()}
          onEndSession={onEndSession}
          onStartBrowser={jest.fn(() => true)}
          onStatusChange={onStatusChange}
          onReplyToAssistant={jest.fn(() => true)}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(getStatus).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
    await waitFor(() => expect(onEndSession).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('ended'));

    await act(async () => {
      resolveInitialStatus({ status: 'session-open' });
      await initialStatus;
    });
    expect(
      queryClient.getQueryData([QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1']),
    ).toMatchObject({ status: 'ended' });
  });

  it('shows viewport capture errors without ending the browser session and clears them on a live frame', async () => {
    jest.spyOn(dataService, 'getBrowserRunStatus').mockResolvedValue({ status: 'session-open' });
    const onStatusChange = jest.fn();
    renderPanel(
      null,
      undefined,
      undefined,
      'browser-run-1',
      undefined,
      undefined,
      false,
      undefined,
      false,
      false,
      onStatusChange,
    );
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    fireEvent.load(frame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1));
    const sessionId = '9be132f1-9543-4978-87b2-4a34ca6c3f75';
    const send = (
      data: unknown,
      origin = new URL(viewerUrl).origin,
      source = frame.contentWindow,
    ) => window.dispatchEvent(new MessageEvent('message', { origin, source, data }));
    const errorAt = new Date().toISOString();

    act(() => send({ type: 'leaf-browser-viewer:connected', sessionId }));
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('connected'));

    act(() =>
      send({
        type: 'leaf-browser-viewer:viewport-state',
        sessionId,
        state: 'error',
        error_code: 'BROWSER_VIEWPORT_CAPTURE_FAILED',
        at: errorAt,
      }),
    );
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('error'));
    expect(
      screen.getByRole('status', { name: 'com_ui_browser_viewer_capture_error' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('com_ui_browser_ended_title')).not.toBeInTheDocument();
    expect(screen.getByTestId('browser-takeover-button')).toBeDisabled();
    expect(screen.getByText('com_ui_browser_viewer_capture_error')).toBeInTheDocument();
    act(() =>
      send({
        type: 'leaf-browser-viewer:viewport-state',
        sessionId,
        state: 'live',
        at: new Date(Date.parse(errorAt) - 1).toISOString(),
      }),
    );
    expect(onStatusChange).toHaveBeenLastCalledWith('error');

    act(() =>
      send({ type: 'leaf-browser-viewer:viewport-state', sessionId, state: 'live', at: 'invalid' }),
    );
    expect(onStatusChange).toHaveBeenLastCalledWith('error');
    act(() =>
      send({
        type: 'leaf-browser-viewer:viewport-state',
        sessionId: '8be132f1-9543-4978-87b2-4a34ca6c3f75',
        state: 'live',
        at: new Date().toISOString(),
      }),
    );
    expect(onStatusChange).toHaveBeenLastCalledWith('error');
    act(() =>
      send(
        {
          type: 'leaf-browser-viewer:viewport-state',
          sessionId,
          state: 'live',
          at: new Date().toISOString(),
        },
        'https://attacker.example',
      ),
    );
    expect(onStatusChange).toHaveBeenLastCalledWith('error');
    act(() =>
      send(
        {
          type: 'leaf-browser-viewer:viewport-state',
          sessionId,
          state: 'live',
          at: new Date().toISOString(),
        },
        new URL(viewerUrl).origin,
        window,
      ),
    );
    expect(onStatusChange).toHaveBeenLastCalledWith('error');

    act(() =>
      send({
        type: 'leaf-browser-viewer:viewport-state',
        sessionId,
        state: 'live',
        at: new Date().toISOString(),
      }),
    );
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('connected'));
    expect(screen.getByTestId('browser-takeover-button')).toBeEnabled();
  });

  it('keeps the viewer available when ending its browser fails', async () => {
    const onClose = jest.fn();
    const onEnd = jest.fn().mockRejectedValue(new Error('cleanup failed'));
    renderPanel(null, undefined, undefined, 'browser-run-1', onClose, onEnd);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
    expect(onEnd).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_browser_viewer_end_error');
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('browser-viewer-frame')).toBeInTheDocument();
  });

  it('allows explicit session recovery after Viewer access fails without auto-opening', async () => {
    jest
      .mocked(dataService.exchangeBrowserViewer)
      .mockRejectedValue({ response: { status: 403, data: { code: 'BROWSER_VIEWER_FORBIDDEN' } } });
    jest.mocked(dataService.getBrowserRunStatus).mockResolvedValue({ status: 'session-open' });
    const recover = jest.fn().mockResolvedValue(false);
    const start = jest.fn(() => true);
    renderPanel(
      null,
      start,
      undefined,
      'browser-run-1',
      undefined,
      undefined,
      false,
      undefined,
      false,
      false,
      undefined,
      recover,
    );
    fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
    await screen.findByText('com_ui_browser_access_denied');
    expect(recover).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('browser-viewer-start-url'), {
      target: { value: 'https://example.com/' },
    });
    fireEvent.click(screen.getByTestId('browser-reconnect-button'));
    fireEvent.click(await screen.findByTestId('browser-confirm-reconnect'));
    await waitFor(() => expect(recover).toHaveBeenCalledWith('https://example.com/'));
    expect(start).not.toHaveBeenCalled();
    expect(await screen.findByText('com_ui_browser_reconnect_error')).toBeInTheDocument();
  });

  it.each([
    { status: 403, code: 'BROWSER_VIEWER_FORBIDDEN' },
    { status: 503, code: 'BROWSER_VIEWER_UNAVAILABLE' },
  ])(
    'offers a fresh run only after conversation status confirms idle when Viewer returns $status',
    async ({ status, code }) => {
      jest.mocked(dataService.exchangeBrowserViewer).mockRejectedValueOnce({
        response: { status, data: { code } },
      });
      jest.mocked(dataService.getBrowserRunStatus).mockResolvedValue({ status: 'idle' });
      const startCurrent = jest.fn(() => true);
      const startNew = jest.fn(() => true);
      const startAfterUnknown = jest.fn(() => true);
      const close = jest.spyOn(dataService, 'closeBrowserRun');
      const navigate = jest.spyOn(dataService, 'navigateBrowserRun');
      renderPanel(
        null,
        startCurrent,
        undefined,
        'stale-run',
        undefined,
        undefined,
        false,
        undefined,
        false,
        false,
        undefined,
        undefined,
        startNew,
        startAfterUnknown,
      );

      fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
      await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1));
      expect(await screen.findByTestId('browser-viewer-open-new-button')).toBeEnabled();
      expect(startAfterUnknown).not.toHaveBeenCalled();

      fireEvent.change(screen.getByTestId('browser-viewer-start-url'), {
        target: { value: 'https://example.com' },
      });
      fireEvent.click(screen.getByTestId('browser-viewer-open-new-button'));

      await waitFor(() =>
        expect(startAfterUnknown).toHaveBeenCalledWith('https://example.com/', 'stale-run'),
      );
      expect(dataService.getBrowserRunStatus).toHaveBeenCalledTimes(2);
      expect(startCurrent).not.toHaveBeenCalled();
      expect(startNew).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    },
  );

  it('keeps the confirmed ended flow when the independent status query says idle', async () => {
    jest.mocked(dataService.exchangeBrowserViewer).mockRejectedValueOnce({
      response: { status: 410, data: { code: 'BROWSER_SESSION_ENDED' } },
    });
    jest.mocked(dataService.getBrowserRunStatus).mockResolvedValue({ status: 'idle' });
    const startNew = jest.fn(() => true);
    const startAfterUnknown = jest.fn(() => true);
    renderPanel(
      null,
      jest.fn(() => true),
      undefined,
      'confirmed-ended-run',
      undefined,
      undefined,
      false,
      undefined,
      false,
      false,
      undefined,
      undefined,
      startNew,
      startAfterUnknown,
    );

    fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
    expect(await screen.findByText('com_ui_browser_ended_title')).toBeInTheDocument();
    expect(screen.queryByTestId('browser-viewer-open-new-button')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_open' }));

    await waitFor(() => expect(startNew).toHaveBeenCalledWith('https://duckduckgo.com/'));
    expect(startAfterUnknown).not.toHaveBeenCalled();
  });

  it('waits for current auth-session status instead of reusing a cached idle result', async () => {
    jest.mocked(dataService.exchangeBrowserViewer).mockRejectedValueOnce({
      response: { status: 403, data: { code: 'BROWSER_VIEWER_FORBIDDEN' } },
    });
    let finishStatus!: (
      status: Awaited<ReturnType<typeof dataService.getBrowserRunStatus>>,
    ) => void;
    jest.mocked(dataService.getBrowserRunStatus).mockReturnValueOnce(
      new Promise((resolve) => {
        finishStatus = resolve;
      }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData([QueryKeys.browserRunStatus, 'test-user', '3', 'conversation-1'], {
      status: 'idle',
    });
    render(
      <QueryClientProvider client={queryClient}>
        <BrowserViewerPanel
          conversationId="conversation-1"
          browserRunId="stale-run"
          authSessionScope="3"
          userId="test-user"
          createdAt={null}
          onClose={jest.fn()}
          onStartBrowser={jest.fn(() => true)}
          onStartNewBrowser={jest.fn(() => true)}
          onStartNewBrowserForUnconfirmedRun={jest.fn(() => true)}
          onReplyToAssistant={jest.fn(() => true)}
        />
      </QueryClientProvider>,
    );

    fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
    await waitFor(() => expect(dataService.getBrowserRunStatus).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('browser-viewer-open-new-button')).not.toBeInTheDocument();

    await act(async () => finishStatus({ status: 'idle' }));
    expect(await screen.findByTestId('browser-viewer-open-new-button')).toBeEnabled();
  });

  it('retires a pending start and status scope when the same identity is republished', async () => {
    let finishOldStart!: (opened: boolean) => void;
    const oldStart = new Promise<boolean>((resolve) => {
      finishOldStart = resolve;
    });
    const start = jest.fn().mockReturnValueOnce(oldStart).mockReturnValue(true);
    const attempt = captureAuthAttempt();
    const oldIdentity = capturePublishedAuthIdentity();
    expect(oldIdentity).not.toBeNull();
    const oldIdentityScope = createBrowserIdentityScope({
      userId: 'test-user',
      provider: 'local',
      authAttempt: attempt,
      publishedAuthIdentity: oldIdentity,
      leafSessionSnapshot: '',
    });
    const oldStatusKey = createBrowserRunStatusQueryKey(
      'test-user',
      oldIdentityScope.key,
      'conversation-1',
    );
    const { queryClient, rerenderWithCurrentIdentity } = renderIdentityScopedPanel({
      conversationId: 'conversation-1',
      browserRunId: undefined,
      userId: 'test-user',
      createdAt: null,
      onClose: jest.fn(),
      onStartBrowser: start,
      onStartNewBrowser: jest.fn(() => true),
      onReplyToAssistant: jest.fn(() => true),
    });

    await waitFor(() => expect(queryClient.getQueryData(oldStatusKey)).toEqual({ status: 'idle' }));
    const address = screen.getByTestId('browser-viewer-start-url');
    fireEvent.change(address, { target: { value: 'https://example.com/' } });
    fireEvent.submit(address.closest('form')!);
    await waitFor(() => expect(start).toHaveBeenCalledTimes(1));

    let newIdentity = capturePublishedAuthIdentity();
    act(() => {
      expect(retirePublishedAuthIdentity(attempt)).toBe(true);
      newIdentity = publishAuthIdentity(attempt, 'test-user', 'local');
    });
    expect(newIdentity).not.toBeNull();
    expect(newIdentity!.revision).toBeGreaterThan(oldIdentity!.revision);
    rerenderWithCurrentIdentity();

    const newIdentityScope = createBrowserIdentityScope({
      userId: 'test-user',
      provider: 'local',
      authAttempt: attempt,
      publishedAuthIdentity: newIdentity,
      leafSessionSnapshot: '',
    });
    const newStatusKey = createBrowserRunStatusQueryKey(
      'test-user',
      newIdentityScope.key,
      'conversation-1',
    );
    expect(newStatusKey).not.toEqual(oldStatusKey);
    await waitFor(() => expect(queryClient.getQueryData(newStatusKey)).toEqual({ status: 'idle' }));
    await waitFor(() => expect(address).toBeEnabled());
    fireEvent.submit(address.closest('form')!);
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(queryClient.getQueryData(newStatusKey)).toEqual({ status: 'session-open' }),
    );

    await act(async () => finishOldStart(true));
    expect(queryClient.getQueryData(oldStatusKey)).toEqual({ status: 'idle' });
    expect(queryClient.getQueryData(newStatusKey)).toEqual({ status: 'session-open' });
  });

  it('resets close ownership and status query when the same identity is republished', async () => {
    let finishOldClose!: () => void;
    let finishNewClose!: () => void;
    const oldClose = new Promise<void>((resolve) => {
      finishOldClose = resolve;
    });
    const newClose = new Promise<void>((resolve) => {
      finishNewClose = resolve;
    });
    const end = jest.fn().mockReturnValueOnce(oldClose).mockReturnValueOnce(newClose);
    const attempt = captureAuthAttempt();
    const oldIdentity = capturePublishedAuthIdentity();
    expect(oldIdentity).not.toBeNull();
    const oldIdentityScope = createBrowserIdentityScope({
      userId: 'test-user',
      provider: 'local',
      authAttempt: attempt,
      publishedAuthIdentity: oldIdentity,
      leafSessionSnapshot: '',
    });
    const oldStatusKey = createBrowserRunStatusQueryKey(
      'test-user',
      oldIdentityScope.key,
      'conversation-1',
    );
    const { queryClient, rerenderWithCurrentIdentity } = renderIdentityScopedPanel({
      conversationId: 'conversation-1',
      browserRunId: 'run-1',
      userId: 'test-user',
      createdAt: null,
      onClose: jest.fn(),
      onEndSession: end,
      onStartBrowser: jest.fn(() => true),
      onStartNewBrowser: jest.fn(() => true),
      onReplyToAssistant: jest.fn(() => true),
    });

    await waitFor(() => expect(queryClient.getQueryData(oldStatusKey)).toEqual({ status: 'idle' }));
    const oldFrame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    fireEvent.load(oldFrame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
    await waitFor(() => expect(end).toHaveBeenCalledTimes(1));
    expect(queryClient.getQueryData(oldStatusKey)).toEqual({ status: 'ending' });

    let newIdentity = capturePublishedAuthIdentity();
    act(() => {
      expect(retirePublishedAuthIdentity(attempt)).toBe(true);
      newIdentity = publishAuthIdentity(attempt, 'test-user', 'local');
    });
    expect(newIdentity).not.toBeNull();
    expect(newIdentity!.revision).toBeGreaterThan(oldIdentity!.revision);
    rerenderWithCurrentIdentity();

    const newIdentityScope = createBrowserIdentityScope({
      userId: 'test-user',
      provider: 'local',
      authAttempt: attempt,
      publishedAuthIdentity: newIdentity,
      leafSessionSnapshot: '',
    });
    const newStatusKey = createBrowserRunStatusQueryKey(
      'test-user',
      newIdentityScope.key,
      'conversation-1',
    );
    expect(newStatusKey).not.toEqual(oldStatusKey);
    await waitFor(() => expect(queryClient.getQueryData(newStatusKey)).toEqual({ status: 'idle' }));

    const currentFrame = screen.getByTestId('browser-viewer-frame');
    expect(currentFrame).not.toBe(oldFrame);
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: oldFrame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:ended',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      ),
    );
    expect(screen.queryByText('com_ui_browser_ended_title')).not.toBeInTheDocument();

    jest.mocked(dataService.getBrowserRunStatus).mockResolvedValue({ status: 'ended' });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
    await waitFor(() => expect(end).toHaveBeenCalledTimes(2));
    expect(queryClient.getQueryData(newStatusKey)).toEqual({ status: 'ending' });

    await act(async () => finishOldClose());
    expect(queryClient.getQueryData(newStatusKey)).toEqual({ status: 'ending' });
    await act(async () => finishNewClose());
    expect(queryClient.getQueryData(newStatusKey)).toEqual({ status: 'ended' });
  });

  it('keeps the idle gate available across a normal auth token refresh', async () => {
    jest.mocked(dataService.exchangeBrowserViewer).mockRejectedValueOnce({
      response: { status: 403, data: { code: 'BROWSER_VIEWER_FORBIDDEN' } },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Harness = () => {
      const [tokenRevision, setTokenRevision] = useState(0);
      return (
        <QueryClientProvider client={queryClient}>
          <button
            data-testid="refresh-auth-token"
            onClick={() => setTokenRevision((revision) => revision + 1)}
          />
          <output data-testid="token-revision">{tokenRevision}</output>
          <BrowserViewerPanel
            conversationId="conversation-1"
            browserRunId="stale-run"
            hasUnconfirmedRuns
            authSessionScope={String(captureAuthAttempt())}
            userId="test-user"
            createdAt={null}
            onClose={jest.fn()}
            onStartBrowser={jest.fn(() => true)}
            onStartNewBrowser={jest.fn(() => true)}
            onStartNewBrowserForUnconfirmedRun={jest.fn(() => true)}
            onReplyToAssistant={jest.fn()}
          />
        </QueryClientProvider>
      );
    };

    render(<Harness />);
    fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
    const openNew = await screen.findByTestId('browser-viewer-open-new-button');
    expect(dataService.getBrowserRunStatus).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('refresh-auth-token'));

    expect(await screen.findByTestId('token-revision')).toHaveTextContent('1');
    expect(screen.getByTestId('browser-viewer-open-new-button')).toBeEnabled();
    expect(screen.getByTestId('browser-viewer-open-new-button')).toBe(openNew);
    expect(dataService.getBrowserRunStatus).toHaveBeenCalledTimes(1);
    expect(screen.getByText('com_ui_browser_viewer_previous_unconfirmed')).toBeInTheDocument();
  });

  it('does not let an earlier auth scope idle response unlock the current scope', async () => {
    jest.mocked(dataService.exchangeBrowserViewer).mockRejectedValueOnce({
      response: { status: 403, data: { code: 'BROWSER_VIEWER_FORBIDDEN' } },
    });
    const statusResolvers: Array<
      (status: Awaited<ReturnType<typeof dataService.getBrowserRunStatus>>) => void
    > = [];
    jest.mocked(dataService.getBrowserRunStatus).mockImplementation(
      () =>
        new Promise((resolve) => {
          statusResolvers.push(resolve);
        }),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Harness = () => {
      const [authSessionScope, setAuthSessionScope] = useState('auth-attempt-old');
      return (
        <QueryClientProvider client={queryClient}>
          <button
            data-testid="change-auth-scope"
            onClick={() => setAuthSessionScope('auth-attempt-current')}
          />
          <BrowserViewerPanel
            conversationId="conversation-1"
            browserRunId="stale-run"
            authSessionScope={authSessionScope}
            userId="test-user"
            createdAt={null}
            onClose={jest.fn()}
            onStartBrowser={jest.fn(() => true)}
            onStartNewBrowser={jest.fn(() => true)}
            onStartNewBrowserForUnconfirmedRun={jest.fn(() => true)}
            onReplyToAssistant={jest.fn()}
          />
        </QueryClientProvider>
      );
    };

    render(<Harness />);
    await waitFor(() => expect(dataService.getBrowserRunStatus).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('change-auth-scope'));
    fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
    await waitFor(() => expect(dataService.getBrowserRunStatus).toHaveBeenCalledTimes(2));

    await act(async () => statusResolvers[0]({ status: 'idle' }));
    expect(screen.queryByTestId('browser-viewer-open-new-button')).not.toBeInTheDocument();

    await act(async () => statusResolvers[1]({ status: 'idle' }));
    expect(await screen.findByTestId('browser-viewer-open-new-button')).toBeEnabled();
  });

  it.each([
    { status: 403, code: 'BROWSER_VIEWER_FORBIDDEN' },
    { status: 503, code: 'BROWSER_VIEWER_UNAVAILABLE' },
  ])(
    'starts a fresh run after Viewer $status without losing the mounted form or controls',
    async ({ status, code }) => {
      jest.mocked(dataService.exchangeBrowserViewer).mockRejectedValueOnce({
        response: { status, data: { code } },
      });
      jest.mocked(dataService.getBrowserRunStatus).mockResolvedValue({ status: 'idle' });
      const begin = jest.spyOn(dataService, 'beginBrowserRun').mockResolvedValue({
        runId: 'fresh-run',
        openedAt: '2026-12-08T00:00:00Z',
        sessionLifetime: 'until_closed',
        policyRevision: 'rev-1',
      });
      const navigate = jest.spyOn(dataService, 'navigateBrowserRun');
      const close = jest.spyOn(dataService, 'closeBrowserRun');
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const startCurrent = jest.fn(() => true);
      const Harness = () => {
        const [browserRunId, setBrowserRunId] = useState('stale-run');
        const [hasUnconfirmedRuns, setHasUnconfirmedRuns] = useState(false);
        const startFreshRun = async (url: string, _previousRunId: string) => {
          const run = await dataService.beginBrowserRun({ conversationId: 'conversation-1', url });
          setBrowserRunId(run.runId);
          setHasUnconfirmedRuns(true);
          return true;
        };

        return (
          <QueryClientProvider client={queryClient}>
            <BrowserViewerPanel
              conversationId="conversation-1"
              browserRunId={browserRunId}
              hasUnconfirmedRuns={hasUnconfirmedRuns}
              authSessionScope="2"
              userId="test-user"
              createdAt={null}
              onClose={jest.fn()}
              onStartBrowser={startCurrent}
              onStartNewBrowser={jest.fn(() => true)}
              onStartNewBrowserForUnconfirmedRun={startFreshRun}
              onReplyToAssistant={jest.fn(() => true)}
            />
          </QueryClientProvider>
        );
      };

      render(<Harness />);
      const input = await screen.findByTestId('browser-viewer-start-url');
      const panel = screen.getByTestId('browser-viewer-panel');
      panel.scrollTop = 144;
      fireEvent.change(input, { target: { value: 'https://example.com' } });
      fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
      await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1));

      fireEvent.click(await screen.findByTestId('browser-viewer-open-new-button'));

      await waitFor(() =>
        expect(begin).toHaveBeenCalledWith({
          conversationId: 'conversation-1',
          url: 'https://example.com/',
        }),
      );
      expect(
        await screen.findByText('com_ui_browser_viewer_previous_unconfirmed'),
      ).toBeInTheDocument();
      expect(screen.getByTestId('browser-viewer-start-url')).toBe(input);
      expect(screen.getByTestId('browser-viewer-start-url')).toHaveValue('https://example.com');
      expect(screen.getByTestId('browser-viewer-panel')).toBe(panel);
      expect(screen.getByTestId('browser-viewer-panel').scrollTop).toBe(144);
      expect(startCurrent).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      fireEvent.change(screen.getByTestId('browser-viewer-start-url'), {
        target: { value: 'https://example.org' },
      });
      fireEvent.submit(screen.getByTestId('browser-viewer-start-url').closest('form')!);
      await waitFor(() => expect(startCurrent).toHaveBeenCalledWith('https://example.org/'));
    },
  );

  it.each([403, 503])(
    'does not open a fresh run when the explicit status refetch returns %s',
    async (status) => {
      jest
        .mocked(dataService.getBrowserRunStatus)
        .mockResolvedValueOnce({ status: 'idle' })
        .mockRejectedValueOnce({
          response: { status, data: { code: 'BROWSER_STATUS_UNAVAILABLE' } },
        });
      const startAfterUnknown = jest.fn(() => true);
      renderPanel(
        null,
        jest.fn(() => true),
        undefined,
        'stale-run',
        undefined,
        undefined,
        false,
        undefined,
        false,
        false,
        undefined,
        undefined,
        jest.fn(() => true),
        startAfterUnknown,
      );
      const openNew = await screen.findByTestId('browser-viewer-open-new-button');
      fireEvent.click(openNew);

      await waitFor(() => expect(dataService.getBrowserRunStatus).toHaveBeenCalledTimes(2));
      expect(startAfterUnknown).not.toHaveBeenCalled();
      expect(screen.queryByTestId('browser-viewer-open-new-button')).not.toBeInTheDocument();
    },
  );

  it.each(['ending', 'error'] as const)(
    'does not offer fresh start while server status is %s',
    async (status) => {
      jest.mocked(dataService.getBrowserRunStatus).mockResolvedValue({ status });
      const startAfterUnknown = jest.fn(() => true);
      renderPanel(
        null,
        jest.fn(() => true),
        undefined,
        'stale-run',
        undefined,
        undefined,
        false,
        undefined,
        false,
        false,
        undefined,
        undefined,
        jest.fn(() => true),
        startAfterUnknown,
      );

      await waitFor(() =>
        expect(dataService.getBrowserRunStatus).toHaveBeenCalledWith(
          'conversation-1',
          expect.anything(),
        ),
      );
      expect(screen.queryByTestId('browser-viewer-open-new-button')).not.toBeInTheDocument();
      expect(startAfterUnknown).not.toHaveBeenCalled();
    },
  );

  it('singleflights repeated explicit fresh-start clicks', async () => {
    jest.mocked(dataService.getBrowserRunStatus).mockResolvedValue({ status: 'idle' });
    const startAfterUnknown = jest.fn(() => true);
    renderPanel(
      null,
      jest.fn(() => true),
      undefined,
      'stale-run',
      undefined,
      undefined,
      false,
      undefined,
      false,
      false,
      undefined,
      undefined,
      jest.fn(() => true),
      startAfterUnknown,
    );
    const openNew = await screen.findByTestId('browser-viewer-open-new-button');
    fireEvent.click(openNew);
    fireEvent.click(openNew);

    await waitFor(() => expect(startAfterUnknown).toHaveBeenCalledTimes(1));
    expect(dataService.getBrowserRunStatus).toHaveBeenCalledTimes(2);
  });

  it('ignores a fresh-start status response after the conversation scope changes', async () => {
    let finishStatusRefetch!: (value: { status: 'idle' }) => void;
    let firstConversationCalls = 0;
    jest.mocked(dataService.getBrowserRunStatus).mockImplementation((conversationId) => {
      if (conversationId === 'conversation-1' && firstConversationCalls++ > 0) {
        return new Promise((resolve) => {
          finishStatusRefetch = resolve;
        });
      }
      return Promise.resolve({ status: 'idle' });
    });
    const startAfterUnknown = jest.fn(() => true);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const Harness = () => {
      const [conversationId, setConversationId] = useState('conversation-1');
      return (
        <QueryClientProvider client={queryClient}>
          <button
            data-testid="change-browser-conversation"
            onClick={() => setConversationId('conversation-2')}
          />
          <BrowserViewerPanel
            conversationId={conversationId}
            browserRunId="stale-run"
            userId="test-user"
            authSessionScope="7"
            createdAt={null}
            onClose={jest.fn()}
            onStartBrowser={jest.fn(() => true)}
            onStartNewBrowser={jest.fn(() => true)}
            onStartNewBrowserForUnconfirmedRun={startAfterUnknown}
            onReplyToAssistant={jest.fn()}
          />
        </QueryClientProvider>
      );
    };
    render(<Harness />);
    fireEvent.click(await screen.findByTestId('browser-viewer-open-new-button'));
    await waitFor(() => expect(firstConversationCalls).toBe(2));
    fireEvent.click(screen.getByTestId('change-browser-conversation'));
    await act(async () => finishStatusRefetch({ status: 'idle' }));

    expect(startAfterUnknown).not.toHaveBeenCalled();
  });

  it('keeps the previous unknown run notice visible for the scoped Browser panel', async () => {
    renderPanel(
      null,
      undefined,
      undefined,
      'current-run',
      undefined,
      undefined,
      false,
      undefined,
      false,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      '7',
      true,
    );

    expect(
      await screen.findByText('com_ui_browser_viewer_previous_unconfirmed'),
    ).toBeInTheDocument();
  });

  it('offers a confirmed session reconnect and preserves the current URL', async () => {
    const onReconnectBrowserSession = jest.fn().mockResolvedValue(true);
    renderPanel(
      null,
      undefined,
      undefined,
      'browser-run-1',
      undefined,
      undefined,
      false,
      undefined,
      false,
      false,
      undefined,
      onReconnectBrowserSession,
    );
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.load(frame);
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'leaf-browser-viewer:connect' }),
        new URL(viewerUrl).origin,
      ),
    );

    const sessionId = '9be132f1-9543-4978-87b2-4a34ca6c3f75';
    const viewerMessage = (data: Record<string, unknown>) => {
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: new URL(viewerUrl).origin,
            source: frame.contentWindow,
            data: { ...data, sessionId },
          }),
        );
      });
    };
    viewerMessage({ type: 'leaf-browser-viewer:connected' });
    viewerMessage({ type: 'leaf-browser-viewer:location', url: 'https://example.com/demo' });
    expect(screen.getByTestId('browser-reconnect-button')).toBeInTheDocument();
    viewerMessage({ type: 'leaf-browser-viewer:stream-failed' });

    await screen.findByText('com_ui_browser_viewer_connection_error');
    fireEvent.click(screen.getByTestId('browser-reconnect-button'));
    expect(await screen.findByText('com_ui_browser_reconnect_description')).toBeInTheDocument();
    expect(onReconnectBrowserSession).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_cancel' }));
    expect(onReconnectBrowserSession).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('browser-reconnect-button'));
    fireEvent.click(screen.getByTestId('browser-confirm-reconnect'));
    await waitFor(() =>
      expect(onReconnectBrowserSession).toHaveBeenCalledWith('https://example.com/demo'),
    );
    expect(onReconnectBrowserSession).toHaveBeenCalledTimes(1);
  });

  it('keeps the Browser in an error state when the current run cannot be reconnected', async () => {
    const onReconnectBrowserSession = jest.fn().mockResolvedValue(false);
    jest.mocked(dataService.exchangeBrowserViewer).mockRejectedValueOnce(new Error('offline'));
    renderPanel(
      null,
      undefined,
      undefined,
      'browser-run-1',
      undefined,
      undefined,
      false,
      undefined,
      false,
      false,
      undefined,
      onReconnectBrowserSession,
    );
    fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
    await screen.findByRole('alert');

    fireEvent.click(screen.getByTestId('browser-reconnect-button'));
    fireEvent.click(screen.getByTestId('browser-confirm-reconnect'));
    await waitFor(() => expect(onReconnectBrowserSession).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('com_ui_browser_reconnect_error')).toBeInTheDocument();
    expect(screen.getByTestId('browser-viewer-start-url')).toBeDisabled();
    expect((screen.getByTestId('browser-viewer-frame') as HTMLIFrameElement).inert).toBe(true);
  });

  it.each(['conversation-1', 'conversation-2'])(
    'does not put an old recovery error on a replacement run in %s',
    async (conversationId) => {
      let finish!: (success: boolean) => void;
      const recover = jest.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      );
      jest.mocked(dataService.exchangeBrowserViewer).mockRejectedValueOnce(new Error('offline'));
      const view = renderPanel(
        null,
        undefined,
        undefined,
        'browser-run-1',
        undefined,
        undefined,
        false,
        undefined,
        false,
        false,
        undefined,
        recover,
      );
      fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
      await screen.findByRole('alert');
      fireEvent.click(screen.getByTestId('browser-reconnect-button'));
      fireEvent.click(screen.getByTestId('browser-confirm-reconnect'));
      await waitFor(() => expect(recover).toHaveBeenCalledTimes(1));
      view.rerender(
        <QueryClientProvider client={view.queryClient}>
          <BrowserViewerPanel
            conversationId={conversationId}
            browserRunId="replacement-run"
            userId="test-user"
            createdAt={null}
            onClose={jest.fn()}
            onStartBrowser={jest.fn(() => true)}
            onReplyToAssistant={jest.fn(() => true)}
            onReconnectBrowserSession={recover}
          />
        </QueryClientProvider>,
      );
      await act(async () => finish(false));
      expect(screen.queryByText('com_ui_browser_reconnect_error')).not.toBeInTheDocument();
    },
  );

  it.each([
    ['conversation-1', 'resolved'],
    ['conversation-1', 'rejected'],
    ['conversation-2', 'resolved'],
    ['conversation-2', 'rejected'],
  ])('ignores an old Close %s/%s after replacing the run', async (conversationId, outcome) => {
    let finish!: () => void;
    let fail!: (error: Error) => void;
    const end = jest.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    let finishReplacement!: () => void;
    const endReplacement = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishReplacement = resolve;
        }),
    );
    jest.mocked(dataService.getBrowserRunStatus).mockResolvedValue({ status: 'session-open' });
    const view = renderPanel(null, undefined, undefined, 'browser-run-1', undefined, end);
    await waitFor(() => expect(dataService.getBrowserRunStatus).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
    await waitFor(() => expect(end).toHaveBeenCalledTimes(1));

    view.rerender(
      <QueryClientProvider client={view.queryClient}>
        <BrowserViewerPanel
          conversationId={conversationId}
          browserRunId="replacement-run"
          userId="test-user"
          createdAt={null}
          onClose={jest.fn()}
          onEndSession={endReplacement}
          onStartBrowser={jest.fn(() => true)}
          onReplyToAssistant={jest.fn(() => true)}
        />
      </QueryClientProvider>,
    );
    const replacementKey = [QueryKeys.browserRunStatus, 'test-user', '', conversationId];
    act(() => view.queryClient.setQueryData(replacementKey, { status: 'session-open' }));
    await waitFor(() => expect(screen.getByTestId('browser-viewer-start-url')).toBeEnabled());
    const replacementFrame = (await screen.findByTestId(
      'browser-viewer-frame',
    )) as HTMLIFrameElement;
    expect(replacementFrame.inert).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
    await waitFor(() => expect(endReplacement).toHaveBeenCalledTimes(1));
    await act(async () => {
      if (outcome === 'resolved') finish();
      else fail(new Error('old cleanup failed'));
    });
    expect(screen.queryByText('com_ui_browser_viewer_end_error')).not.toBeInTheDocument();
    expect(view.queryClient.getQueryData(replacementKey)).toEqual({ status: 'ending' });
    expect(screen.getByTestId('browser-viewer-start-url')).toBeDisabled();
    expect(replacementFrame.inert).toBe(true);
    expect(
      screen.getByRole('button', { name: 'com_ui_browser_viewer_ending_session' }),
    ).toBeDisabled();
    jest.mocked(dataService.getBrowserRunStatus).mockResolvedValue({ status: 'ended' });
    await act(async () => finishReplacement());
    await waitFor(() =>
      expect(view.queryClient.getQueryData(replacementKey)).toEqual({ status: 'ended' }),
    );
  });

  it('reopens only on explicit address submission after a failed close is confirmed ended', async () => {
    let confirmStatus!: (value: { status: 'ended' }) => void;
    const statusAfterClose = new Promise<{ status: 'ended' }>((resolve) => {
      confirmStatus = resolve;
    });
    jest
      .mocked(dataService.getBrowserRunStatus)
      .mockResolvedValueOnce({ status: 'session-open' })
      .mockImplementation(() => statusAfterClose);
    const onStartBrowser = jest.fn(() => true);
    const onClose = jest.fn();
    const onEnd = jest.fn().mockRejectedValue(new Error('cleanup failed'));
    const { queryClient } = renderPanel(
      null,
      onStartBrowser,
      undefined,
      'browser-run-1',
      onClose,
      onEnd,
    );
    const runStatusKey = [QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1'];
    await waitFor(() =>
      expect(queryClient.getQueryData(runStatusKey)).toEqual({ status: 'session-open' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
    await screen.findByText('com_ui_browser_viewer_end_error');
    await waitFor(() => expect(dataService.getBrowserRunStatus).toHaveBeenCalledTimes(2));

    const address = screen.getByTestId('browser-viewer-start-url');
    expect(address).toBeDisabled();
    fireEvent.submit(address.closest('form')!);
    expect(onStartBrowser).not.toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalledTimes(1);

    await act(async () => confirmStatus({ status: 'ended' }));
    await waitFor(() =>
      expect(queryClient.getQueryData(runStatusKey)).toEqual({ status: 'ended' }),
    );
    await waitFor(() =>
      expect(screen.queryAllByText('com_ui_browser_viewer_end_error')).toHaveLength(0),
    );
    expect(onStartBrowser).not.toHaveBeenCalled();
    expect(screen.queryByText('com_ui_browser_ended_title')).not.toBeInTheDocument();

    expect(address).toBeEnabled();
    fireEvent.change(address, { target: { value: 'https://example.com/' } });
    fireEvent.submit(address.closest('form')!);
    await waitFor(() => expect(onStartBrowser).toHaveBeenCalledWith('https://example.com/'));
    expect(onStartBrowser).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each(['session-open', 'ending', 'idle', 'error'] as const)(
    'does not reopen after failed close when authoritative status is %s',
    async (nextStatus) => {
      jest
        .mocked(dataService.getBrowserRunStatus)
        .mockResolvedValueOnce({ status: 'session-open' })
        .mockImplementation(async () => {
          if (nextStatus === 'error') throw new Error('status unavailable');
          return { status: nextStatus };
        });
      const onStartBrowser = jest.fn(() => true);
      const onClose = jest.fn();
      const onEnd = jest.fn().mockRejectedValue(new Error('cleanup failed'));
      const { queryClient } = renderPanel(
        null,
        onStartBrowser,
        undefined,
        'browser-run-1',
        onClose,
        onEnd,
      );
      const runStatusKey = [QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1'];
      await waitFor(() =>
        expect(queryClient.getQueryData(runStatusKey)).toEqual({ status: 'session-open' }),
      );
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
      fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
      await screen.findByText('com_ui_browser_viewer_end_error');
      await waitFor(() => {
        expect(dataService.getBrowserRunStatus).toHaveBeenCalledTimes(2);
        expect(queryClient.getQueryState(runStatusKey)?.fetchStatus).toBe('idle');
        if (nextStatus === 'error') {
          expect(queryClient.getQueryState(runStatusKey)?.status).toBe('error');
        } else {
          expect(queryClient.getQueryData(runStatusKey)).toEqual({ status: nextStatus });
        }
      });

      const address = screen.getByTestId('browser-viewer-start-url');
      fireEvent.change(address, { target: { value: 'https://example.com/' } });
      await act(async () => {
        fireEvent.submit(address.closest('form')!);
      });
      expect(onStartBrowser).not.toHaveBeenCalled();
      expect(onEnd).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.queryByText('com_ui_browser_ended_title')).not.toBeInTheDocument();
    },
  );

  it('does not reopen while close is pending even if run status becomes ended', async () => {
    let finishClose!: () => void;
    const onEnd = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          finishClose = resolve;
        }),
    );
    jest.mocked(dataService.getBrowserRunStatus).mockResolvedValue({ status: 'session-open' });
    const onStartBrowser = jest.fn(() => true);
    const { queryClient } = renderPanel(
      null,
      onStartBrowser,
      undefined,
      'browser-run-1',
      undefined,
      onEnd,
    );
    const runStatusKey = [QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1'];
    await waitFor(() =>
      expect(queryClient.getQueryData(runStatusKey)).toEqual({ status: 'session-open' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
    await waitFor(() => expect(onEnd).toHaveBeenCalledTimes(1));
    act(() => queryClient.setQueryData(runStatusKey, { status: 'ended' }));
    const address = screen.getByTestId('browser-viewer-start-url');
    fireEvent.change(address, { target: { value: 'https://example.com/' } });
    await act(async () => {
      fireEvent.submit(address.closest('form')!);
    });
    expect(onStartBrowser).not.toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalledTimes(1);
    await act(async () => finishClose());
    expect(onStartBrowser).not.toHaveBeenCalled();
  });

  it('blocks human navigation, bookmarks and control during and after an unverified close', async () => {
    let failClose!: (error: Error) => void;
    const end = jest.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          failClose = reject;
        }),
    );
    renderPanel(null, undefined, undefined, 'browser-run-1', undefined, end);
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    const post = jest.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.load(frame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalled());
    const notify = (type: string, extra = {}) =>
      act(() =>
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: new URL(viewerUrl).origin,
            source: frame.contentWindow,
            data: { type, sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75', ...extra },
          }),
        ),
      );
    notify('leaf-browser-viewer:connected');
    notify('leaf-browser-viewer:status', { status: 'human' });
    const star = screen.getByRole('button', { name: 'com_ui_browser_bookmark_add' });
    await waitFor(() => expect(star).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
    await waitFor(() => expect(end).toHaveBeenCalledTimes(1));
    const assertBlocked = () => {
      expect(frame.inert).toBe(true);
      expect(frame).toHaveAttribute('tabindex', '-1');
      expect(frame).toHaveClass('pointer-events-none');
      expect(star).toBeDisabled();
      expect(screen.getByRole('button', { name: 'com_ui_browser_viewer_menu' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'com_ui_browser_back' })).toBeDisabled();
      expect(screen.getByTestId('browser-takeover-button')).toBeDisabled();
    };
    assertBlocked();
    expect(screen.getByTestId('browser-control-status')).toHaveTextContent(
      'com_ui_browser_viewer_ending_session',
    );
    const sent = post.mock.calls.length;
    fireEvent.click(star);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_back' }));
    expect(post).toHaveBeenCalledTimes(sent);
    await act(async () => failClose(new Error('cleanup unverified')));
    await screen.findByText('com_ui_browser_viewer_end_error');
    assertBlocked();
    expect(screen.getByTestId('browser-control-status')).toHaveTextContent(
      'com_ui_browser_viewer_controls_unavailable',
    );
  });

  it('accepts a new explicit Open intent after failed cleanup is later confirmed ended', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const start = jest.fn(() => true);
    const end = jest.fn().mockRejectedValue(new Error('cleanup unverified'));
    const Harness = () => {
      const [intent, setIntent] = useState(false);
      return (
        <QueryClientProvider client={queryClient}>
          <button data-testid="explicit-open" onClick={() => setIntent(true)} />
          <BrowserViewerPanel
            conversationId="conversation-1"
            browserRunId="browser-run-1"
            userId="test-user"
            createdAt={null}
            onClose={jest.fn()}
            onEndSession={end}
            onStartBrowser={start}
            onReplyToAssistant={jest.fn()}
            startOnOpen={intent}
            onStartIntentConsumed={() => setIntent(false)}
          />
        </QueryClientProvider>
      );
    };
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
    await screen.findByText('com_ui_browser_viewer_end_error');
    fireEvent.click(screen.getByTestId('explicit-open'));
    expect(start).not.toHaveBeenCalled();
    act(() =>
      queryClient.setQueryData([QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1'], {
        status: 'ended',
      }),
    );
    await waitFor(() => expect(start).toHaveBeenCalledWith('https://duckduckgo.com/'));
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('blocks iframe and navigation when another client reports failed cleanup', async () => {
    const start = jest.fn(() => true);
    const { queryClient } = renderPanel(null, start, undefined, 'browser-run-1');
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    await waitFor(() =>
      expect(
        queryClient.getQueryState([QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1'])
          ?.fetchStatus,
      ).toBe('idle'),
    );
    act(() =>
      queryClient.setQueryData([QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1'], {
        status: 'error',
      }),
    );
    await waitFor(() => expect(frame.inert).toBe(true));
    expect(frame).toHaveClass('pointer-events-none');
    const address = screen.getByTestId('browser-viewer-start-url');
    expect(address).toBeDisabled();
    fireEvent.submit(address.closest('form')!);
    expect(start).not.toHaveBeenCalled();
    expect(screen.getByTestId('browser-control-status')).toHaveTextContent(
      'com_ui_browser_viewer_controls_unavailable',
    );
  });

  it('requires confirmation for Close and never for Hide', async () => {
    const onClose = jest.fn();
    const onEnd = jest.fn().mockResolvedValue(undefined);
    renderPanel(null, undefined, undefined, 'browser-run-1', onClose, onEnd);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_hide' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onEnd).not.toHaveBeenCalled();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onEnd).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_cancel' }));
    expect(onEnd).not.toHaveBeenCalled();
  });

  it.each(['resolved', 'rejected'] as const)(
    'does not show a second ended dialog when confirmed close is %s',
    async (outcome) => {
      let finish!: () => void;
      let fail!: (error: Error) => void;
      const onEnd = jest.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            finish = resolve;
            fail = reject;
          }),
      );
      const onClose = jest.fn();
      renderPanel(null, undefined, undefined, 'browser-run-1', onClose, onEnd);
      const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
      const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');
      fireEvent.load(frame);
      await waitFor(() =>
        expect(postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'leaf-browser-viewer:connect' }),
          new URL(viewerUrl).origin,
        ),
      );
      fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
      fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
      await waitFor(() => expect(onEnd).toHaveBeenCalledTimes(1));
      act(() =>
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: new URL(viewerUrl).origin,
            source: frame.contentWindow,
            data: {
              type: 'leaf-browser-viewer:ended',
              sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
            },
          }),
        ),
      );
      expect(screen.queryByText('com_ui_browser_ended_title')).not.toBeInTheDocument();
      await act(async () => {
        if (outcome === 'resolved') finish();
        else fail(new Error('cleanup failed'));
      });
      expect(screen.queryByText('com_ui_browser_ended_title')).not.toBeInTheDocument();
      if (outcome === 'rejected') {
        expect(screen.getByRole('alert')).toHaveTextContent('com_ui_browser_viewer_end_error');
        expect(onClose).not.toHaveBeenCalled();
      }
    },
  );

  it('still notifies the user when a browser ends without a close request', async () => {
    const { queryClient } = renderPanel(null, undefined, undefined, 'browser-run-1');
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.load(frame);
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'leaf-browser-viewer:connect' }),
        new URL(viewerUrl).origin,
      ),
    );
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:ended',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      ),
    );
    expect(await screen.findByText('com_ui_browser_ended_title')).toBeInTheDocument();
    expect(
      queryClient.getQueryData([QueryKeys.browserRunStatus, 'test-user', '', 'conversation-1']),
    ).toEqual({ status: 'ended' });
  });

  it('opens a replacement explicitly when the first replacement of an ended run fails', async () => {
    jest.mocked(dataService.exchangeBrowserViewer).mockRejectedValueOnce({
      response: { status: 410, data: { code: 'BROWSER_SESSION_ENDED' } },
    });
    const onStartBrowser = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    renderPanel(null, onStartBrowser, undefined, 'browser-run-1', undefined, undefined, true);
    fireEvent.load(await screen.findByTestId('browser-viewer-frame'));

    await waitFor(() =>
      expect(onStartBrowser).toHaveBeenNthCalledWith(1, 'https://duckduckgo.com/'),
    );
    expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument();
    const address = screen.getByTestId('browser-viewer-start-url');
    fireEvent.change(address, { target: { value: 'https://duckduckgo.com/' } });
    fireEvent.submit(address.closest('form')!);

    await waitFor(() =>
      expect(onStartBrowser).toHaveBeenNthCalledWith(2, 'https://duckduckgo.com/'),
    );
    expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1);
  });

  it('replaces an ended run returned by the first explicit open after a refresh', async () => {
    jest.mocked(dataService.exchangeBrowserViewer).mockRejectedValueOnce({
      response: { status: 410, data: { code: 'BROWSER_SESSION_ENDED' } },
    });
    let resolveInitialStart!: (started: boolean) => void;
    const initialStart = new Promise<boolean>((resolve) => {
      resolveInitialStart = resolve;
    });
    const onStartBrowser = jest.fn().mockReturnValueOnce(initialStart);
    const onStartNewBrowser = jest.fn().mockResolvedValue(true);
    const onClose = jest.fn();
    const onReplyToAssistant = jest.fn(() => true);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const Harness = () => {
      const [browserRunId, setBrowserRunId] = useState<string>();
      const [startOnOpen, setStartOnOpen] = useState(true);
      const startBrowser = (url: string) => {
        const started = onStartBrowser(url);
        setBrowserRunId('browser-run-stale');
        return started;
      };
      const startNewBrowser = (url: string) => {
        const started = onStartNewBrowser(url);
        setBrowserRunId('browser-run-replacement');
        return started;
      };
      return (
        <QueryClientProvider client={queryClient}>
          <BrowserViewerPanel
            conversationId="conversation-1"
            browserRunId={browserRunId}
            userId="test-user"
            createdAt={null}
            onClose={onClose}
            onStartBrowser={startBrowser}
            onStartNewBrowser={startNewBrowser}
            startOnOpen={startOnOpen}
            onStartIntentConsumed={() => setStartOnOpen(false)}
            onReplyToAssistant={onReplyToAssistant}
          />
        </QueryClientProvider>
      );
    };

    render(<Harness />);
    await waitFor(() =>
      expect(onStartBrowser).toHaveBeenNthCalledWith(1, 'https://duckduckgo.com/'),
    );
    const staleFrame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    fireEvent.load(staleFrame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1));
    expect(onStartBrowser).toHaveBeenCalledTimes(1);
    await act(async () => resolveInitialStart(true));

    await waitFor(() => expect(onStartNewBrowser).toHaveBeenCalledWith('https://duckduckgo.com/'));
    let replacementFrame!: HTMLElement;
    await waitFor(() => {
      replacementFrame = screen.getByTestId('browser-viewer-frame');
      expect(replacementFrame).not.toBe(staleFrame);
    });
    const postMessage = jest.spyOn(
      (replacementFrame as HTMLIFrameElement).contentWindow!,
      'postMessage',
    );
    fireEvent.load(replacementFrame);
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'leaf-browser-viewer:connect' }),
        new URL(viewerUrl).origin,
      ),
    );
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: (replacementFrame as HTMLIFrameElement).contentWindow,
          data: {
            type: 'leaf-browser-viewer:connected',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      ),
    );

    expect(screen.queryByText('com_ui_browser_ended_title')).not.toBeInTheDocument();
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: (replacementFrame as HTMLIFrameElement).contentWindow,
          data: {
            type: 'leaf-browser-viewer:ended',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      ),
    );
    expect(await screen.findByText('com_ui_browser_ended_title')).toBeInTheDocument();
    expect(onStartBrowser).toHaveBeenCalledTimes(1);
    expect(onStartNewBrowser).toHaveBeenCalledTimes(1);
  });

  it('saves the actual page reported by the viewer for the signed-in user', async () => {
    renderPanel(null, undefined, undefined, 'browser-run-1');
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.load(frame);
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'leaf-browser-viewer:connect' }),
        new URL(viewerUrl).origin,
      ),
    );
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:connected',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_bookmark_add' }));
    const request = postMessage.mock.calls.find(
      ([message]) => message.type === 'leaf-browser-viewer:page-info',
    )?.[0];
    expect(request).toBeDefined();
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://untrusted.example',
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:page-info-result',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
            requestId: request.requestId,
            url: 'https://example.com/wrong',
            title: 'Wrong',
          },
        }),
      ),
    );
    expect(localStorage.getItem('leaf-browser-bookmarks:test-user')).toBeNull();
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:page-info-result',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
            requestId: request.requestId,
            url: 'https://example.com/page',
            title: 'Current page',
          },
        }),
      ),
    );
    expect(JSON.parse(localStorage.getItem('leaf-browser-bookmarks:test-user')!)).toEqual([
      { url: 'https://example.com/page', title: 'Current page' },
    ]);
    const bookmark = screen.getByRole('button', { name: 'com_ui_browser_bookmark_add' });
    expect(bookmark).toHaveAttribute('aria-pressed', 'true');
    expect(bookmark).toHaveClass('text-link');
    expect(screen.queryByText('com_ui_browser_bookmark_saved')).not.toBeInTheDocument();
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:location',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
            url: 'https://example.com/page',
          },
        }),
      ),
    );
    expect(bookmark).toHaveAttribute('aria-pressed', 'true');
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:location',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
            url: 'https://example.com/another',
          },
        }),
      ),
    );
    expect(bookmark).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('browser-viewer-start-url')).toHaveValue(
      'https://example.com/another',
    );
  });

  it('keeps the last viewer visible under a failure message after connecting', async () => {
    renderPanel(null, undefined, undefined, 'browser-run-1');
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.load(frame);
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'leaf-browser-viewer:connect' }),
        new URL(viewerUrl).origin,
      ),
    );
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:connected',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      ),
    );
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:stream-failed',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      ),
    );
    expect(screen.getByTestId('browser-viewer-frame')).toBe(frame);
    expect(screen.getByRole('alert').closest('footer')).not.toBeNull();
    expect(screen.getByRole('alert')).not.toHaveClass('absolute');
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_retry' }));
    expect(screen.getByTestId('browser-viewer-frame')).toBe(frame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(2));
  });

  it('renews access only for the connected viewer and keeps the same frame', async () => {
    renderPanel(null, undefined, undefined, 'browser-run-1');
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    fireEvent.load(frame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1));
    const sessionId = '9be132f1-9543-4978-87b2-4a34ca6c3f75';
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:connected', sessionId },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://untrusted.example',
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:credential-required', sessionId },
        }),
      );
    });
    expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1);
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:credential-required', sessionId },
        }),
      ),
    );
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('browser-viewer-frame')).toBe(frame);
  });

  it('does not repeatedly query run status while the Browser remains connected', async () => {
    jest.useFakeTimers();
    renderPanel(null, undefined, undefined, 'browser-run-1');
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    fireEvent.load(frame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(dataService.getBrowserRunStatus).toHaveBeenCalledTimes(1));
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:connected',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      ),
    );
    await act(async () => {
      await jest.advanceTimersByTimeAsync(10_000);
    });
    expect(dataService.getBrowserRunStatus).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });

  it('keeps an intentional stream pause open without a recovery error or another exchange', async () => {
    const onStatusChange = jest.fn();
    renderPanel(
      null,
      undefined,
      undefined,
      'browser-run-1',
      undefined,
      undefined,
      false,
      undefined,
      false,
      false,
      onStatusChange,
    );
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    fireEvent.load(frame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1));
    const send = (type: string) =>
      act(() =>
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: new URL(viewerUrl).origin,
            source: frame.contentWindow,
            data: { type, sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75' },
          }),
        ),
      );
    send('leaf-browser-viewer:connected');
    send('leaf-browser-viewer:stream-paused');
    expect(onStatusChange).toHaveBeenLastCalledWith('session-open');
    expect(screen.getByText('com_ui_browser_viewer_stream_paused')).toBeInTheDocument();
    jest.useFakeTimers();
    act(() => jest.advanceTimersByTime(10_000));
    expect(onStatusChange).toHaveBeenLastCalledWith('session-open');
    expect(screen.queryByText('com_ui_browser_viewer_connection_error')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument();
    expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1);
    send('leaf-browser-viewer:stream-live');
    expect(onStatusChange).toHaveBeenLastCalledWith('connected');
    expect(screen.queryByText('com_ui_browser_viewer_stream_paused')).not.toBeInTheDocument();
    jest.useRealTimers();
  });

  it('keeps a disconnected stream in reconnecting until it recovers', async () => {
    const onStatusChange = jest.fn();
    renderPanel(
      null,
      undefined,
      undefined,
      'browser-run-1',
      undefined,
      undefined,
      false,
      undefined,
      false,
      false,
      onStatusChange,
    );
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    fireEvent.load(frame);
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(1));
    const sessionId = '9be132f1-9543-4978-87b2-4a34ca6c3f75';
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:connected', sessionId },
        }),
      );
    });
    await waitFor(() => expect(onStatusChange).toHaveBeenLastCalledWith('connected'));

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:status', status: 'working', sessionId },
        }),
      );
    });
    expect(onStatusChange).toHaveBeenLastCalledWith('working');
    expect(
      screen.getByRole('status', { name: 'com_ui_browser_viewer_control_working' })
        .firstElementChild,
    ).toHaveClass('bg-status-success-strong');

    jest.useFakeTimers();
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:stream-disconnected', sessionId },
        }),
      );
    });
    expect(onStatusChange).toHaveBeenLastCalledWith('connecting');
    expect(screen.getByText('com_ui_browser_viewer_reconnecting')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'com_ui_retry' })).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:stream-live', sessionId },
        }),
      );
    });
    expect(screen.queryByText('com_ui_browser_viewer_reconnecting')).not.toBeInTheDocument();
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:status', status: 'waiting', sessionId },
        }),
      );
    });
    expect(onStatusChange).toHaveBeenLastCalledWith('connected');

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:credential-required', sessionId },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(onStatusChange).toHaveBeenLastCalledWith('session-open');

    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(2));
    act(() => jest.advanceTimersByTime(29_000));
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:credential-required', sessionId },
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalledTimes(3));
    act(() => jest.advanceTimersByTime(1_000));
    expect(onStatusChange).toHaveBeenLastCalledWith('error');
  });

  afterEach(() => {
    cleanup();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('does not start a Browser session just because the panel is mounted for a chat', async () => {
    const onStartBrowser = jest.fn(() => true);
    renderPanel(null, onStartBrowser);

    expect(await screen.findByTestId('browser-viewer-panel')).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole('status', { name: 'com_ui_browser_viewer_idle' }),
      ).toBeInTheDocument(),
    );
    expect(screen.getByTestId('browser-viewer-open-button')).toBeEnabled();
    expect(onStartBrowser).not.toHaveBeenCalled();
  });

  it('opens a Browser directly from the panel without sending a chat message', async () => {
    const onStartBrowser = jest.fn(() => true);
    renderPanel(null, onStartBrowser);
    await waitFor(() => expect(screen.getByTestId('browser-viewer-open-button')).toBeEnabled());
    fireEvent.change(screen.getByTestId('browser-viewer-start-url'), {
      target: { value: 'https://example.com' },
    });
    fireEvent.click(screen.getByTestId('browser-viewer-open-button'));
    await waitFor(() => expect(onStartBrowser).toHaveBeenCalledWith('https://example.com/'));
  });

  it('opens DuckDuckGo only for an explicit Browser open intent', async () => {
    const onStartBrowser = jest.fn(() => true);
    const onStartIntentConsumed = jest.fn();
    renderPanel(
      null,
      onStartBrowser,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      onStartIntentConsumed,
    );

    expect(await screen.findByTestId('browser-viewer-panel')).toBeInTheDocument();
    await waitFor(() => expect(onStartBrowser).toHaveBeenCalledWith('https://duckduckgo.com/'));
    expect(onStartIntentConsumed).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('browser-viewer-start-url')).toBeInTheDocument();
    expect(screen.queryByTestId('browser-viewer-frame')).not.toBeInTheDocument();
  });

  it('consumes an explicit open intent without replacing an existing Browser session', async () => {
    const onStartBrowser = jest.fn();
    const onStartIntentConsumed = jest.fn();
    renderPanel(
      null,
      onStartBrowser,
      undefined,
      'browser-run-1',
      undefined,
      undefined,
      true,
      onStartIntentConsumed,
    );

    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.load(frame);
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'leaf-browser-viewer:connect' }),
        new URL(viewerUrl).origin,
      ),
    );
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:connected',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      ),
    );

    await waitFor(() => expect(onStartIntentConsumed).toHaveBeenCalledTimes(1));
    expect(onStartBrowser).not.toHaveBeenCalled();
  });

  it('replaces an allocated run after startup failure instead of reconnecting its viewer', async () => {
    jest
      .spyOn(dataService, 'getBrowserViewerConfig')
      .mockRejectedValueOnce(new Error('viewer offline'));
    const onStartBrowser = jest.fn().mockResolvedValue(true);
    renderPanel(
      null,
      onStartBrowser,
      undefined,
      'browser-run-1',
      undefined,
      undefined,
      false,
      undefined,
      true,
      true,
    );

    await screen.findByRole('button', { name: 'com_ui_retry' });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'com_ui_retry' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(onStartBrowser).toHaveBeenCalledWith('https://duckduckgo.com/');
  });

  it('retries an initial Browser start after the explicit open intent is consumed', async () => {
    const onStartBrowser = jest.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const onStartIntentConsumed = jest.fn();
    renderPanel(
      null,
      onStartBrowser,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      onStartIntentConsumed,
    );

    await screen.findByRole('button', { name: 'com_ui_retry' });
    expect(onStartBrowser).toHaveBeenCalledTimes(1);
    expect(onStartIntentConsumed).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'com_ui_retry' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(onStartBrowser).toHaveBeenCalledTimes(2);
    expect(onStartBrowser).toHaveBeenNthCalledWith(1, 'https://duckduckgo.com/');
    expect(onStartBrowser).toHaveBeenNthCalledWith(2, 'https://duckduckgo.com/');
    expect(onStartIntentConsumed).toHaveBeenCalledTimes(1);
  });

  it('navigates to the latest submitted address after an in-flight navigation settles', async () => {
    let complete!: (opened: boolean) => void;
    const first = new Promise<boolean>((resolve) => {
      complete = resolve;
    });
    const onStartBrowser = jest.fn().mockReturnValueOnce(first).mockResolvedValue(true);
    renderPanel(null, onStartBrowser, undefined, 'browser-run-1');
    const address = await screen.findByTestId('browser-viewer-start-url');
    for (const url of [
      'https://example.com/',
      'https://example.org/',
      'https://en.wikipedia.org/wiki/Tea',
    ]) {
      fireEvent.change(address, { target: { value: url } });
      fireEvent.submit(address.closest('form')!);
    }
    await waitFor(() => expect(onStartBrowser).toHaveBeenCalledTimes(1));
    await act(async () => {
      complete(true);
      await first;
    });
    await waitFor(() => expect(onStartBrowser).toHaveBeenCalledTimes(2));
    expect(onStartBrowser).toHaveBeenLastCalledWith('https://en.wikipedia.org/wiki/Tea');
    expect(onStartBrowser).not.toHaveBeenCalledWith('https://example.org/');
  });

  it('keeps the viewer mounted when opening and navigating the browser menu', async () => {
    renderPanel(null, undefined, undefined, 'browser-run-1');
    const viewer = await screen.findByTestId('browser-viewer-frame');
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_menu' }));
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_menu_passwords' }));
    expect(screen.getByText('com_ui_browser_password_add')).toBeInTheDocument();
    expect(screen.queryByText('com_ui_browser_menu_not_available')).not.toBeInTheDocument();
    expect(screen.getByTestId('browser-viewer-frame')).toBe(viewer);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_menu_back' }));
    expect(screen.getByRole('button', { name: 'com_ui_browser_menu_history' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_menu_dismiss' }));
    expect(screen.getByTestId('browser-viewer-frame')).toBe(viewer);
  });

  it('keeps the reply field hidden until the Viewer reports a session-bound question', async () => {
    renderPanel(null, undefined, undefined, 'browser-run-1');

    expect(await screen.findByTestId('browser-control-status')).toHaveTextContent(
      'com_ui_browser_viewer_control_waiting',
    );
    expect(screen.queryByTestId('browser-viewer-user-reply')).not.toBeInTheDocument();
  });

  it('retries a pending Browser session and connects once it opens', async () => {
    const exchange = jest.mocked(dataService.exchangeBrowserViewer);
    exchange.mockRejectedValueOnce({
      response: { status: 409, data: { code: 'BROWSER_SESSION_PENDING' } },
    });
    renderPanel(null, undefined, undefined, 'browser-run-1');
    fireEvent.load(await screen.findByTestId('browser-viewer-frame'));
    await waitFor(() => expect(exchange).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(screen.queryByText('com_ui_browser_viewer_error')).not.toBeInTheDocument();
  });

  it('cancels the scheduled retry when the Viewer becomes ready first', async () => {
    const exchange = jest.mocked(dataService.exchangeBrowserViewer);
    exchange.mockRejectedValueOnce({
      response: { status: 409, data: { code: 'BROWSER_SESSION_PENDING' } },
    });
    renderPanel(null, undefined, undefined, 'browser-run-1');
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.load(frame);
    await waitFor(() => expect(exchange).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:ready' },
        }),
      ),
    );
    await waitFor(() => expect(exchange).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });
    expect(exchange).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it('starts a Browser task from the side panel through its supplied chat callback', async () => {
    const onStartBrowser = jest.fn(() => true);
    renderPanel(null, onStartBrowser, undefined, 'browser-run-1');

    fireEvent.change(await screen.findByTestId('browser-viewer-start-url'), {
      target: { value: 'https://example.com/path' },
    });
    fireEvent.submit(screen.getByTestId('browser-viewer-start-url').closest('form')!);

    await waitFor(() => expect(onStartBrowser).toHaveBeenCalledWith('https://example.com/path'));
  });

  it.each([
    ['leaf.com.my', 'https://leaf.com.my/'],
    ['http://example.com/path', 'http://example.com/path'],
  ])('opens %s', async (input, expected) => {
    const onStartBrowser = jest.fn(() => true);
    renderPanel(null, onStartBrowser, undefined, 'browser-run-1');
    const address = await screen.findByTestId('browser-viewer-start-url');
    fireEvent.change(address, { target: { value: input } });
    fireEvent.submit(address.closest('form')!);
    await waitFor(() => expect(onStartBrowser).toHaveBeenCalledWith(expected));
  });

  it.each([
    ['coffee', 'https://duckduckgo.com/?q=coffee'],
    ['附近 咖啡', 'https://duckduckgo.com/?q=%E9%99%84%E8%BF%91+%E5%92%96%E5%95%A1'],
  ])('searches DuckDuckGo for %s', async (input, expected) => {
    const onStartBrowser = jest.fn(() => true);
    renderPanel(null, onStartBrowser, undefined, 'browser-run-1');
    const address = await screen.findByTestId('browser-viewer-start-url');
    fireEvent.change(address, { target: { value: input } });
    fireEvent.submit(address.closest('form')!);
    await waitFor(() => expect(onStartBrowser).toHaveBeenCalledWith(expected));
  });

  it.each(['javascript:alert(1)', 'data:text/html,abc', 'https://', 'file:///etc/passwd'])(
    'rejects invalid addresses: %s',
    async (value) => {
      const onStartBrowser = jest.fn(() => true);
      renderPanel(null, onStartBrowser, undefined, 'browser-run-1');
      const address = await screen.findByTestId('browser-viewer-start-url');
      fireEvent.change(address, { target: { value } });
      fireEvent.submit(address.closest('form')!);
      expect(onStartBrowser).not.toHaveBeenCalled();
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'com_ui_browser_viewer_invalid_url',
      );
    },
  );

  it('clears an old address error when the connected page navigates successfully', async () => {
    const start = jest.fn(() => true);
    renderPanel(null, start, undefined, 'browser-run-1');
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');
    fireEvent.load(frame);
    await waitFor(() => expect(postMessage).toHaveBeenCalled());
    const input = screen.getByTestId('browser-viewer-start-url');
    fireEvent.change(input, { target: { value: 'javascript:alert(1)' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_browser_viewer_invalid_url');
    act(() =>
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:location',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
            url: 'https://duckduckgo.com/?q=coffee',
          },
        }),
      ),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(input).toHaveValue('https://duckduckgo.com/?q=coffee');
  });

  it('keeps the panel open and shows an error when starting the Browser task fails', async () => {
    const onStartBrowser = jest.fn(() => false);
    renderPanel(null, onStartBrowser, undefined, 'browser-run-1');

    const input = await screen.findByTestId('browser-viewer-start-url');
    fireEvent.change(input, { target: { value: 'https://example.com' } });
    fireEvent.submit(input.closest('form')!);

    expect(await screen.findByTestId('browser-viewer-panel')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_browser_viewer_error');
  });

  it('rejects browser URLs that contain credentials', async () => {
    const onStartBrowser = jest.fn(() => true);
    renderPanel(null, onStartBrowser, undefined, 'browser-run-1');

    const input = await screen.findByTestId('browser-viewer-start-url');
    fireEvent.change(input, { target: { value: 'https://user:pass@example.com' } });
    fireEvent.submit(input.closest('form')!);

    expect(onStartBrowser).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_browser_viewer_invalid_url');
  });

  it('embeds the configured Viewer in the chat panel instead of opening a browser tab', async () => {
    const open = jest.spyOn(window, 'open');
    const onReplyToAssistant = jest.fn(() => true);
    const onStartBrowser = jest.fn(() => true);
    renderPanel(1_800_000_000_000, onStartBrowser, onReplyToAssistant, 'browser-run-1');

    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');
    expect(frame).toHaveAttribute('src', viewerUrl);
    expect(open).not.toHaveBeenCalled();
    expect(dataService.exchangeBrowserViewer).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:ready' },
        }),
      );
    });
    await waitFor(() =>
      expect(dataService.exchangeBrowserViewer).toHaveBeenCalledWith(
        { browserRunId: 'browser-run-1' },
        expect.any(AbortSignal),
      ),
    );
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'leaf-browser-viewer:connect' }),
        new URL(viewerUrl).origin,
      ),
    );
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:connected',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      );
    });
    await waitFor(() =>
      expect(screen.queryByText('com_ui_browser_viewer_connecting')).not.toBeInTheDocument(),
    );
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:status',
            status: 'needs_user',
            message: 'What is your delivery address?',
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          },
        }),
      );
    });
    expect(screen.getByTestId('browser-control-status')).toHaveTextContent(
      'com_ui_browser_viewer_control_needs_user',
    );
    expect(screen.getByTestId('browser-viewer-user-question')).toHaveTextContent(
      'What is your delivery address?',
    );
    expect(screen.getByTestId('browser-viewer-user-reply')).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('browser-viewer-user-reply'), {
      target: { value: '10 Main Street' },
    });
    fireEvent.submit(screen.getByTestId('browser-viewer-user-reply').closest('form')!);
    expect(onReplyToAssistant).toHaveBeenCalledWith('10 Main Street');

    act(() => {
      screen.getByTestId('browser-takeover-button').click();
    });
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: 'leaf-browser-viewer:takeover',
          sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
          requestId: expect.any(String),
        },
        new URL(viewerUrl).origin,
      ),
    );
    const takeover = postMessage.mock.calls.find(
      ([data]) => data.type === 'leaf-browser-viewer:takeover',
    )?.[0];
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:control-result',
            action: 'takeover',
            requestId: takeover.requestId,
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
            ok: true,
          },
        }),
      );
    });
    expect(
      await screen.findByRole('button', { name: 'com_ui_browser_viewer_return_control' }),
    ).toBeInTheDocument();
    expect(screen.getByTestId('browser-control-status')).toHaveTextContent(
      'com_ui_browser_viewer_control_human',
    );
    const address = screen.getByTestId('browser-viewer-start-url');
    fireEvent.change(address, { target: { value: 'https://en.wikipedia.org/wiki/Coffee' } });
    fireEvent.submit(address.closest('form')!);
    expect(postMessage).toHaveBeenCalledWith(
      {
        type: 'leaf-browser-viewer:navigate-url',
        sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
        url: 'https://en.wikipedia.org/wiki/Coffee',
      },
      new URL(viewerUrl).origin,
    );
    expect(onStartBrowser).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('browser-takeover-button'));
    const release = postMessage.mock.calls.find(
      ([data]) => data.type === 'leaf-browser-viewer:return-control',
    )?.[0];
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:control-result',
            action: 'return-control',
            requestId: takeover.requestId,
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
            ok: false,
          },
        }),
      );
    });
    expect(screen.getByTestId('browser-control-status')).toHaveTextContent(
      'com_ui_browser_viewer_control_requesting',
    );
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: frame.contentWindow,
          data: {
            type: 'leaf-browser-viewer:control-result',
            action: 'return-control',
            requestId: release.requestId,
            sessionId: '9be132f1-9543-4978-87b2-4a34ca6c3f75',
            ok: false,
            errorCode: 'CONTROL_STATUS_UNAVAILABLE',
          },
        }),
      );
    });
    expect(screen.getByTestId('browser-control-status')).toHaveTextContent(
      'com_ui_browser_viewer_control_waiting',
    );
  });

  it('does not exchange Viewer access for a message from the wrong origin or frame', async () => {
    renderPanel(1_800_000_000_000);
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://attacker.example',
          source: frame.contentWindow,
          data: { type: 'leaf-browser-viewer:ready' },
        }),
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: new URL(viewerUrl).origin,
          source: window,
          data: { type: 'leaf-browser-viewer:ready' },
        }),
      );
    });

    expect(dataService.exchangeBrowserViewer).not.toHaveBeenCalled();
    expect(screen.getByTestId('browser-viewer-frame')).toBeInTheDocument();
  });

  it('starts the Viewer grant exchange when its ready message was missed', async () => {
    renderPanel(1_800_000_000_000);
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;
    const postMessage = jest.spyOn(frame.contentWindow!, 'postMessage');

    fireEvent.load(frame);

    await waitFor(() => expect(dataService.exchangeBrowserViewer).toHaveBeenCalled());
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'leaf-browser-viewer:connect' }),
        new URL(viewerUrl).origin,
      ),
    );
  });

  it('keeps the existing GenerationJob Viewer path for Browser tool calls from ordinary chat', async () => {
    const createdAt = 1_800_000_000_000;
    renderPanel(createdAt, undefined, undefined, undefined);
    const frame = (await screen.findByTestId('browser-viewer-frame')) as HTMLIFrameElement;

    fireEvent.load(frame);

    await waitFor(() =>
      expect(dataService.exchangeBrowserViewer).toHaveBeenCalledWith(
        {
          streamId: 'conversation-1',
          expectedCreatedAt: createdAt,
          conversationId: 'conversation-1',
        },
        expect.any(AbortSignal),
      ),
    );
  });
});
