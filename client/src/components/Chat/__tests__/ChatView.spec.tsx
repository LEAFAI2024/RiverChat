import React from 'react';
import '@testing-library/jest-dom';
import { RecoilRoot, useRecoilValue, useSetRecoilState } from 'recoil';
import { Provider as JotaiProvider, createStore, useSetAtom } from 'jotai';
import {
  beginAuthAttempt,
  captureAuthAttempt,
  capturePublishedAuthIdentity,
  dataService,
  finishAuthAttempt,
  publishAuthIdentity,
} from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import {
  browserViewerOpenRevisionAtom,
  browserViewerConversationAtom,
  browserViewerStateAtom,
  browserWorkspaceOpenAtom,
  type BrowserViewerIndicatorStatus,
} from '../browser/state';
import {
  beginAuthAttempt as beginLeafAuthAttempt,
  beginLeafSession,
  captureActiveLeafSession,
  lockActiveLeafSession,
} from '~/data-provider/Leaf/session';
import { ChatSettingsContext, defaultChatSettings } from '~/Providers/ChatSettingsContext';
import { act, fireEvent, render, screen, waitFor } from 'test/layout-test-utils';
import { matterPanelOpenAtom } from '~/components/Leaf/matterPanel';
import { createBrowserIdentityScope } from '../browser/scope';
import { useResumeOnLoad } from '~/hooks';
import ChatView from '../ChatView';
import appStore from '~/store';

const mockParams = jest.fn();
const mockConversation = jest.fn();
const mockChatFormProps = jest.fn();
const mockAskHostSaveDrafts = jest.fn();
const mockLatestMessage = jest.fn();
const mockMobileProps = jest.fn();
let mockLeafLifecycle: unknown;
let mockUser: { id: string; provider?: string } | null = null;
let mockToken = 'browser-test-session';
let mockMatterAccess = false;
const mockBrowserStatusCallbacks: Array<(status: BrowserViewerIndicatorStatus) => void> = [];
const mockPanelLabels = {
  closeMatter: 'Close Matter',
  openSidebar: 'Open sidebar manually',
  closeSidebar: 'Close sidebar manually',
};

function setTestAuthUser(user: { id: string; provider?: string } | null) {
  const attempt = beginAuthAttempt(user ? 'login' : 'logout');
  finishAuthAttempt(attempt);
  if (!user) {
    mockUser = null;
    return;
  }
  const provider = user.provider ?? 'local';
  mockUser = { ...user, provider };
  publishAuthIdentity(attempt, user.id, provider);
}

beforeEach(() => {
  setTestAuthUser(null);
});

jest.mock('~/components/Leaf/FeatureAccess', () => ({ useFeatureAccess: () => mockMatterAccess }));
jest.mock('~/components/Leaf/MatterPage', () => ({
  __esModule: true,
  default: ({ onClose }: { onClose: () => void }) => {
    const [detail, setDetail] = jest.requireActual('react').useState(false);
    return (
      <div>
        <button onClick={onClose}>{mockPanelLabels.closeMatter}</button>
        <button onClick={() => setDetail(!detail)}>
          {detail ? 'Matter detail' : 'Matter list'}
        </button>
      </div>
    );
  },
}));
jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () => mockLeafLifecycle,
}));

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useParams: () => mockParams(),
}));

/** Auth is out of scope for heading selection; keep the shared harness wrappers. */
jest.mock('~/hooks/AuthContext', () => ({
  AuthContextProvider: ({ children }: { children: React.ReactNode }) => children,
  useAuthContext: () => ({
    isAuthenticated: !!mockUser,
    user: mockUser,
    token: mockToken,
    roles: {},
  }),
}));

jest.mock('~/data-provider', () => ({
  useProjectQuery: () => ({ data: undefined }),
}));
/**
 * Heading selection only needs route params + conversation state. Stub the chat
 * helper surface so the suite can inject matching vs stale IDs without standing
 * up SSE, message trees, or full ChatRoute synchronization.
 */
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => (key === 'com_ui_new_chat' ? 'New chat' : key),
  useChatHelpers: () => ({ conversation: mockConversation() }),
  useAddedResponse: () => ({}),
  useAdaptiveSSE: jest.fn(),
  useResumeOnLoad: jest.fn(),
  useQueueDrain: jest.fn(),
  useQueuedTurnReveal: jest.fn(),
  useScrollbarGutterSeed: jest.fn(),
}));
jest.mock('~/hooks/Messages', () => ({
  useLatestMessage: (...args: unknown[]) => mockLatestMessage(...args),
}));

jest.mock('../Presentation', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('../Header', () => ({ __esModule: true, default: () => <div /> }));
let mockConfiguredFooter = false;
let mockLandingFooter = true;
jest.mock('../Footer', () => ({
  __esModule: true,
  default: ({ configuredOnly }: { configuredOnly?: boolean }) => (
    <div data-testid={configuredOnly ? 'configured-footer' : 'landing-footer'} />
  ),
  useConfiguredFooter: () => mockConfiguredFooter,
  useLandingFooter: () => mockLandingFooter,
}));
jest.mock('../Landing', () => ({ __esModule: true, default: () => <div data-testid="landing" /> }));
jest.mock('../Messages/MessagesView', () => ({
  __esModule: true,
  default: ({ messagesTree }: { messagesTree: Array<{ messageId: string }> | null }) => (
    <div data-testid="messages-view" data-message-count={messagesTree?.length ?? 0}>
      <div className="overflow-y-auto" data-message-scroll-anchor />
    </div>
  ),
}));
jest.mock('~/components/Lia', () => ({ __esModule: true, default: () => null }));
jest.mock('../Input/ChatForm', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    mockChatFormProps(props);
    mockAskHostSaveDrafts(jest.requireActual('../ask/state').useAskAnswerHost());
    return (
      <button
        data-testid="focus-composer"
        onClick={() => {
          const onComposerFocusChange = props.onComposerFocusChange;
          if (typeof onComposerFocusChange === 'function') {
            onComposerFocusChange(true);
          }
        }}
      />
    );
  },
}));
jest.mock('../browser/Panel', () => ({
  BrowserViewerPanel: ({
    conversationId,
    browserRunId,
    hasUnconfirmedRuns,
    onStartBrowser,
    onStartNewBrowser,
    onStartNewBrowserForUnconfirmedRun,
    onClose,
    onEndSession,
    onReconnectBrowserSession,
    startOnOpen,
    onStartIntentConsumed,
    onStatusChange,
    openFailed,
  }: {
    conversationId: string;
    browserRunId?: string;
    hasUnconfirmedRuns?: boolean;
    onStartBrowser: (url: string) => boolean | Promise<boolean>;
    onStartNewBrowser: (url: string) => boolean | Promise<boolean>;
    onStartNewBrowserForUnconfirmedRun: (
      url: string,
      previousRunId: string,
    ) => boolean | Promise<boolean>;
    onClose: () => void;
    onEndSession?: () => Promise<void>;
    onReconnectBrowserSession?: (url: string) => boolean | Promise<boolean>;
    startOnOpen?: boolean;
    onStartIntentConsumed?: () => void;
    onStatusChange?: (status: BrowserViewerIndicatorStatus) => void;
    openFailed?: boolean;
  }) => {
    if (onStatusChange) mockBrowserStatusCallbacks.push(onStatusChange);
    return (
      <div
        data-testid="browser-panel"
        data-conversation-id={conversationId}
        data-browser-run-id={browserRunId}
        data-has-unconfirmed-runs={String(hasUnconfirmedRuns === true)}
        data-start-on-open={String(startOnOpen === true)}
        data-open-failed={String(openFailed === true)}
      >
        <button
          data-testid="start-browser"
          onClick={() => void onStartBrowser('https://example.com')}
        />
        <button
          data-testid="retry-browser-start"
          onClick={() => void onStartNewBrowser('https://duckduckgo.com/')}
        />
        <button
          data-testid="open-new-after-unknown"
          onClick={() =>
            void onStartNewBrowserForUnconfirmedRun('https://example.com', browserRunId ?? '')
          }
        />
        <button data-testid="close-browser" onClick={onClose} />
        <button data-testid="consume-browser-start-intent" onClick={onStartIntentConsumed} />
        {onEndSession && (
          <button data-testid="end-browser" onClick={() => void onEndSession().catch(() => {})} />
        )}
        {onReconnectBrowserSession && (
          <button
            data-testid="reconnect-browser"
            onClick={() => void onReconnectBrowserSession('https://example.com')}
          />
        )}
      </div>
    );
  },
}));
jest.mock('~/components/Leaf', () => ({
  GroupSwitch: ({ headerAction }: { headerAction?: React.ReactNode }) => (
    <header>{headerAction}</header>
  ),
}));
jest.mock('~/components/Leaf/GroupSwitch', () => ({
  __esModule: true,
  default: ({ headerAction }: { headerAction?: React.ReactNode }) => (
    <header>{headerAction}</header>
  ),
}));
jest.mock('../Assistant/Mobile', () => ({
  __esModule: true,
  default: (props: { isComposerFocused: boolean }) => {
    mockMobileProps(props);
    return <div data-testid="mobile-assistant" data-focused={String(props.isComposerFocused)} />;
  },
}));
jest.mock('../Input/ConversationStarters', () => ({ __esModule: true, default: () => <div /> }));
jest.mock('../Selection/ApprovalHistory', () => ({
  __esModule: true,
  default: () => {
    const label = 'Approved WhatsApp replies';
    return <button>{label}</button>;
  },
}));

const emptyMessagesQuery = { data: undefined, isLoading: false, isFetching: false };
const ChatViewHarness = (props: Partial<React.ComponentProps<typeof ChatView>>) => (
  <ChatView messagesQuery={emptyMessagesQuery} {...props} />
);

function SeedBrowserViewer({
  conversationId,
  browserRunId,
}: {
  conversationId: string;
  browserRunId?: string;
}) {
  const setBrowserViewerState = useSetAtom(browserViewerStateAtom);
  React.useEffect(
    () => setBrowserViewerState({ conversationId, browserRunId }),
    [conversationId, browserRunId, setBrowserViewerState],
  );
  return null;
}

function SidebarExpandedStatus() {
  const expanded = useRecoilValue(appStore.sidebarExpanded);
  return <div data-testid="sidebar-expanded">{String(expanded)}</div>;
}

describe('ChatView Browser panel workspace', () => {
  beforeEach(() => {
    mockBrowserStatusCallbacks.length = 0;
    mockToken = 'browser-test-session';
    mockParams.mockReturnValue({ conversationId: 'new' });
    mockConversation.mockReturnValue(null);
    setTestAuthUser({ id: 'owner-A', provider: 'local' });
    localStorage.removeItem('unifiedSidebarExpanded');
  });

  test('moves the same Browser and composer between mobile and desktop layouts', async () => {
    const previous = window.matchMedia;
    let wide = false;
    const listeners = new Set<() => void>();
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      get matches() {
        return query === '(min-width: 1024px)' && wide;
      },
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    }));
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'run-1' });
    store.set(browserWorkspaceOpenAtom, true);
    const view = render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );
    try {
      const panel = await screen.findByTestId('browser-panel');
      const composer = screen.getByTestId('focus-composer');
      expect(
        panel.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      act(() => {
        wide = true;
        listeners.forEach((listener) => listener());
      });
      expect(screen.getByTestId('browser-panel')).toBe(panel);
      expect(screen.getByTestId('focus-composer')).toBe(composer);
      expect(
        composer.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    } finally {
      view.unmount();
      window.matchMedia = previous;
    }
  });

  test('collapses the chat sidebar while Browser is open and restores it after close on desktop', async () => {
    const previous = window.matchMedia;
    const listeners = new Set<() => void>();
    window.matchMedia = jest.fn().mockImplementation((query: string) => ({
      matches: query === '(min-width: 1024px)',
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    }));
    const store = createStore();
    const view = render(
      <RecoilRoot initializeState={({ set }) => set(appStore.sidebarExpanded, true)}>
        <JotaiProvider store={store}>
          <ChatViewHarness />
          <SidebarExpandedStatus />
        </JotaiProvider>
      </RecoilRoot>,
    );
    try {
      expect(screen.getByTestId('sidebar-expanded')).toHaveTextContent('true');
      act(() =>
        store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'run-1' }),
      );
      expect(await screen.findByTestId('browser-panel')).toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByTestId('sidebar-expanded')).toHaveTextContent('false'),
      );

      fireEvent.click(screen.getByTestId('close-browser'));
      await waitFor(() => expect(screen.queryByTestId('browser-panel')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByTestId('sidebar-expanded')).toHaveTextContent('true'));
    } finally {
      view.unmount();
      window.matchMedia = previous;
    }
  });

  test('keeps the Browser panel open when its first message creates a conversation', async () => {
    const attach = jest.spyOn(dataService, 'attachBrowserRun').mockResolvedValue(undefined);
    const view = render(
      <>
        <SeedBrowserViewer conversationId="new" browserRunId="run-1" />
        <ChatViewHarness />
      </>,
    );
    expect(await screen.findByTestId('browser-panel')).toHaveAttribute(
      'data-conversation-id',
      'new',
    );

    mockParams.mockReturnValue({ conversationId: 'created-conversation' });
    mockConversation.mockReturnValue({
      conversationId: 'created-conversation',
      title: 'Browser task',
    });
    view.rerender(
      <>
        <SeedBrowserViewer conversationId="new" browserRunId="run-1" />
        <ChatViewHarness messagesQuery={{ data: [], isLoading: false, isFetching: false }} />
      </>,
    );

    await waitFor(() =>
      expect(screen.getByTestId('browser-panel')).toHaveAttribute(
        'data-conversation-id',
        'created-conversation',
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId('browser-panel')).toHaveAttribute('data-browser-run-id', 'run-1'),
    );
    expect(attach).toHaveBeenCalledWith('run-1', 'created-conversation');
    attach.mockRestore();
  });

  test('does not open Browser on chat mount and opens it only after an explicit viewer action', async () => {
    const beginBrowserRun = jest.spyOn(dataService, 'beginBrowserRun');
    const store = createStore();
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    expect(screen.queryByTestId('browser-panel')).not.toBeInTheDocument();
    expect(store.get(browserViewerStateAtom)).toBeNull();
    expect(beginBrowserRun).not.toHaveBeenCalled();

    act(() => store.set(browserViewerConversationAtom, 'new'));
    const panel = await screen.findByTestId('browser-panel');
    expect(panel).toHaveAttribute('data-start-on-open', 'true');
    expect(store.get(browserViewerStateAtom)?.startOnOpen).toBe(true);
    fireEvent.click(screen.getByTestId('consume-browser-start-intent'));
    expect(panel).toHaveAttribute('data-start-on-open', 'false');
    expect(beginBrowserRun).not.toHaveBeenCalled();
    beginBrowserRun.mockRestore();
  });

  test('does not start an existing Browser session again when explicitly reopening its viewer', async () => {
    const beginBrowserRun = jest.spyOn(dataService, 'beginBrowserRun');
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'run-1' });
    act(() => store.set(browserViewerConversationAtom, 'new'));
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    const panel = await screen.findByTestId('browser-panel');
    expect(panel).toHaveAttribute('data-start-on-open', 'true');
    expect(beginBrowserRun).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('consume-browser-start-intent'));
    expect(panel).toHaveAttribute('data-start-on-open', 'false');
    beginBrowserRun.mockRestore();
  });

  test('keeps the panel visible when directly opening the Browser fails', async () => {
    const beginBrowserRun = jest
      .spyOn(dataService, 'beginBrowserRun')
      .mockRejectedValue(new Error('unavailable'));
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new' });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    fireEvent.click(await screen.findByTestId('start-browser'));

    await waitFor(() =>
      expect(beginBrowserRun).toHaveBeenCalledWith({ url: 'https://example.com' }),
    );
    expect(screen.getByTestId('browser-panel')).toBeInTheDocument();
    expect(screen.getByTestId('end-browser')).toBeInTheDocument();
    expect(store.get(browserViewerStateAtom)).toMatchObject({
      conversationId: 'new',
      startOnOpen: false,
      openFailed: true,
      indicatorStatus: 'error',
    });
    beginBrowserRun.mockRestore();
  });

  test('replaces an allocated run when retrying a failed Browser startup', async () => {
    const beginBrowserRun = jest
      .spyOn(dataService, 'beginBrowserRun')
      .mockRejectedValueOnce({
        response: {
          status: 503,
          data: { code: 'BROWSER_RUN_UNAVAILABLE', browserRunId: 'failed-run' },
        },
      })
      .mockResolvedValueOnce({
        runId: 'replacement-run',
        openedAt: '2026-11-29T00:00:00Z',
        sessionLifetime: 'until_closed',
        policyRevision: 'rev-2',
      });
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new' });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    fireEvent.click(await screen.findByTestId('start-browser'));
    await waitFor(() => expect(store.get(browserViewerStateAtom)?.openFailed).toBe(true));
    expect(screen.getByTestId('browser-panel')).toHaveAttribute('data-open-failed', 'true');

    fireEvent.click(screen.getByTestId('retry-browser-start'));
    await waitFor(() =>
      expect(store.get(browserViewerStateAtom)?.browserRunId).toBe('replacement-run'),
    );
    expect(store.get(browserViewerStateAtom)?.openFailed).toBeUndefined();
    expect(beginBrowserRun).toHaveBeenCalledTimes(2);
    beginBrowserRun.mockRestore();
  });

  test('opens a fresh Browser run without treating the previous unknown run as closed', async () => {
    setTestAuthUser({ id: 'owner-A', provider: 'local' });
    const begin = jest
      .spyOn(dataService, 'beginBrowserRun')
      .mockResolvedValueOnce({
        runId: 'fresh-run',
        openedAt: '2026-12-08T00:00:00Z',
        sessionLifetime: 'until_closed',
        policyRevision: 'rev-1',
      })
      .mockResolvedValueOnce({
        runId: 'fresh-run-2',
        openedAt: '2026-12-08T00:00:01Z',
        sessionLifetime: 'until_closed',
        policyRevision: 'rev-1',
      });
    const navigate = jest.spyOn(dataService, 'navigateBrowserRun');
    const close = jest.spyOn(dataService, 'closeBrowserRun').mockResolvedValue(undefined);
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'unknown-run' });
    store.set(browserWorkspaceOpenAtom, true);
    const view = render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    fireEvent.click(await screen.findByTestId('open-new-after-unknown'));

    await waitFor(() => expect(store.get(browserViewerStateAtom)?.browserRunId).toBe('fresh-run'));
    expect(begin).toHaveBeenCalledWith({ url: 'https://example.com' });
    expect(navigate).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(store.get(browserViewerStateAtom)?.previousUnconfirmedRuns).toMatchObject({
      hasUnconfirmed: true,
      latestRun: {
        runId: 'unknown-run',
        identityScopeKey: expect.any(String),
        conversationId: 'new',
      },
    });

    fireEvent.click(screen.getByTestId('open-new-after-unknown'));
    await waitFor(() =>
      expect(store.get(browserViewerStateAtom)?.browserRunId).toBe('fresh-run-2'),
    );
    expect(store.get(browserViewerStateAtom)?.previousUnconfirmedRuns).toMatchObject({
      hasUnconfirmed: true,
      latestRun: {
        runId: 'fresh-run',
        identityScopeKey: expect.any(String),
        conversationId: 'new',
      },
    });
    expect(Object.keys(store.get(browserViewerStateAtom)!.previousUnconfirmedRuns!).sort()).toEqual(
      ['hasUnconfirmed', 'latestRun'],
    );
    expect(navigate).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByTestId('browser-panel')).toHaveAttribute(
      'data-has-unconfirmed-runs',
      'true',
    );

    mockToken = 'rotated-browser-test-session';
    view.rerender(
      <JotaiProvider store={store}>
        <ChatViewHarness messagesQuery={{ ...emptyMessagesQuery }} />
      </JotaiProvider>,
    );
    expect(screen.getByTestId('browser-panel')).toHaveAttribute(
      'data-has-unconfirmed-runs',
      'true',
    );

    fireEvent.click(screen.getByTestId('end-browser'));
    await waitFor(() => expect(close).toHaveBeenCalledWith('fresh-run-2', 'new'));
    await waitFor(() => {
      expect(store.get(browserViewerStateAtom)).toMatchObject({
        conversationId: 'new',
        hidden: true,
        previousUnconfirmedRuns: {
          hasUnconfirmed: true,
          latestRun: { runId: 'fresh-run', conversationId: 'new' },
        },
      });
      expect(store.get(browserViewerStateAtom)?.browserRunId).toBeUndefined();
    });
    expect(close).not.toHaveBeenCalledWith('unknown-run', 'new');
    expect(close).not.toHaveBeenCalledWith('fresh-run', 'new');
    expect(store.get(browserWorkspaceOpenAtom)).toBe(false);
  });

  test('keeps the aggregate unknown marker when a later fresh Browser begin fails', async () => {
    setTestAuthUser({ id: 'owner-A', provider: 'local' });
    const begin = jest
      .spyOn(dataService, 'beginBrowserRun')
      .mockResolvedValueOnce({
        runId: 'fresh-run',
        openedAt: '2026-12-08T00:00:00Z',
        sessionLifetime: 'until_closed',
        policyRevision: 'rev-1',
      })
      .mockRejectedValueOnce(new Error('offline'));
    const navigate = jest.spyOn(dataService, 'navigateBrowserRun');
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'unknown-run' });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    fireEvent.click(await screen.findByTestId('open-new-after-unknown'));
    await waitFor(() => expect(store.get(browserViewerStateAtom)?.browserRunId).toBe('fresh-run'));
    fireEvent.click(screen.getByTestId('open-new-after-unknown'));

    await waitFor(() => expect(store.get(browserViewerStateAtom)?.openFailed).toBe(true));
    expect(store.get(browserViewerStateAtom)?.browserRunId).toBe('fresh-run');
    expect(store.get(browserViewerStateAtom)?.previousUnconfirmedRuns).toMatchObject({
      hasUnconfirmed: true,
      latestRun: { runId: 'fresh-run', conversationId: 'new' },
    });
    expect(begin).toHaveBeenNthCalledWith(1, { url: 'https://example.com' });
    expect(begin).toHaveBeenNthCalledWith(2, { url: 'https://example.com' });
    expect(navigate).not.toHaveBeenCalled();
  });

  test('keeps a dispatched fresh begin and its unknown marker across a normal token refresh', async () => {
    setTestAuthUser({ id: 'owner-A', provider: 'local' });
    let finishBegin!: (value: Awaited<ReturnType<typeof dataService.beginBrowserRun>>) => void;
    const begin = jest.spyOn(dataService, 'beginBrowserRun').mockReturnValue(
      new Promise((resolve) => {
        finishBegin = resolve;
      }),
    );
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'unknown-run' });
    store.set(browserWorkspaceOpenAtom, true);
    const view = render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );
    const capturedAttempt = captureAuthAttempt();

    fireEvent.click(await screen.findByTestId('open-new-after-unknown'));
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
    expect(store.get(browserViewerStateAtom)?.previousUnconfirmedRuns?.hasUnconfirmed).toBe(true);

    mockToken = 'refreshed-browser-test-session';
    view.rerender(
      <JotaiProvider store={store}>
        <ChatViewHarness messagesQuery={{ ...emptyMessagesQuery }} />
      </JotaiProvider>,
    );
    expect(captureAuthAttempt()).toBe(capturedAttempt);
    await act(async () => {
      finishBegin({
        runId: 'fresh-after-refresh',
        openedAt: '2026-12-08T00:00:00Z',
        sessionLifetime: 'until_closed',
        policyRevision: 'rev-1',
      });
    });

    await waitFor(() =>
      expect(store.get(browserViewerStateAtom)?.browserRunId).toBe('fresh-after-refresh'),
    );
    expect(store.get(browserViewerStateAtom)?.previousUnconfirmedRuns).toMatchObject({
      hasUnconfirmed: true,
      latestRun: { runId: 'unknown-run', conversationId: 'new' },
    });
    expect(screen.getByTestId('browser-panel')).toHaveAttribute(
      'data-has-unconfirmed-runs',
      'true',
    );
    view.unmount();
    begin.mockRestore();
  });

  test('retires a pending begin across logout and login for the same account', async () => {
    setTestAuthUser({ id: 'owner-A', provider: 'local' });
    let finishBegin!: (value: Awaited<ReturnType<typeof dataService.beginBrowserRun>>) => void;
    const begin = jest.spyOn(dataService, 'beginBrowserRun').mockReturnValue(
      new Promise((resolve) => {
        finishBegin = resolve;
      }),
    );
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'unknown-run' });
    store.set(browserWorkspaceOpenAtom, true);
    const view = render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    fireEvent.click(await screen.findByTestId('open-new-after-unknown'));
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
    mockChatFormProps.mockClear();
    const logout = beginAuthAttempt('logout');
    finishAuthAttempt(logout);
    const login = beginAuthAttempt('login');
    finishAuthAttempt(login);
    publishAuthIdentity(login, 'owner-A', 'local');
    view.rerender(
      <JotaiProvider store={store}>
        <ChatViewHarness messagesQuery={{ ...emptyMessagesQuery }} />
      </JotaiProvider>,
    );
    await waitFor(() => expect(store.get(browserViewerStateAtom)).toBeNull());
    expect(mockChatFormProps).not.toHaveBeenCalledWith(
      expect.objectContaining({ browserRunId: 'unknown-run' }),
    );

    await act(async () => {
      finishBegin({
        runId: 'retired-run',
        openedAt: '2026-12-08T00:00:00Z',
        sessionLifetime: 'until_closed',
        policyRevision: 'rev-1',
      });
    });
    expect(store.get(browserViewerStateAtom)).toBeNull();
    view.unmount();
    begin.mockRestore();
  });

  test('ignores an old Browser frame status callback after the account lifetime changes', async () => {
    setTestAuthUser({ id: 'owner-A', provider: 'local' });
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'old-run' });
    store.set(browserWorkspaceOpenAtom, true);
    const view = render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    await screen.findByTestId('browser-panel');
    const oldFrameStatus = mockBrowserStatusCallbacks[0];
    expect(oldFrameStatus).toBeDefined();

    const logout = beginLeafAuthAttempt('logout');
    finishAuthAttempt(logout);
    const login = beginLeafAuthAttempt('login');
    finishAuthAttempt(login);
    publishAuthIdentity(login, 'owner-A', 'local');
    await waitFor(() => expect(store.get(browserViewerStateAtom)).toBeNull());

    const identityScopeKey = createBrowserIdentityScope({
      userId: 'owner-A',
      provider: 'local',
      authAttempt: captureAuthAttempt(),
      publishedAuthIdentity: capturePublishedAuthIdentity(),
      leafSessionSnapshot: '',
    }).key;
    act(() =>
      store.set(browserViewerStateAtom, {
        conversationId: 'new',
        identityScopeKey,
        browserRunId: 'new-run',
        indicatorStatus: 'connected',
      }),
    );
    await screen.findByTestId('browser-panel');

    act(() => oldFrameStatus?.('error'));

    expect(store.get(browserViewerStateAtom)).toMatchObject({
      conversationId: 'new',
      identityScopeKey,
      browserRunId: 'new-run',
      indicatorStatus: 'connected',
    });
    view.unmount();
  });

  test('does not write a draft attach after logout and login for the same account', async () => {
    setTestAuthUser({ id: 'owner-A', provider: 'local' });
    let finishAttach!: () => void;
    const attach = jest.spyOn(dataService, 'attachBrowserRun').mockReturnValue(
      new Promise((resolve) => {
        finishAttach = () => resolve(undefined);
      }),
    );
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'draft-run' });
    store.set(browserWorkspaceOpenAtom, true);
    const view = render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    mockParams.mockReturnValue({ conversationId: 'created-conversation' });
    mockConversation.mockReturnValue({ conversationId: 'created-conversation', title: 'Created' });
    view.rerender(
      <JotaiProvider store={store}>
        <ChatViewHarness messagesQuery={{ data: [], isLoading: false, isFetching: false }} />
      </JotaiProvider>,
    );
    await waitFor(() => expect(attach).toHaveBeenCalledWith('draft-run', 'created-conversation'));

    const logout = beginAuthAttempt('logout');
    finishAuthAttempt(logout);
    const login = beginAuthAttempt('login');
    finishAuthAttempt(login);
    publishAuthIdentity(login, 'owner-A', 'local');
    view.rerender(
      <JotaiProvider store={store}>
        <ChatViewHarness messagesQuery={{ data: [], isLoading: false, isFetching: false }} />
      </JotaiProvider>,
    );
    await waitFor(() => expect(store.get(browserViewerStateAtom)).toBeNull());
    await act(async () => finishAttach());
    expect(store.get(browserViewerStateAtom)).toBeNull();

    view.unmount();
    attach.mockRestore();
  });

  test('an old close cannot clear a new run for the same account and conversation', async () => {
    setTestAuthUser({ id: 'owner-A', provider: 'local' });
    let finishClose!: () => void;
    const close = jest.spyOn(dataService, 'closeBrowserRun').mockReturnValue(
      new Promise((resolve) => {
        finishClose = () => resolve(undefined);
      }),
    );
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'old-run' });
    store.set(browserWorkspaceOpenAtom, true);
    const view = render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    fireEvent.click(await screen.findByTestId('end-browser'));
    await waitFor(() => expect(close).toHaveBeenCalledWith('old-run', 'new'));
    const logout = beginAuthAttempt('logout');
    finishAuthAttempt(logout);
    const login = beginAuthAttempt('login');
    finishAuthAttempt(login);
    publishAuthIdentity(login, 'owner-A', 'local');
    view.rerender(
      <JotaiProvider store={store}>
        <ChatViewHarness messagesQuery={{ ...emptyMessagesQuery }} />
      </JotaiProvider>,
    );
    await waitFor(() => expect(store.get(browserViewerStateAtom)).toBeNull());
    const authenticatedMockUser = mockUser;
    if (!authenticatedMockUser) throw new Error('Expected an authenticated Browser owner');
    const identityScopeKey = createBrowserIdentityScope({
      userId: authenticatedMockUser.id,
      provider: authenticatedMockUser.provider,
      authAttempt: captureAuthAttempt(),
      publishedAuthIdentity: capturePublishedAuthIdentity(),
      leafSessionSnapshot: '',
    }).key;
    act(() =>
      store.set(browserViewerStateAtom, {
        conversationId: 'new',
        identityScopeKey,
        operationOwner: {},
        browserRunId: 'new-run',
      }),
    );

    await act(async () => finishClose());
    expect(store.get(browserViewerStateAtom)).toMatchObject({
      conversationId: 'new',
      identityScopeKey,
      browserRunId: 'new-run',
    });
    view.unmount();
    close.mockRestore();
  });

  test('a Leaf generation change fences an old close for the same Leaf account', async () => {
    setTestAuthUser({ id: 'leaf-A', provider: 'leaf' });
    beginLeafSession('leaf-A');
    const originalSession = captureActiveLeafSession();
    expect(originalSession).toBeDefined();
    let finishClose!: () => void;
    const close = jest.spyOn(dataService, 'closeBrowserRun').mockReturnValue(
      new Promise((resolve) => {
        finishClose = () => resolve(undefined);
      }),
    );
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'leaf-old-run' });
    store.set(browserWorkspaceOpenAtom, true);
    const view = render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    fireEvent.click(await screen.findByTestId('end-browser'));
    await waitFor(() => expect(close).toHaveBeenCalledWith('leaf-old-run', 'new'));
    lockActiveLeafSession();
    beginLeafSession('leaf-A');
    const currentSession = captureActiveLeafSession();
    expect(currentSession?.generation).not.toBe(originalSession?.generation);
    view.rerender(
      <JotaiProvider store={store}>
        <ChatViewHarness messagesQuery={{ ...emptyMessagesQuery }} />
      </JotaiProvider>,
    );
    await waitFor(() => expect(store.get(browserViewerStateAtom)).toBeNull());
    const authenticatedMockUser = mockUser;
    if (!authenticatedMockUser) throw new Error('Expected an authenticated LEAF Browser owner');
    const identityScopeKey = createBrowserIdentityScope({
      userId: authenticatedMockUser.id,
      provider: 'leaf',
      authAttempt: captureAuthAttempt(),
      publishedAuthIdentity: capturePublishedAuthIdentity(),
      leafSessionSnapshot: JSON.stringify([currentSession?.accountId, currentSession?.generation]),
    }).key;
    act(() =>
      store.set(browserViewerStateAtom, {
        conversationId: 'new',
        identityScopeKey,
        operationOwner: {},
        browserRunId: 'leaf-new-run',
      }),
    );

    await act(async () => finishClose());
    expect(store.get(browserViewerStateAtom)).toMatchObject({
      conversationId: 'new',
      identityScopeKey,
      browserRunId: 'leaf-new-run',
    });
    view.unmount();
    close.mockRestore();
    lockActiveLeafSession();
  });

  test('ignores a new Browser begin that resolves after its conversation scope changes', async () => {
    setTestAuthUser({ id: 'owner-A', provider: 'local' });
    let finishBegin!: (value: Awaited<ReturnType<typeof dataService.beginBrowserRun>>) => void;
    const begin = jest.spyOn(dataService, 'beginBrowserRun').mockReturnValue(
      new Promise((resolve) => {
        finishBegin = resolve;
      }),
    );
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'unknown-run' });
    store.set(browserWorkspaceOpenAtom, true);
    const view = render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    fireEvent.click(await screen.findByTestId('open-new-after-unknown'));
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
    mockParams.mockReturnValue({ conversationId: 'conversation-2' });
    view.rerender(
      <JotaiProvider store={store}>
        <ChatViewHarness messagesQuery={{ ...emptyMessagesQuery }} />
      </JotaiProvider>,
    );
    await act(async () =>
      finishBegin({
        runId: 'late-fresh-run',
        openedAt: '2026-12-08T00:00:00Z',
        sessionLifetime: 'until_closed',
        policyRevision: 'rev-1',
      }),
    );

    expect(begin).toHaveBeenCalledWith({ url: 'https://example.com' });
    expect(store.get(browserViewerStateAtom)?.browserRunId).toBe('unknown-run');
    expect(store.get(browserViewerStateAtom)?.browserRunId).not.toBe('late-fresh-run');
  });

  test('reconnects by navigating the same owned Browser run', async () => {
    const close = jest.spyOn(dataService, 'closeBrowserRun');
    const begin = jest.spyOn(dataService, 'beginBrowserRun');
    const navigate = jest.spyOn(dataService, 'navigateBrowserRun').mockResolvedValue(undefined);
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'stuck-run' });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    fireEvent.click(await screen.findByTestId('reconnect-browser'));
    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(
        'stuck-run',
        { url: 'https://example.com' },
        expect.any(AbortSignal),
      ),
    );
    expect(close).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
    expect(store.get(browserViewerStateAtom)?.browserRunId).toBe('stuck-run');
    close.mockRestore();
    begin.mockRestore();
    navigate.mockRestore();
  });

  test('does not open a replacement when reconnecting the existing run fails', async () => {
    const close = jest.spyOn(dataService, 'closeBrowserRun');
    const begin = jest.spyOn(dataService, 'beginBrowserRun');
    const navigate = jest
      .spyOn(dataService, 'navigateBrowserRun')
      .mockRejectedValue(new Error('session status unknown'));
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'stuck-run' });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );
    fireEvent.click(await screen.findByTestId('reconnect-browser'));
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(close).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
    expect(store.get(browserViewerStateAtom)).toEqual(
      expect.objectContaining({ conversationId: 'new', browserRunId: 'stuck-run' }),
    );
    close.mockRestore();
    begin.mockRestore();
    navigate.mockRestore();
  });

  test('does not open a replacement if the chat changes during reconnect', async () => {
    let finishNavigate!: () => void;
    const close = jest.spyOn(dataService, 'closeBrowserRun');
    const begin = jest.spyOn(dataService, 'beginBrowserRun');
    const attach = jest.spyOn(dataService, 'attachBrowserRun').mockResolvedValue(undefined);
    const navigate = jest.spyOn(dataService, 'navigateBrowserRun').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishNavigate = resolve;
        }),
    );
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'stuck-run' });
    store.set(browserWorkspaceOpenAtom, true);
    const view = render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );
    try {
      fireEvent.click(await screen.findByTestId('reconnect-browser'));
      await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
      mockParams.mockReturnValue({ conversationId: 'another-chat' });
      mockConversation.mockReturnValue({ conversationId: 'another-chat', title: 'Another' });
      view.rerender(
        <JotaiProvider store={store}>
          <ChatViewHarness messagesQuery={{ ...emptyMessagesQuery }} />
        </JotaiProvider>,
      );
      await act(async () => undefined);
      expect(attach).not.toHaveBeenCalled();
      expect(begin).not.toHaveBeenCalled();
      await act(async () => finishNavigate());
      expect(close).not.toHaveBeenCalled();
      expect(store.get(browserViewerStateAtom)).toEqual(
        expect.objectContaining({ conversationId: 'new', browserRunId: 'stuck-run' }),
      );
    } finally {
      view.unmount();
      close.mockRestore();
      begin.mockRestore();
      attach.mockRestore();
      navigate.mockRestore();
    }
  });

  test('closing while an open is pending waits for and closes that exact run', async () => {
    const lookup = jest
      .spyOn(dataService, 'lookupBrowserRun')
      .mockRejectedValue({ response: { status: 404 } });
    let finishOpening!: (value: {
      runId: string;
      openedAt: string;
      sessionLifetime: 'until_closed';
      policyRevision: string;
    }) => void;
    const begin = jest.spyOn(dataService, 'beginBrowserRun').mockReturnValue(
      new Promise((resolve) => {
        finishOpening = resolve;
      }),
    );
    const close = jest.spyOn(dataService, 'closeBrowserRun').mockResolvedValue(undefined);
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new' });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    await screen.findByTestId('start-browser');
    fireEvent.click(screen.getByTestId('start-browser'));
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('end-browser'));
    expect(lookup).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    finishOpening({
      runId: 'run-pending',
      openedAt: '2026-11-29T00:00:00Z',
      sessionLifetime: 'until_closed',
      policyRevision: 'rev-1',
    });
    await waitFor(() => expect(close).toHaveBeenCalledWith('run-pending', expect.any(String)));
    await waitFor(() => expect(store.get(browserWorkspaceOpenAtom)).toBe(false));
    begin.mockRestore();
    close.mockRestore();
    lookup.mockRestore();
  });

  test('hiding during reconnect aborts navigation and keeps the same run open', async () => {
    let finishNavigate!: () => void;
    const close = jest.spyOn(dataService, 'closeBrowserRun');
    const begin = jest.spyOn(dataService, 'beginBrowserRun').mockResolvedValue({
      runId: 'explicit-reopened-run',
      openedAt: '2026-12-08T00:00:00Z',
      sessionLifetime: 'until_closed',
      policyRevision: 'rev-1',
    });
    let navigationSignal: AbortSignal | undefined;
    const navigate = jest
      .spyOn(dataService, 'navigateBrowserRun')
      .mockImplementation((_runId, _request, signal) => {
        navigationSignal = signal;
        return new Promise<void>((resolve) => {
          finishNavigate = resolve;
        });
      });
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'owned-run' });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );
    fireEvent.click(await screen.findByTestId('reconnect-browser'));
    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('close-browser'));
    expect(screen.queryByTestId('browser-panel')).not.toBeInTheDocument();
    expect(navigationSignal?.aborted).toBe(true);
    await act(async () => finishNavigate());
    expect(close).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
    expect(store.get(browserWorkspaceOpenAtom)).toBe(false);
    expect(store.get(browserViewerStateAtom)?.hidden).toBe(true);
    expect(store.get(browserViewerStateAtom)?.closingRunId).toBeUndefined();
    expect(store.get(browserViewerStateAtom)?.browserRunId).toBe('owned-run');
    close.mockRestore();
    begin.mockRestore();
    navigate.mockRestore();
  });

  test('keeps a late open hidden and consumes its cancelled start intent', async () => {
    let finishOpening!: (value: Awaited<ReturnType<typeof dataService.beginBrowserRun>>) => void;
    const begin = jest.spyOn(dataService, 'beginBrowserRun').mockReturnValue(
      new Promise((resolve) => {
        finishOpening = resolve;
      }),
    );
    const close = jest.spyOn(dataService, 'closeBrowserRun');
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', startOnOpen: true });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );
    fireEvent.click(await screen.findByTestId('start-browser'));
    fireEvent.click(screen.getByTestId('close-browser'));
    await act(async () =>
      finishOpening({
        runId: 'late-owned-run',
        openedAt: '2026-12-08T00:00:00Z',
        sessionLifetime: 'until_closed',
        policyRevision: 'rev-1',
      }),
    );
    expect(store.get(browserViewerStateAtom)).toMatchObject({
      browserRunId: 'late-owned-run',
      hidden: true,
      startOnOpen: false,
    });
    expect(store.get(browserWorkspaceOpenAtom)).toBe(false);
    expect(screen.queryByTestId('browser-panel')).not.toBeInTheDocument();
    expect(begin).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  test('marks a failed open without a run as an error and still permits hiding', async () => {
    jest.spyOn(dataService, 'beginBrowserRun').mockRejectedValue({ response: { status: 503 } });
    const close = jest.spyOn(dataService, 'closeBrowserRun');
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', startOnOpen: true });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );
    fireEvent.click(await screen.findByTestId('start-browser'));
    await waitFor(() =>
      expect(store.get(browserViewerStateAtom)).toMatchObject({
        openFailed: true,
        startOnOpen: false,
        indicatorStatus: 'error',
      }),
    );
    fireEvent.click(screen.getByTestId('close-browser'));
    expect(screen.queryByTestId('browser-panel')).not.toBeInTheDocument();
    expect(store.get(browserWorkspaceOpenAtom)).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(store.get(browserViewerStateAtom)?.indicatorStatus).not.toBe('ended');
  });

  test('uses the pending open run when lookup fails and keeps it for an uncertain close retry', async () => {
    const lookup = jest
      .spyOn(dataService, 'lookupBrowserRun')
      .mockRejectedValue({ response: { status: 503 } });
    let finishOpening!: (value: {
      runId: string;
      openedAt: string;
      sessionLifetime: 'until_closed';
      policyRevision: string;
    }) => void;
    const begin = jest.spyOn(dataService, 'beginBrowserRun').mockReturnValue(
      new Promise((resolve) => {
        finishOpening = resolve;
      }),
    );
    const close = jest
      .spyOn(dataService, 'closeBrowserRun')
      .mockRejectedValueOnce(new Error('cleanup unknown'))
      .mockResolvedValueOnce(undefined);
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new' });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    fireEvent.click(await screen.findByTestId('start-browser'));
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('end-browser'));
    finishOpening({
      runId: 'exact-pending-run',
      openedAt: '2026-11-29T00:00:00Z',
      sessionLifetime: 'until_closed',
      policyRevision: 'rev-1',
    });

    await waitFor(() => {
      expect(close).toHaveBeenCalledWith('exact-pending-run', expect.any(String));
      expect(store.get(browserViewerStateAtom)).toMatchObject({
        browserRunId: 'exact-pending-run',
        closingRunId: 'exact-pending-run',
      });
      expect(store.get(browserWorkspaceOpenAtom)).toBe(true);
    });

    fireEvent.click(screen.getByTestId('end-browser'));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
    expect(close).toHaveBeenLastCalledWith('exact-pending-run', expect.any(String));
    await waitFor(() => expect(store.get(browserWorkspaceOpenAtom)).toBe(false));

    begin.mockRestore();
    close.mockRestore();
    lookup.mockRestore();
  });

  test('closing an unconfirmed opening uses the run returned by the failed request', async () => {
    const lookup = jest
      .spyOn(dataService, 'lookupBrowserRun')
      .mockRejectedValue({ response: { status: 404 } });
    let failOpening!: (error: unknown) => void;
    const begin = jest.spyOn(dataService, 'beginBrowserRun').mockReturnValue(
      new Promise((_resolve, reject) => {
        failOpening = reject;
      }),
    );
    const close = jest.spyOn(dataService, 'closeBrowserRun').mockResolvedValue(undefined);
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new' });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    fireEvent.click(await screen.findByTestId('start-browser'));
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('end-browser'));
    failOpening({
      response: {
        status: 503,
        data: { code: 'BROWSER_RUN_UNAVAILABLE', browserRunId: 'run-unconfirmed' },
      },
    });
    await waitFor(() => expect(close).toHaveBeenCalledWith('run-unconfirmed', expect.any(String)));
    await waitFor(() => expect(store.get(browserWorkspaceOpenAtom)).toBe(false));
    begin.mockRestore();
    close.mockRestore();
    lookup.mockRestore();
  });

  test('preserves a new Browser open request that arrives while the previous session is closing', async () => {
    let finishClose!: () => void;
    const close = jest.spyOn(dataService, 'closeBrowserRun').mockReturnValue(
      new Promise((resolve) => {
        finishClose = () => resolve(undefined);
      }),
    );
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new', browserRunId: 'run-old' });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );

    fireEvent.click(await screen.findByTestId('end-browser'));
    await waitFor(() => expect(close).toHaveBeenCalledWith('run-old', expect.any(String)));
    const revisionBeforeReopen = store.get(browserViewerOpenRevisionAtom);
    act(() => store.set(browserViewerConversationAtom, 'new'));
    expect(store.get(browserViewerOpenRevisionAtom)).toBe(revisionBeforeReopen + 1);

    await act(async () => finishClose());

    await waitFor(() => {
      expect(store.get(browserViewerStateAtom)).toMatchObject({
        conversationId: 'new',
        startOnOpen: true,
        hidden: false,
      });
      expect(store.get(browserViewerStateAtom)?.browserRunId).toBeUndefined();
      expect(store.get(browserWorkspaceOpenAtom)).toBe(true);
    });
    close.mockRestore();
  });

  test('stops an allocated run before its open request returns and ignores a late response', async () => {
    let finishOpening!: (value: {
      runId: string;
      openedAt: string;
      sessionLifetime: 'until_closed';
      policyRevision: string;
    }) => void;
    const begin = jest.spyOn(dataService, 'beginBrowserRun').mockReturnValue(
      new Promise((resolve) => {
        finishOpening = resolve;
      }),
    );
    const close = jest.spyOn(dataService, 'closeBrowserRun').mockResolvedValue(undefined);
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new' });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );
    fireEvent.click(await screen.findByTestId('start-browser'));
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('end-browser'));
    expect(close).not.toHaveBeenCalled();
    finishOpening({
      runId: 'pending-run',
      openedAt: '2026-11-29T00:00:00Z',
      sessionLifetime: 'until_closed',
      policyRevision: 'rev-1',
    });
    await waitFor(() => expect(close).toHaveBeenCalledWith('pending-run', expect.any(String)));
    await waitFor(() => expect(store.get(browserViewerStateAtom)).toBeNull());
    await waitFor(() => expect(store.get(browserViewerStateAtom)).toBeNull());
    begin.mockRestore();
    close.mockRestore();
  });

  test('retains the exact run for retry when closing during open fails', async () => {
    let finishOpening!: (value: {
      runId: string;
      openedAt: string;
      sessionLifetime: 'until_closed';
      policyRevision: string;
    }) => void;
    const begin = jest.spyOn(dataService, 'beginBrowserRun').mockReturnValue(
      new Promise((resolve) => {
        finishOpening = resolve;
      }),
    );
    const close = jest
      .spyOn(dataService, 'closeBrowserRun')
      .mockRejectedValueOnce(new Error('cleanup failed'))
      .mockResolvedValueOnce(undefined);
    const store = createStore();
    store.set(browserViewerStateAtom, { conversationId: 'new' });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );
    fireEvent.click(await screen.findByTestId('start-browser'));
    await waitFor(() => expect(begin).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('end-browser'));
    finishOpening({
      runId: 'retry-run',
      openedAt: '2026-11-29T00:00:00Z',
      sessionLifetime: 'until_closed',
      policyRevision: 'rev-1',
    });
    await waitFor(() => expect(store.get(browserViewerStateAtom)?.browserRunId).toBe('retry-run'));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId('end-browser'));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
    expect(close).toHaveBeenLastCalledWith('retry-run', expect.any(String));
    begin.mockRestore();
    close.mockRestore();
  });

  test('hiding and showing Browser keeps the same session without opening or closing it', async () => {
    const begin = jest.spyOn(dataService, 'beginBrowserRun');
    const close = jest.spyOn(dataService, 'closeBrowserRun');
    setTestAuthUser({ id: 'owner-A', provider: 'local' });
    window.history.pushState({}, '', '/c/new');
    const store = createStore();
    store.set(browserViewerStateAtom, {
      conversationId: 'new',
      browserRunId: 'run-1',
    });
    store.set(browserWorkspaceOpenAtom, true);
    render(
      <JotaiProvider store={store}>
        <ChatViewHarness />
      </JotaiProvider>,
    );
    await screen.findByTestId('browser-panel');

    fireEvent.click(screen.getByTestId('close-browser'));

    await waitFor(() =>
      expect(store.get(browserViewerStateAtom)).toMatchObject({
        conversationId: 'new',
        browserRunId: 'run-1',
        hidden: true,
      }),
    );
    expect(store.get(browserWorkspaceOpenAtom)).toBe(false);
    expect(window.location.pathname).toBe('/c/new');
    expect(screen.queryByTestId('browser-panel')).not.toBeInTheDocument();

    act(() => store.set(browserViewerConversationAtom, 'new'));
    expect(await screen.findByTestId('browser-panel')).toHaveAttribute(
      'data-browser-run-id',
      'run-1',
    );
    expect(begin).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/c/new');
    begin.mockRestore();
    close.mockRestore();
  });
});

describe('ChatView page heading', () => {
  beforeEach(() => {
    mockLeafLifecycle = undefined;
    mockUser = null;
    mockParams.mockReturnValue({});
    mockConversation.mockReturnValue(null);
    mockLatestMessage.mockReturnValue(null);
    mockMobileProps.mockClear();
  });

  test('exposes a single h1 to assistive technology', () => {
    render(<ChatView messagesQuery={{ data: undefined, isLoading: false, isFetching: false }} />);

    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
  });

  test('identifies the fixed Master instead of calling it a new chat', async () => {
    setTestAuthUser({ id: 'user-1', provider: 'local' });
    mockLeafLifecycle = {
      accountId: 'user-1',
      context: {
        data: {
          room: {
            state: 'READY',
            type: 'single',
            groupIds: ['1'],
          },
        },
      },
    };
    mockParams.mockReturnValue({ conversationId: 'master-id' });
    mockConversation.mockReturnValue({ conversationId: 'master-id', title: 'New Chat' });
    const resolve = jest
      .spyOn(dataService, 'resolveLeafMasterConversation')
      .mockResolvedValue({ conversationId: 'master-id' });
    try {
      render(<ChatView messagesQuery={{ data: [], isLoading: false, isFetching: false }} />);
      await waitFor(() =>
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
          'com_ui_leaf_assistant',
        ),
      );
    } finally {
      resolve.mockRestore();
    }
  });

  test('keeps the heading visually hidden', () => {
    render(<ChatViewHarness />);

    expect(screen.getByRole('heading', { level: 1 })).toHaveClass('sr-only');
  });

  test('announces a localized new chat heading on the landing page', () => {
    render(<ChatView messagesQuery={{ data: undefined, isLoading: false, isFetching: false }} />);

    expect(screen.getByRole('heading', { level: 1, name: 'New chat' })).toBeInTheDocument();
  });

  test('uses the conversation title once a conversation is open', () => {
    mockParams.mockReturnValue({ conversationId: 'convo-1' });
    mockConversation.mockReturnValue({ conversationId: 'convo-1', title: 'Deploy checklist' });

    render(<ChatView messagesQuery={{ data: undefined, isLoading: false, isFetching: false }} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Deploy checklist' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Approved WhatsApp replies' }),
    ).not.toBeInTheDocument();
  });

  test('falls back to the localized heading when a title is blank', () => {
    mockParams.mockReturnValue({ conversationId: 'convo-1' });
    mockConversation.mockReturnValue({ conversationId: 'convo-1', title: '   ' });

    render(<ChatView messagesQuery={{ data: undefined, isLoading: false, isFetching: false }} />);

    expect(screen.getByRole('heading', { level: 1, name: 'New chat' })).toBeInTheDocument();
  });

  test('prefers the localized heading over a stale title on the landing page', () => {
    mockConversation.mockReturnValue({ conversationId: 'new', title: 'New Chat' });

    render(<ChatView messagesQuery={{ data: undefined, isLoading: false, isFetching: false }} />);

    expect(screen.getByRole('heading', { level: 1, name: 'New chat' })).toBeInTheDocument();
  });

  test('ignores a Recoil title that belongs to a different conversation than the route', () => {
    mockParams.mockReturnValue({ conversationId: 'convo-2' });
    mockConversation.mockReturnValue({ conversationId: 'convo-1', title: 'Previous chat' });

    render(<ChatView messagesQuery={{ data: undefined, isLoading: false, isFetching: false }} />);

    expect(screen.getByRole('heading', { level: 1, name: 'New chat' })).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { level: 1, name: 'Previous chat' }),
    ).not.toBeInTheDocument();
  });

  test('passes the branch-selected tail to the assistant in the header', () => {
    const selectedTail = { messageId: 'selected-tail' } as TMessage;
    mockParams.mockReturnValue({ conversationId: 'convo-1' });
    mockConversation.mockReturnValue({ conversationId: 'convo-1', title: 'Chat' });
    mockLatestMessage.mockReturnValue(selectedTail);

    render(
      <ChatView
        messagesQuery={{
          data: [{ messageId: 'raw-array-tail' } as TMessage],
          isLoading: false,
          isFetching: false,
        }}
      />,
    );

    expect(mockLatestMessage).toHaveBeenCalledWith(0, 'convo-1');
    expect(screen.getByTestId('mobile-assistant').closest('header')).not.toBeNull();
    expect(mockMobileProps).toHaveBeenCalledWith(
      expect.objectContaining({ latestMessage: selectedTail }),
    );
  });

  test('resets composer focus when the route changes conversations', async () => {
    mockParams.mockReturnValue({ conversationId: 'convo-1' });
    mockConversation.mockReturnValue({ conversationId: 'convo-1', title: 'First' });
    const { rerender } = render(
      <ChatView
        messagesQuery={{
          data: [{ messageId: 'message-1' } as TMessage],
          isLoading: false,
          isFetching: false,
        }}
      />,
    );

    fireEvent.click(screen.getByTestId('focus-composer'));
    await waitFor(() =>
      expect(screen.getByTestId('mobile-assistant')).toHaveAttribute('data-focused', 'true'),
    );

    mockParams.mockReturnValue({ conversationId: 'convo-2' });
    mockConversation.mockReturnValue({ conversationId: 'convo-2', title: 'Second' });
    rerender(
      <ChatView
        messagesQuery={{
          data: [{ messageId: 'message-2' } as TMessage],
          isLoading: false,
          isFetching: false,
        }}
      />,
    );

    await waitFor(() =>
      expect(screen.getByTestId('mobile-assistant')).toHaveAttribute('data-focused', 'false'),
    );
  });
});

describe('ChatView composer preferences', () => {
  beforeEach(() => {
    mockParams.mockReturnValue({});
    mockConversation.mockReturnValue(null);
    mockChatFormProps.mockClear();
    localStorage.clear();
  });

  /** ChatForm used to read this preference itself via `useRecoilValue(store.enterToSend)`,
   *  reaching into app-global state the composer only consumes. ChatView now owns the
   *  read and passes it down, the same boundary `showComposerTips` already follows. */
  test('reads the persisted enterToSend preference and passes it into ChatForm', () => {
    localStorage.setItem('enterToSend', JSON.stringify(true));

    render(<ChatViewHarness />);

    expect(mockChatFormProps).toHaveBeenCalledWith(expect.objectContaining({ enterToSend: true }));
  });

  /** The same boundary for the dictation preferences: ChatForm consumes them
   *  but ChatView owns the reads. */
  test('passes the persisted Auto Send Text preference and the speech init state', () => {
    localStorage.setItem('autoSendText', JSON.stringify(3));

    render(<ChatViewHarness />);

    expect(mockChatFormProps).toHaveBeenCalledWith(
      expect.objectContaining({ autoSendText: 3, speechSettingsInitialized: false }),
    );
  });

  test.each([true, false])('passes routePending=%p into ChatForm', (routePending) => {
    render(<ChatViewHarness routePending={routePending} />);
    expect(mockChatFormProps).toHaveBeenCalledWith(expect.objectContaining({ routePending }));
  });

  test('defaults to Enter-to-send when nothing is persisted', () => {
    render(<ChatViewHarness />);

    expect(mockChatFormProps).toHaveBeenCalledWith(expect.objectContaining({ enterToSend: true }));
  });
});

describe('ChatView composer column', () => {
  beforeEach(() => {
    mockParams.mockReturnValue({ conversationId: 'convo-1' });
    mockConversation.mockReturnValue({ conversationId: 'convo-1', title: 'Deploy checklist' });
  });

  /* The composer's in-flight steer overlay is painted above the composer's top
     edge, so a scroll container here would clip it out of sight for the whole
     run. The gutter that lines the column up with the messages has to be
     reserved with padding instead. */
  test('reserves the message column gutter without becoming a scroll container', () => {
    const { container } = render(
      <ChatView messagesQuery={{ data: undefined, isLoading: false, isFetching: false }} />,
    );

    const composerColumn = container.querySelector('.scrollbar-gutter-spacer');

    expect(composerColumn).not.toBeNull();
    expect(composerColumn).not.toHaveClass('overflow-y-auto');
    expect(composerColumn).not.toHaveClass('scrollbar-gutter-stable');
  });

  test('allocates remaining height to messages and prevents the composer from shrinking', () => {
    const { container } = render(
      <ChatView messagesQuery={{ data: undefined, isLoading: false, isFetching: false }} />,
    );
    const composerColumn = container.querySelector('.scrollbar-gutter-spacer');
    expect(composerColumn).toHaveClass('min-w-0', 'shrink-0');
    expect(composerColumn?.parentElement).toHaveClass('min-h-0', 'min-w-0', 'flex-1');
    expect(composerColumn?.parentElement).not.toHaveClass('h-full');
    expect(screen.getByRole('heading', { level: 1 }).parentElement).toHaveClass(
      'min-h-0',
      'min-w-0',
      'overflow-clip',
    );
  });

  test.each([0, 1])('exposes the composer anchor for chat pane %i', (index) => {
    const { container } = render(<ChatViewHarness index={index} />);

    expect(container.querySelector(`[data-chat-composer-band="${index}"]`)).toBeInTheDocument();
  });
});

describe('ChatView route-owned message acquisition', () => {
  test('shows the welcome screen when a saved conversation has no messages', () => {
    mockParams.mockReturnValue({ conversationId: 'voice-convo' });
    mockConversation.mockReturnValue({ conversationId: 'voice-convo', title: 'New Chat' });
    render(<ChatView messagesQuery={{ data: [], isLoading: false, isFetching: false }} />);

    expect(screen.getByTestId('landing')).toBeInTheDocument();
    expect(screen.queryByTestId('messages-view')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  test('does not show a welcome screen when an empty cached result failed to refresh', () => {
    mockParams.mockReturnValue({ conversationId: 'convo-1' });
    mockConversation.mockReturnValue({ conversationId: 'convo-1', title: 'New Chat' });
    render(
      <ChatView messagesQuery={{ data: [], isLoading: false, isFetching: false, isError: true }} />,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('landing')).not.toBeInTheDocument();
  });

  test('shows a retryable error when the message read fails', () => {
    mockParams.mockReturnValue({ conversationId: 'voice-convo' });
    mockConversation.mockReturnValue({ conversationId: 'voice-convo', title: 'New Chat' });
    const refetch = jest.fn();
    render(
      <ChatView
        messagesQuery={{
          data: undefined,
          isLoading: false,
          isFetching: false,
          isError: true,
          refetch: refetch as never,
        }}
      />,
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    screen.getByRole('button', { name: 'com_ui_leaf_retry' }).click();
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('messages-view')).not.toBeInTheDocument();
  });

  test('shows a retryable error without hiding cached messages when refresh fails', () => {
    mockParams.mockReturnValue({ conversationId: 'voice-convo' });
    mockConversation.mockReturnValue({ conversationId: 'voice-convo', title: 'New Chat' });
    const refetch = jest.fn();
    const cachedMessage = {
      messageId: 'cached-message',
      parentMessageId: null,
    } as TMessage;
    render(
      <ChatView
        messagesQuery={{
          data: [cachedMessage],
          isLoading: false,
          isFetching: false,
          isError: true,
          refetch: refetch as never,
        }}
      />,
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByTestId('messages-view')).toHaveAttribute('data-message-count', '1');
    screen.getByRole('button', { name: 'com_ui_leaf_retry' }).click();
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  test('does not acquire messages itself and keeps resume gated through background revalidation', () => {
    mockParams.mockReturnValue({ conversationId: 'convo-1' });
    mockConversation.mockReturnValue({ conversationId: 'convo-1', title: 'Deploy checklist' });
    const read = jest.spyOn(dataService, 'getMessagesByConvoId');
    const { rerender, unmount } = render(
      <ChatView messagesQuery={{ data: [], isLoading: false, isFetching: true }} />,
    );
    try {
      expect(read).not.toHaveBeenCalled();
      expect(useResumeOnLoad).toHaveBeenLastCalledWith('convo-1', undefined, 0, false);
      rerender(<ChatView messagesQuery={{ data: [], isLoading: false, isFetching: false }} />);
      expect(useResumeOnLoad).toHaveBeenLastCalledWith('convo-1', undefined, 0, true);
      expect(read).not.toHaveBeenCalled();
    } finally {
      unmount();
      read.mockRestore();
    }
  });
});

describe('ChatView composer overlay stacking', () => {
  test('layers composer overlays above positioned tool glyphs in the message column', () => {
    const { container } = render(<ChatViewHarness />);

    const composerColumn = container.querySelector('.scrollbar-gutter-spacer');

    expect(composerColumn).toHaveClass('[view-transition-name:chat-form]');
    expect(composerColumn).toHaveClass('relative', 'z-10');
  });
});

describe('ChatView scroll ownership', () => {
  test('does not make a non-landing chat pane an additional scroll container', () => {
    mockParams.mockReturnValue({ conversationId: 'convo-1' });
    mockConversation.mockReturnValue({ conversationId: 'convo-1', title: 'Conversation' });
    const message = { messageId: 'message-1', parentMessageId: null } as TMessage;
    const { container } = render(
      <ChatView messagesQuery={{ data: [message], isLoading: false, isFetching: false }} />,
    );

    const chatPane = container.querySelector('[data-chat-pane="0"]');
    const chatLayout = screen.getByRole('heading', { level: 1 }).parentElement;
    expect(chatLayout).toHaveClass('overflow-clip');
    expect(chatLayout).not.toHaveClass('overflow-hidden');
    expect(chatLayout?.querySelector('[data-chat-pane="0"]')).toBe(chatPane);
    expect(chatPane?.querySelector('[data-chat-composer-band="0"]')).toBeInTheDocument();
    expect(chatPane).toHaveClass('overflow-hidden');
    expect(chatPane).not.toHaveClass('overflow-y-auto');
    expect(chatPane?.querySelectorAll('.overflow-y-auto')).toHaveLength(1);
    expect(chatPane?.querySelector('[data-message-scroll-anchor]')).toBeInTheDocument();
  });
});

describe('ChatView draft saving', () => {
  beforeEach(() => {
    mockParams.mockReturnValue({});
    mockConversation.mockReturnValue(null);
    mockAskHostSaveDrafts.mockReset();
  });

  /** A host that supplies its own chat settings drives ask-answer draft saving too. */
  test.each([true, false])('hands the host saveDrafts=%s to ask-answer drafts', (saveDrafts) => {
    render(
      <ChatSettingsContext.Provider value={{ ...defaultChatSettings, saveDrafts }}>
        <ChatViewHarness />
      </ChatSettingsContext.Provider>,
    );

    expect(mockAskHostSaveDrafts).toHaveBeenLastCalledWith(saveDrafts);
  });
});

describe('ChatView landing footer', () => {
  beforeEach(() => {
    mockParams.mockReturnValue({});
    mockConversation.mockReturnValue(null);
    mockConfiguredFooter = false;
    mockLandingFooter = true;
    mockChatFormProps.mockClear();
  });

  test('renders the full footer beneath the welcome screen by default', () => {
    render(<ChatViewHarness />);

    expect(screen.getByTestId('landing-footer')).toBeInTheDocument();
    expect(screen.queryByTestId('configured-footer')).not.toBeInTheDocument();
    expect(mockChatFormProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ footerBelow: true }),
    );
  });

  test('drops the welcome screen footer when the deployment turns it off', () => {
    mockLandingFooter = false;

    render(<ChatViewHarness />);

    expect(screen.queryByTestId('landing-footer')).not.toBeInTheDocument();
    expect(screen.queryByTestId('configured-footer')).not.toBeInTheDocument();
    expect(mockChatFormProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ footerBelow: false }),
    );
  });

  test('keeps a configured footer on the welcome screen when the full footer is off', () => {
    mockLandingFooter = false;
    mockConfiguredFooter = true;

    render(<ChatViewHarness />);

    expect(screen.queryByTestId('landing-footer')).not.toBeInTheDocument();
    expect(screen.getByTestId('configured-footer')).toBeInTheDocument();
    expect(mockChatFormProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ footerBelow: true }),
    );
  });
});

describe('Matter alongside chat', () => {
  test.each([true, false])(
    'keeps chat and composer available while matter detail opens and closes (wide=%s)',
    async (wide) => {
      const previous = window.matchMedia;
      window.matchMedia = jest.fn().mockImplementation((query: string) => ({
        matches: query === '(min-width: 1024px)' && wide,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      }));
      mockMatterAccess = true;
      mockParams.mockReturnValue({ conversationId: 'convo-1' });
      mockConversation.mockReturnValue({ conversationId: 'convo-1', title: 'Conversation' });
      const store = createStore();
      store.set(matterPanelOpenAtom, true);
      try {
        const { container } = render(
          <JotaiProvider store={store}>
            <ChatViewHarness />
          </JotaiProvider>,
        );
        const chat = container.querySelector('[data-chat-pane="0"]');
        expect(chat).toBeVisible();
        expect(screen.getByTestId('focus-composer')).toBeVisible();
        fireEvent.click(screen.getByRole('button', { name: 'Matter list' }));
        expect(screen.getByRole('button', { name: 'Matter detail' })).toBeVisible();
        expect(chat).toBeVisible();
        expect(screen.getByTestId('focus-composer')).toBeVisible();
        fireEvent.click(screen.getByRole('button', { name: 'Matter detail' }));
        expect(screen.getByRole('button', { name: 'Matter list' })).toBeVisible();
        expect(chat).toBeVisible();
      } finally {
        mockMatterAccess = false;
        window.matchMedia = previous;
      }
    },
  );
});

function SetSidebarForMatter() {
  const set = useSetRecoilState(appStore.sidebarExpanded);
  const value = useRecoilValue(appStore.sidebarExpanded);
  return (
    <>
      <span data-testid="sidebar-state">{String(value)}</span>
      <button onClick={() => set(true)}>{mockPanelLabels.openSidebar}</button>
      <button onClick={() => set(false)}>{mockPanelLabels.closeSidebar}</button>
    </>
  );
}

describe('Matter sidebar handoff', () => {
  test.each([true, false])(
    'restores the initial sidebar state %s when unchanged',
    async (initial) => {
      localStorage.setItem('unifiedSidebarExpanded', JSON.stringify(initial));
      mockMatterAccess = true;
      mockParams.mockReturnValue({ conversationId: 'convo-1' });
      mockConversation.mockReturnValue({ conversationId: 'convo-1', title: 'Conversation' });
      const store = createStore();
      store.set(matterPanelOpenAtom, true);
      try {
        render(
          <RecoilRoot initializeState={({ set }) => set(appStore.sidebarExpanded, initial)}>
            <JotaiProvider store={store}>
              <SetSidebarForMatter />
              <ChatViewHarness />
            </JotaiProvider>
          </RecoilRoot>,
        );
        await waitFor(() => expect(screen.getByTestId('sidebar-state')).toHaveTextContent('false'));
        fireEvent.click(screen.getByRole('button', { name: 'Close Matter' }));
        await waitFor(() =>
          expect(screen.getByTestId('sidebar-state')).toHaveTextContent(String(initial)),
        );
      } finally {
        mockMatterAccess = false;
      }
    },
  );
  test('respects manual sidebar changes while Matter is open', async () => {
    localStorage.setItem('unifiedSidebarExpanded', 'true');
    mockMatterAccess = true;
    mockParams.mockReturnValue({ conversationId: 'convo-1' });
    mockConversation.mockReturnValue({ conversationId: 'convo-1', title: 'Conversation' });
    const store = createStore();
    store.set(matterPanelOpenAtom, true);
    try {
      render(
        <RecoilRoot initializeState={({ set }) => set(appStore.sidebarExpanded, true)}>
          <JotaiProvider store={store}>
            <SetSidebarForMatter />
            <ChatViewHarness />
          </JotaiProvider>
        </RecoilRoot>,
      );
      await waitFor(() => expect(screen.getByTestId('sidebar-state')).toHaveTextContent('false'));
      fireEvent.click(screen.getByRole('button', { name: 'Open sidebar manually' }));
      fireEvent.click(screen.getByRole('button', { name: 'Close sidebar manually' }));
      fireEvent.click(screen.getByRole('button', { name: 'Close Matter' }));
      expect(screen.getByTestId('sidebar-state')).toHaveTextContent('false');
    } finally {
      mockMatterAccess = false;
    }
  });
});

test('does not restore the previous account sidebar state after an account switch', async () => {
  localStorage.setItem('unifiedSidebarExpanded', 'true');
  mockMatterAccess = true;
  setTestAuthUser({ id: 'account-a', provider: 'local' });
  mockParams.mockReturnValue({ conversationId: 'convo-1' });
  mockConversation.mockReturnValue({ conversationId: 'convo-1', title: 'Conversation' });
  const store = createStore();
  store.set(matterPanelOpenAtom, true);
  try {
    const view = render(
      <RecoilRoot initializeState={({ set }) => set(appStore.sidebarExpanded, true)}>
        <JotaiProvider store={store}>
          <SetSidebarForMatter />
          <ChatViewHarness />
        </JotaiProvider>
      </RecoilRoot>,
    );
    await waitFor(() => expect(screen.getByTestId('sidebar-state')).toHaveTextContent('false'));
    setTestAuthUser({ id: 'account-b', provider: 'local' });
    view.rerender(
      <RecoilRoot initializeState={({ set }) => set(appStore.sidebarExpanded, true)}>
        <JotaiProvider store={store}>
          <SetSidebarForMatter />
          <ChatViewHarness />
        </JotaiProvider>
      </RecoilRoot>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close Matter' }));
    expect(screen.getByTestId('sidebar-state')).toHaveTextContent('false');
  } finally {
    mockMatterAccess = false;
    mockUser = null;
  }
});
