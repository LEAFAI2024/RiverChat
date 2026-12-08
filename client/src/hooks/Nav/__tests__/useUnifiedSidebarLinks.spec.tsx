import { createElement, useLayoutEffect, useRef, useState } from 'react';
import { getDefaultStore } from 'jotai';
import { Folder, NotebookPen } from 'lucide-react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook as renderTestHook,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  captureAuthAttempt,
  capturePublishedAuthIdentity,
  dataService,
  PermissionTypes,
  Permissions,
  publishAuthIdentity,
  QueryKeys,
} from 'librechat-data-provider';
import type { ComponentType } from 'react';
import type { BrowserIdentityScope } from '~/components/Chat/browser/scope';
import type { NavLink } from '~/common';
import {
  createBrowserRunStatusQueryKey,
  createBrowserIdentityScope,
  isBrowserIdentityCurrent,
  useBrowserIdentityScope,
} from '~/components/Chat/browser/scope';
import {
  beginAuthAttempt,
  beginLeafSession,
  finishAuthAttempt,
  lockActiveLeafSession,
} from '~/data-provider/Leaf/session';
import {
  browserViewerConversationAtom,
  browserViewerStateAtom,
} from '~/components/Chat/browser/state';
import { BrowserViewerPanel } from '~/components/Chat/browser/Panel';
import { matterPanelOpenAtom } from '~/components/Leaf/matterPanel';
import useUnifiedSidebarLinks from '../useUnifiedSidebarLinks';
import { AuthContext } from '~/hooks/AuthContext';

const mockNavigate = jest.fn();
const mockAuthContext = jest.fn();
const mockUseSideNavLinks = jest.fn();
const mockSelectAgent = jest.fn();
const mockShowToast = jest.fn();
let mockMatterUser: { personalization?: { matterDefaultAgentId?: string } } | undefined;
let mockAgentMap: Record<string, { id: string; name: string }> | undefined;
let mockStartupConfig = { interface: {} as Record<string, unknown> };
let mockPathname = '/c/new';
let mockSearch = '';
let mockHash = '';

jest.mock('@librechat/client', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement('div', null, children);
  const action = ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) =>
    React.createElement('button', { type: 'button', ...props }, children);
  return {
    Alert: ({ children }: { children: React.ReactNode }) =>
      React.createElement('div', null, children),
    Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) =>
      React.createElement('button', props, children),
    AlertDialog: ({ children, open }: { children: React.ReactNode; open?: boolean }) =>
      open ? React.createElement('div', null, children) : null,
    AlertDialogContent: wrapper,
    AlertDialogFooter: wrapper,
    AlertDialogHeader: wrapper,
    AlertDialogTitle: wrapper,
    AlertDialogDescription: wrapper,
    AlertDialogCancel: action,
    AlertDialogAction: action,
    useToastContext: () => ({ showToast: mockShowToast }),
  };
});

jest.mock('react-router-dom', () => ({
  useLocation: () => ({ pathname: mockPathname, search: mockSearch, hash: mockHash }),
  useNavigate: () => mockNavigate,
}));
jest.mock('recoil', () => ({ useRecoilValue: () => undefined }));
jest.mock('librechat-data-provider/react-query', () => ({
  useUserKeyQuery: () => ({ data: { expiresAt: undefined } }),
}));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  getConfigDefaults: () => ({ interface: {} }),
  getEndpointField: () => undefined,
  SystemRoles: { ADMIN: 'ADMIN' },
}));
jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({ data: {} }),
  useGetStartupConfig: () => ({ data: mockStartupConfig }),
  useGetUserQuery: () => ({ data: mockMatterUser }),
  useInsightsAccessQuery: () => ({ data: undefined }),
}));
jest.mock('~/hooks/Agents/useSelectAgent', () => ({
  __esModule: true,
  default: () => ({ onSelect: mockSelectAgent }),
}));
jest.mock('~/Providers', () => ({ useAgentsMapContext: () => mockAgentMap }));
jest.mock('~/components/UnifiedSidebar/ConversationsSection', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../useSideNavLinks', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockUseSideNavLinks(...args),
}));
jest.mock('~/hooks', () => ({
  useAuthContext: () => mockAuthContext(),
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/hooks/AuthContext', () => ({
  AuthContext: jest.requireActual('react').createContext(undefined),
  useAuthContext: () => mockAuthContext(),
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('~/store', () => ({
  __esModule: true,
  default: { conversationEndpointByIndex: jest.fn() },
}));

const existingLink: NavLink = {
  title: 'com_ui_prompts',
  label: '',
  icon: NotebookPen,
  id: 'prompts',
};

function renderHook(callback: () => NavLink[]) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderTestHook(callback, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={mockAuthContext()}>{children}</AuthContext.Provider>
      </QueryClientProvider>
    ),
  });
}

const featureTypes = [
  PermissionTypes.LEAF_TASKS,
  PermissionTypes.LEAF_WORK_ORDERS,
  PermissionTypes.LEAF_TODOS,
  PermissionTypes.LEAF_NOTEBOOK,
  PermissionTypes.LEAF_WHATSAPP,
  PermissionTypes.LEAF_CONTACTS,
];

function grantBrowser(provider = 'leaf') {
  const permissions = Object.fromEntries(
    featureTypes.map((type) => [type, { USE: true, READ: true }]),
  );
  permissions[PermissionTypes.BROWSER] = { USE: true, READ: true };
  mockAuthContext.mockReturnValue(authFor('USER', provider, permissions));
  publishTestIdentity(provider);
}

function publishTestIdentity(provider = 'leaf') {
  const attempt = beginAuthAttempt('login');
  if (provider === 'leaf') beginLeafSession('test-user', attempt);
  finishAuthAttempt(attempt);
  return publishAuthIdentity(attempt, 'test-user', provider);
}

const browserViewerUrl = 'http://127.0.0.1:8325/viewer';

function currentBrowserIdentityScopeKey(): string {
  const user = mockAuthContext().user;
  const currentIdentity = capturePublishedAuthIdentity();
  if (
    !currentIdentity ||
    currentIdentity.userId !== user?.id ||
    currentIdentity.provider !== user?.provider
  )
    publishTestIdentity(user?.provider);
  return createBrowserIdentityScope({
    userId: user?.id,
    provider: user?.provider,
    authAttempt: captureAuthAttempt(),
    publishedAuthIdentity: capturePublishedAuthIdentity(),
    leafSessionSnapshot: '',
  }).key;
}

function BrowserPanelSidebarHarness({
  onEndSession,
  onStartNewBrowser,
  initialStatus,
}: {
  onEndSession: () => Promise<void>;
  onStartNewBrowser: (url: string) => boolean | Promise<boolean>;
  initialStatus: 'session-open' | 'ended';
}) {
  const queryClient = useQueryClient();
  const auth = mockAuthContext();
  const identityScope = useBrowserIdentityScope(auth.user?.id, auth.user?.provider);
  const links = useUnifiedSidebarLinks();
  const BrowserIcon = links.find((link) => link.id === 'browser-viewer')?.icon;
  const [startOnOpen, setStartOnOpen] = useState(false);
  const key = createBrowserRunStatusQueryKey(auth.user?.id, identityScope.key, 'conversation-1');
  const initialized = useRef(false);
  useLayoutEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    queryClient.setQueryData(key, { status: initialStatus });
  }, [initialStatus, key, queryClient]);
  return (
    <>
      <div data-testid="browser-sidebar-status">
        {BrowserIcon ? createElement(BrowserIcon) : null}
      </div>
      <button data-testid="explicit-fresh-open" onClick={() => setStartOnOpen(true)} />
      <BrowserViewerPanel
        conversationId="conversation-1"
        browserRunId="run-1"
        userId={auth.user?.id}
        authSessionScope={identityScope.key}
        identityScope={identityScope}
        createdAt={null}
        onClose={() => undefined}
        onEndSession={onEndSession}
        onStartBrowser={onStartNewBrowser}
        onStartNewBrowser={onStartNewBrowser}
        startOnOpen={startOnOpen}
        onStartIntentConsumed={() => setStartOnOpen(false)}
        onReplyToAssistant={() => true}
      />
    </>
  );
}

function BrowserSidebarStateHarness({
  localStatus,
  onScope,
}: {
  localStatus: 'idle' | 'session-open' | 'ended';
  onScope?: (scope: BrowserIdentityScope) => void;
}) {
  const auth = mockAuthContext();
  const identityScope = useBrowserIdentityScope(auth.user?.id, auth.user?.provider);
  const links = useUnifiedSidebarLinks();
  const BrowserIcon = links.find((link) => link.id === 'browser-viewer')?.icon;
  const seeded = useRef(false);
  onScope?.(identityScope);
  useLayoutEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    getDefaultStore().set(browserViewerStateAtom, {
      conversationId: 'conversation-1',
      identityScopeKey: identityScope.key,
      indicatorStatus: localStatus,
    });
  }, [identityScope.key, localStatus]);
  return (
    <div data-testid="browser-sidebar-status">
      {BrowserIcon ? createElement(BrowserIcon) : null}
    </div>
  );
}

function authFor(
  role: string,
  provider = 'leaf',
  permissions = Object.fromEntries(featureTypes.map((type) => [type, { USE: true, READ: true }])),
) {
  return {
    isAuthenticated: true,
    user: { id: 'test-user', provider, role },
    roles: { [role]: { permissions } },
  };
}

beforeEach(() => {
  jest.spyOn(dataService, 'getBrowserViewerConfig').mockRejectedValue(new Error('disabled'));
  mockNavigate.mockReset();
  mockPathname = '/c/conversation-1';
  mockSearch = '';
  mockHash = '';
  mockAuthContext.mockReturnValue(authFor('USER'));
  publishTestIdentity();
  mockUseSideNavLinks.mockReturnValue([existingLink]);
  mockStartupConfig = { interface: {} };
  mockMatterUser = undefined;
  mockAgentMap = undefined;
  mockSelectAgent.mockReset().mockResolvedValue(undefined);
  mockShowToast.mockReset();
});

it('opens and selects the Matter panel while selecting a configured agent', async () => {
  mockMatterUser = { personalization: { matterDefaultAgentId: 'finance_agent' } };
  mockAgentMap = { finance_agent: { id: 'finance_agent', name: 'Finance Agent' } };
  const permissions = Object.fromEntries(
    featureTypes.map((type) => [type, { USE: true, READ: true }]),
  );
  permissions[PermissionTypes.LEAF_MATTER] = { USE: true, READ: true };
  mockAuthContext.mockReturnValue(authFor('USER', 'leaf', permissions));
  const { result } = renderHook(() => useUnifiedSidebarLinks());
  await act(async () => result.current.find((link) => link.id === 'leaf-matter')?.onClick?.());
  expect(mockSelectAgent).toHaveBeenCalledWith('finance_agent');
  expect(getDefaultStore().get(matterPanelOpenAtom)).toBe(true);
});

it('opens the Matter panel without waiting for a configured agent selection', () => {
  mockMatterUser = { personalization: { matterDefaultAgentId: 'finance_agent' } };
  mockAgentMap = { finance_agent: { id: 'finance_agent', name: 'Finance Agent' } };
  const permissions = Object.fromEntries(
    featureTypes.map((type) => [type, { USE: true, READ: true }]),
  );
  permissions[PermissionTypes.LEAF_MATTER] = { USE: true, READ: true };
  mockAuthContext.mockReturnValue(authFor('USER', 'leaf', permissions));
  let finishSelection: (() => void) | undefined;
  mockSelectAgent.mockReturnValue(
    new Promise<void>((resolve) => {
      finishSelection = resolve;
    }),
  );
  const { result } = renderHook(() => useUnifiedSidebarLinks());

  act(() => result.current.find((link) => link.id === 'leaf-matter')?.onClick?.());

  expect(mockSelectAgent).toHaveBeenCalledWith('finance_agent');
  expect(getDefaultStore().get(matterPanelOpenAtom)).toBe(true);
  finishSelection?.();
});

it('keeps the Matter panel open when its configured agent is unavailable', () => {
  mockMatterUser = { personalization: { matterDefaultAgentId: 'missing_agent' } };
  const permissions = Object.fromEntries(
    featureTypes.map((type) => [type, { USE: true, READ: true }]),
  );
  permissions[PermissionTypes.LEAF_MATTER] = { USE: true, READ: true };
  mockAuthContext.mockReturnValue(authFor('USER', 'leaf', permissions));
  const { result } = renderHook(() => useUnifiedSidebarLinks());

  act(() => result.current.find((link) => link.id === 'leaf-matter')?.onClick?.());

  expect(getDefaultStore().get(matterPanelOpenAtom)).toBe(true);
  expect(mockShowToast).toHaveBeenCalledWith({
    message: 'com_ui_matter_default_agent_unavailable',
    status: 'error',
  });
});

it('opens Master Agent by default', async () => {
  const dispatch = jest.spyOn(window, 'dispatchEvent');
  const permissions = Object.fromEntries(
    featureTypes.map((type) => [type, { USE: true, READ: true }]),
  );
  permissions[PermissionTypes.LEAF_MATTER] = { USE: true, READ: true };
  mockAuthContext.mockReturnValue(authFor('USER', 'leaf', permissions));
  const { result } = renderHook(() => useUnifiedSidebarLinks());

  await act(async () => result.current.find((link) => link.id === 'leaf-matter')?.onClick?.());

  expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'leaf:open-master' }));
  expect(getDefaultStore().get(matterPanelOpenAtom)).toBe(true);
  expect(mockSelectAgent).not.toHaveBeenCalled();
});

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

it('opens the authorized Matter panel immediately after chat without leaving chat', async () => {
  grantBrowser();
  const permissions = Object.fromEntries(
    featureTypes.map((type) => [type, { USE: true, READ: true }]),
  );
  permissions[PermissionTypes.BROWSER] = { USE: true, READ: true };
  permissions[PermissionTypes.LEAF_MATTER] = { USE: true, READ: true };
  mockAuthContext.mockReturnValue(authFor('USER', 'leaf', permissions));
  const { result } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.find((link) => link.id === 'browser-viewer')).toBeDefined();
  const ids = result.current.map((link) => link.id);
  expect(ids.indexOf('leaf-matter')).toBe(ids.indexOf('conversations') + 1);
  result.current.find((link) => link.id === 'leaf-matter')?.onClick?.();
  expect(getDefaultStore().get(matterPanelOpenAtom)).toBe(true);
  expect(mockNavigate).not.toHaveBeenCalled();
  getDefaultStore().set(matterPanelOpenAtom, false);
});

it.each([
  '/c/conversation-1',
  '/c',
  '/c/new',
  '/assistant',
  '/social/rooms',
  '/email',
  '/whatsapp',
  '/contacts',
  '/files',
  '/admin/usage',
])('shows Browser on %s from the loaded role without waiting for viewer config', (path) => {
  mockPathname = path;
  grantBrowser();
  jest.spyOn(dataService, 'getBrowserViewerConfig').mockImplementation(() => new Promise(() => {}));
  const { result } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.find((link) => link.id === 'browser-viewer')).toBeDefined();
  expect(dataService.getBrowserViewerConfig).not.toHaveBeenCalled();
});

it('hides Browser when the loaded role lacks BROWSER.USE', () => {
  const permissions = Object.fromEntries(
    featureTypes
      .filter((type) => type !== PermissionTypes.BROWSER)
      .map((type) => [type, { USE: true, READ: true }]),
  );
  mockAuthContext.mockReturnValue(authFor('USER', 'leaf', permissions));
  const { result } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.find((link) => link.id === 'browser-viewer')).toBeUndefined();
});

it('uses the latest query and hash when opening Email without a pathname change', () => {
  const auth = authFor('USER');
  auth.roles.USER.permissions[PermissionTypes.LEAF_EMAIL] = { USE: true, READ: true };
  mockAuthContext.mockReturnValue(auth);
  mockPathname = '/c/conversation-42';
  mockSearch = '?view=old';
  mockHash = '#old';
  const { result, rerender } = renderHook(() => useUnifiedSidebarLinks());

  mockSearch = '?view=chat';
  mockHash = '#latest';
  rerender();

  result.current.find((link) => link.id === 'leaf-email')?.onClick?.();

  expect(mockNavigate).toHaveBeenCalledWith('/email', {
    state: { returnTo: '/c/conversation-42?view=chat#latest' },
  });
});

it.each(['/c/new', '/social/rooms', '/email'])(
  'does not record a draft or non-chat route as the Email return chat when at %s',
  (pathname) => {
    const auth = authFor('USER');
    auth.roles.USER.permissions[PermissionTypes.LEAF_EMAIL] = { USE: true, READ: true };
    mockAuthContext.mockReturnValue(auth);
    mockPathname = pathname;
    const { result } = renderHook(() => useUnifiedSidebarLinks());

    result.current.find((link) => link.id === 'leaf-email')?.onClick?.();

    expect(mockNavigate).toHaveBeenCalledWith('/email', { state: undefined });
  },
);

it('uses the verified chat return when Browser is opened from a non-chat page', () => {
  grantBrowser();
  mockPathname = '/contacts';
  const returnToChat = jest.fn();
  const { result } = renderHook(() => useUnifiedSidebarLinks(returnToChat));
  result.current.find((link) => link.id === 'browser-viewer')?.onClick?.();
  expect(returnToChat).toHaveBeenCalledWith(expect.any(Function), { requireExistingChat: true });
  expect(getDefaultStore().get(browserViewerConversationAtom)).toBeNull();
  act(() => returnToChat.mock.calls[0][0]('/c/verified-chat?view=chat'));
  expect(getDefaultStore().get(browserViewerConversationAtom)).toBe('verified-chat');
});

it('does not guess a new chat when Browser is opened from a draft route', () => {
  grantBrowser();
  mockPathname = '/c/new';
  const returnToChat = jest.fn();
  const { result } = renderHook(() => useUnifiedSidebarLinks(returnToChat));
  result.current.find((link) => link.id === 'browser-viewer')?.onClick?.();
  expect(returnToChat).toHaveBeenCalledWith(expect.any(Function), { requireExistingChat: true });
  expect(mockNavigate).not.toHaveBeenCalledWith('/c/new');
});

it.each(['/whatsapp', '/files', '/tasks'])(
  'returns to verified chat before displaying Matter from %s',
  (path) => {
    mockPathname = path;
    const permissions = Object.fromEntries(
      featureTypes.map((type) => [type, { USE: true, READ: true }]),
    );
    permissions[PermissionTypes.LEAF_MATTER] = { USE: true, READ: true };
    mockAuthContext.mockReturnValue(authFor('USER', 'leaf', permissions));
    const returnToChat = jest.fn();
    const { result } = renderHook(() => useUnifiedSidebarLinks(returnToChat));
    result.current.find((link) => link.id === 'leaf-matter')?.onClick?.();
    expect(returnToChat).toHaveBeenCalledTimes(1);
    expect(mockNavigate).not.toHaveBeenCalledWith('/c/new');
    expect(getDefaultStore().get(matterPanelOpenAtom)).toBe(false);
    act(() => returnToChat.mock.calls[0][0]());
    expect(getDefaultStore().get(matterPanelOpenAtom)).toBe(true);
    getDefaultStore().set(matterPanelOpenAtom, false);
  },
);

it('reads the Browser rail status once without polling or focus-triggered requests', async () => {
  jest.useFakeTimers();
  const status = jest
    .spyOn(dataService, 'getBrowserRunStatus')
    .mockResolvedValue({ status: 'session-open' });
  let view: { result: { current: NavLink[] }; unmount: () => void } | undefined;
  let iconView: { unmount: () => void } | undefined;
  try {
    grantBrowser();
    mockPathname = '/c/conversation-1';
    view = renderHook(() => useUnifiedSidebarLinks());
    const BrowserIcon = view.result.current.find((link) => link.id === 'browser-viewer')
      ?.icon as ComponentType;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    iconView = render(createElement(BrowserIcon), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    });
    await act(async () => undefined);
    expect(status).toHaveBeenCalledTimes(1);
    for (let step = 0; step < 10; step++) {
      await act(async () => jest.advanceTimersByTime(1000));
    }
    act(() => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
    });
    await act(async () => undefined);
    expect(status).toHaveBeenCalledTimes(1);
  } finally {
    iconView?.unmount();
    view?.unmount();
    jest.useRealTimers();
  }
});

it('uses the server session state to show a green Browser dot while its panel is hidden', async () => {
  grantBrowser('local');
  mockPathname = '/c/conversation-1';
  jest.spyOn(dataService, 'getBrowserViewerConfig').mockResolvedValue({
    viewerUrl: 'http://browser.test/viewer',
  });
  jest.spyOn(dataService, 'getBrowserRunStatus').mockResolvedValue({ status: 'session-open' });
  const { result } = renderHook(() => useUnifiedSidebarLinks());
  await waitFor(() =>
    expect(result.current.find((link) => link.id === 'browser-viewer')).toBeDefined(),
  );

  const BrowserIcon = result.current.find((link) => link.id === 'browser-viewer')
    ?.icon as ComponentType;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(createElement(BrowserIcon), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });

  await waitFor(() => {
    expect(container.querySelector('span > span')).toHaveClass('bg-status-success-strong');
  });
  expect(dataService.getBrowserRunStatus).toHaveBeenCalledWith(
    'conversation-1',
    expect.any(AbortSignal),
  );
});

it('shares one scoped status cache between the mounted sidebar and Browser panel', async () => {
  grantBrowser('local');
  mockPathname = '/c/conversation-1';
  getDefaultStore().set(browserViewerStateAtom, null);
  jest
    .spyOn(dataService, 'getBrowserViewerConfig')
    .mockResolvedValue({ viewerUrl: browserViewerUrl });
  jest.spyOn(dataService, 'getBrowserPasswords').mockResolvedValue({ entries: [] });
  const statusRead = jest
    .spyOn(dataService, 'getBrowserRunStatus')
    .mockImplementation(() => new Promise(() => undefined));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onEndSession = jest.fn().mockResolvedValue(undefined);
  const onStartNewBrowser = jest.fn().mockResolvedValue(true);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={mockAuthContext()}>
        <BrowserPanelSidebarHarness
          onEndSession={onEndSession}
          onStartNewBrowser={onStartNewBrowser}
          initialStatus="session-open"
        />
      </AuthContext.Provider>
    </QueryClientProvider>,
  );

  try {
    await waitFor(() => {
      expect(
        queryClient.getQueryCache().findAll({ queryKey: [QueryKeys.browserRunStatus] }),
      ).toHaveLength(1);
      expect(screen.getByTestId('browser-sidebar-status').querySelector('span > span')).toHaveClass(
        'bg-status-success-strong',
      );
    });
    expect(statusRead).toHaveBeenCalledTimes(1);
    const [statusQuery] = queryClient
      .getQueryCache()
      .findAll({ queryKey: [QueryKeys.browserRunStatus] });
    const statusKey = statusQuery.queryKey;
    expect(statusKey).toHaveLength(4);
    expect(statusKey[1]).toBe('test-user');
    expect(statusKey[3]).toBe('conversation-1');

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_browser_viewer_end_session' }));
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_yes' }));
    await waitFor(() => expect(queryClient.getQueryData(statusKey)).toEqual({ status: 'ended' }));
    await waitFor(() => {
      expect(screen.getByTestId('browser-sidebar-status').querySelector('span > span')).toHaveClass(
        'bg-text-primary',
      );
    });
    expect(onEndSession).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('explicit-fresh-open'));
    await waitFor(() => expect(onStartNewBrowser).toHaveBeenCalledWith('https://duckduckgo.com/'));
    await waitFor(() =>
      expect(queryClient.getQueryData(statusKey)).toEqual({ status: 'session-open' }),
    );
    await waitFor(() => {
      expect(screen.getByTestId('browser-sidebar-status').querySelector('span > span')).toHaveClass(
        'bg-status-success-strong',
      );
    });
    // Ending cancels the pending status request; the same mounted query may revalidate once.
    expect(statusRead).toHaveBeenCalledTimes(2);
    expect(
      queryClient.getQueryCache().findAll({ queryKey: [QueryKeys.browserRunStatus] }),
    ).toHaveLength(1);
  } finally {
    view.unmount();
    queryClient.clear();
    getDefaultStore().set(browserViewerStateAtom, null);
  }
});

it('retires the old shared status cache when the Leaf lifetime ends', async () => {
  grantBrowser();
  const attempt = beginAuthAttempt('login');
  beginLeafSession('test-user', attempt);
  finishAuthAttempt(attempt);
  publishAuthIdentity(attempt, 'test-user', 'leaf');
  mockPathname = '/c/conversation-1';
  getDefaultStore().set(browserViewerStateAtom, null);
  jest
    .spyOn(dataService, 'getBrowserViewerConfig')
    .mockResolvedValue({ viewerUrl: browserViewerUrl });
  jest.spyOn(dataService, 'getBrowserPasswords').mockResolvedValue({ entries: [] });
  const statusRead = jest
    .spyOn(dataService, 'getBrowserRunStatus')
    .mockResolvedValue({ status: 'session-open' });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={mockAuthContext()}>
        <BrowserPanelSidebarHarness
          onEndSession={jest.fn().mockResolvedValue(undefined)}
          onStartNewBrowser={jest.fn().mockResolvedValue(true)}
          initialStatus="session-open"
        />
      </AuthContext.Provider>
    </QueryClientProvider>,
  );

  try {
    await waitFor(() => {
      expect(
        queryClient.getQueryCache().findAll({ queryKey: [QueryKeys.browserRunStatus] }),
      ).toHaveLength(1);
      expect(screen.getByTestId('browser-sidebar-status').querySelector('span > span')).toHaveClass(
        'bg-status-success-strong',
      );
    });
    const [oldQuery] = queryClient
      .getQueryCache()
      .findAll({ queryKey: [QueryKeys.browserRunStatus] });
    if (!oldQuery) throw new Error('Initial Browser status query was not created');
    const oldKey = oldQuery.queryKey;

    act(() => lockActiveLeafSession());

    let currentKey: typeof oldKey | undefined;
    await waitFor(() => {
      const queries = queryClient
        .getQueryCache()
        .findAll({ queryKey: [QueryKeys.browserRunStatus] });
      expect(queries).toHaveLength(2);
      const currentQuery = queries.find(
        (query) => JSON.stringify(query.queryKey) !== JSON.stringify(oldKey),
      );
      if (!currentQuery) throw new Error('New Leaf lifetime status query was not created');
      currentKey = currentQuery.queryKey;
      expect(queryClient.getQueryData(currentQuery.queryKey)).toBeUndefined();
      expect(screen.getByTestId('browser-sidebar-status').querySelector('span > span')).toHaveClass(
        'bg-status-warning-strong',
      );
    });
    expect(queryClient.getQueryData(oldKey)).toEqual({ status: 'session-open' });
    expect(currentKey?.[2]).not.toBe(oldKey[2]);
    expect(statusRead).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    queryClient.clear();
    getDefaultStore().set(browserViewerStateAtom, null);
    lockActiveLeafSession();
  }
});

it.each([403, 503])(
  'keeps an idle local state out of the dot when the status read returns HTTP %s',
  async (httpStatus) => {
    grantBrowser('local');
    mockPathname = '/c/conversation-1';
    getDefaultStore().set(browserViewerStateAtom, null);
    const statusRead = jest
      .spyOn(dataService, 'getBrowserRunStatus')
      .mockRejectedValue({ response: { status: httpStatus } });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={mockAuthContext()}>
          <BrowserSidebarStateHarness localStatus="idle" />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );

    try {
      await waitFor(() => {
        expect(statusRead).toHaveBeenCalledWith('conversation-1', expect.any(AbortSignal));
        expect(
          screen.getByTestId('browser-sidebar-status').querySelector('span > span'),
        ).toHaveClass('bg-status-warning-strong');
      });
      expect(
        screen.getByTestId('browser-sidebar-status').querySelector('span > span'),
      ).not.toHaveClass('bg-text-secondary');
    } finally {
      view.unmount();
      queryClient.clear();
      getDefaultStore().set(browserViewerStateAtom, null);
    }
  },
);

it.each(['session-open', 'ended'] as const)(
  'does not adopt %s from a missing Leaf lifetime',
  async (serverStatus) => {
    grantBrowser();
    mockPathname = '/c/conversation-1';
    lockActiveLeafSession();
    getDefaultStore().set(browserViewerStateAtom, null);
    const statusRead = jest
      .spyOn(dataService, 'getBrowserRunStatus')
      .mockResolvedValue({ status: serverStatus });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={mockAuthContext()}>
          <BrowserSidebarStateHarness localStatus={serverStatus} />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );

    try {
      await waitFor(() => {
        expect(statusRead).not.toHaveBeenCalled();
        expect(
          screen.getByTestId('browser-sidebar-status').querySelector('span > span'),
        ).toHaveClass('bg-status-warning-strong');
      });
      expect(
        screen.getByTestId('browser-sidebar-status').querySelector('span > span'),
      ).not.toHaveClass(serverStatus === 'ended' ? 'bg-text-primary' : 'bg-status-success-strong');
    } finally {
      view.unmount();
      queryClient.clear();
      getDefaultStore().set(browserViewerStateAtom, null);
    }
  },
);

it.each(['session-open', 'ended'] as const)(
  'does not adopt %s without a user id',
  async (serverStatus) => {
    grantBrowser('local');
    const auth = {
      ...mockAuthContext(),
      user: { role: 'USER', provider: 'local' },
    };
    mockAuthContext.mockReturnValue(auth);
    mockPathname = '/c/conversation-1';
    const statusRead = jest
      .spyOn(dataService, 'getBrowserRunStatus')
      .mockResolvedValue({ status: serverStatus });
    const { result } = renderHook(() => useUnifiedSidebarLinks());
    await waitFor(() =>
      expect(result.current.some(({ id }) => id === 'browser-viewer')).toBe(true),
    );

    const BrowserIcon = result.current.find(({ id }) => id === 'browser-viewer')?.icon;
    if (!BrowserIcon) throw new Error('Browser sidebar link is unavailable');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(createElement(BrowserIcon), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    });

    await waitFor(() => {
      expect(statusRead).not.toHaveBeenCalled();
      expect(container.querySelector('.rounded-full')).toHaveClass('bg-status-warning-strong');
    });
  },
);

it('retires a captured sidebar callback and local state while auth intent is pending', async () => {
  grantBrowser('local');
  mockPathname = '/c/conversation-1';
  getDefaultStore().set(browserViewerStateAtom, null);
  const statusRead = jest
    .spyOn(dataService, 'getBrowserRunStatus')
    .mockResolvedValue({ status: 'session-open' });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let currentScope: BrowserIdentityScope | undefined;
  const onScope = (scope: BrowserIdentityScope) => {
    currentScope = scope;
  };
  let attempt: number | undefined;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={mockAuthContext()}>
        <BrowserSidebarStateHarness localStatus="session-open" onScope={onScope} />
      </AuthContext.Provider>
    </QueryClientProvider>,
  );

  try {
    await waitFor(() => {
      expect(screen.getByTestId('browser-sidebar-status').querySelector('span > span')).toHaveClass(
        'bg-status-success-strong',
      );
    });
    const previousScope = currentScope;
    if (!previousScope) throw new Error('Browser identity scope was not captured');
    act(() => {
      attempt = beginAuthAttempt('logout');
    });

    expect(isBrowserIdentityCurrent(previousScope)).toBe(false);
    expect(currentScope?.key).not.toBe(previousScope.key);
    expect(currentScope && isBrowserIdentityCurrent(currentScope)).toBe(false);
    await waitFor(() => {
      expect(statusRead).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('browser-sidebar-status').querySelector('span > span')).toHaveClass(
        'bg-status-warning-strong',
      );
    });
    expect(getDefaultStore().get(browserViewerStateAtom)?.identityScopeKey).toBe(previousScope.key);
    expect(
      queryClient.getQueryCache().findAll({ queryKey: [QueryKeys.browserRunStatus] }),
    ).toHaveLength(2);
  } finally {
    if (attempt !== undefined) finishAuthAttempt(attempt);
    view.unmount();
    queryClient.clear();
    getDefaultStore().set(browserViewerStateAtom, null);
  }
});

it('keeps the same run hidden when leaving chat and returning', () => {
  const browserStore = getDefaultStore();
  mockPathname = '/c/conversation-1';
  browserStore.set(browserViewerStateAtom, {
    conversationId: 'conversation-1',
    browserRunId: 'run-1',
  });
  const { rerender } = renderHook(() => useUnifiedSidebarLinks());

  mockPathname = '/email';
  rerender();
  expect(browserStore.get(browserViewerConversationAtom)).toBeNull();
  mockPathname = '/c/conversation-1';
  rerender();
  expect(browserStore.get(browserViewerConversationAtom)).toBeNull();
  browserStore.set(browserViewerConversationAtom, 'conversation-1');
  expect(browserStore.get(browserViewerStateAtom)?.browserRunId).toBe('run-1');
  browserStore.set(browserViewerStateAtom, null);
});

it('keeps a running browser hidden when switching conversations and returning', () => {
  const browserStore = getDefaultStore();
  mockPathname = '/c/conversation-1';
  browserStore.set(browserViewerStateAtom, {
    conversationId: 'conversation-1',
    browserRunId: 'run-1',
  });
  const { rerender } = renderHook(() => useUnifiedSidebarLinks());
  mockPathname = '/c/conversation-2';
  rerender();
  mockPathname = '/c/conversation-1';
  rerender();
  expect(browserStore.get(browserViewerConversationAtom)).toBeNull();
  browserStore.set(browserViewerStateAtom, null);
});

it('hides a previously open browser when the sidebar remounts outside chat', () => {
  const browserStore = getDefaultStore();
  mockPathname = '/c/conversation-1';
  browserStore.set(browserViewerStateAtom, {
    conversationId: 'conversation-1',
    browserRunId: 'run-1',
  });
  const first = renderHook(() => useUnifiedSidebarLinks());
  first.unmount();
  mockPathname = '/email';
  const second = renderHook(() => useUnifiedSidebarLinks());
  expect(browserStore.get(browserViewerConversationAtom)).toBeNull();
  mockPathname = '/c/conversation-1';
  second.rerender();
  expect(browserStore.get(browserViewerConversationAtom)).toBeNull();
  browserStore.set(browserViewerStateAtom, null);
});

it('does not hide a new manual open that occurs before a route effect runs', () => {
  const browserStore = getDefaultStore();
  mockPathname = '/c/conversation-1';
  browserStore.set(browserViewerStateAtom, {
    conversationId: 'conversation-1',
    browserRunId: 'run-1',
  });
  const { rerender } = renderHook(() => {
    const pathname = mockPathname;
    const links = useUnifiedSidebarLinks();
    useLayoutEffect(() => {
      if (pathname === '/email') browserStore.set(browserViewerConversationAtom, 'new');
    }, [pathname]);
    return links;
  });
  mockPathname = '/email';
  rerender();
  expect(browserStore.get(browserViewerConversationAtom)).toBe('new');
  browserStore.set(browserViewerStateAtom, null);
});

it('still hides the departing browser if its pending open resolves before the route effect', () => {
  const browserStore = getDefaultStore();
  mockPathname = '/c/conversation-1';
  browserStore.set(browserViewerStateAtom, { conversationId: 'conversation-1' });
  const { rerender } = renderHook(() => {
    const pathname = mockPathname;
    const links = useUnifiedSidebarLinks();
    useLayoutEffect(() => {
      if (pathname === '/email') {
        browserStore.set(browserViewerStateAtom, (current) =>
          current ? { ...current, browserRunId: 'finished-run' } : current,
        );
      }
    }, [pathname]);
    return links;
  });
  mockPathname = '/email';
  rerender();
  expect(browserStore.get(browserViewerStateAtom)).toEqual({
    conversationId: 'conversation-1',
    browserRunId: 'finished-run',
    hidden: true,
  });
  browserStore.set(browserViewerStateAtom, null);
});

it.each(['ADMIN', 'USER'])('hides the four management entries from the %s sidebar', (role) => {
  mockAuthContext.mockReturnValue(authFor(role));
  mockUseSideNavLinks.mockReturnValue([
    ...['skills', 'memories', 'bookmarks', 'mcp-builder'].map((id) => ({ ...existingLink, id })),
    existingLink,
  ]);
  const { result } = renderHook(() => useUnifiedSidebarLinks());
  const ids = result.current.map(({ id }) => id);
  for (const id of ['skills', 'memories', 'bookmarks', 'mcp-builder']) {
    expect(ids).not.toContain(id);
  }
  expect(ids).toContain('prompts');
});

it('shows email and file links from their separate role access', () => {
  const auth = authFor('MANAGER');
  auth.roles.MANAGER.permissions[PermissionTypes.BROWSER] = { USE: true, READ: true };
  auth.roles.MANAGER.permissions[PermissionTypes.LEAF_EMAIL] = { USE: true, READ: true };
  auth.roles.MANAGER.permissions[PermissionTypes.FILEX_FILES] = { USE: true, READ: true };
  mockAuthContext.mockReturnValue(auth);

  const { result, rerender } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.map(({ id }) => id)).toContain('leaf-email');
  expect(result.current.map(({ id }) => id)).toContain('filex-files');
  expect(result.current.find(({ id }) => id === 'leaf-email')?.title).toBe('com_ui_email_title');
  result.current.find(({ id }) => id === 'leaf-email')?.onClick?.();
  expect(mockNavigate).toHaveBeenCalledWith('/email', {
    state: { returnTo: '/c/conversation-1' },
  });

  const updatedAuth = authFor('MANAGER');
  updatedAuth.roles.MANAGER.permissions[PermissionTypes.LEAF_EMAIL] = {
    USE: true,
    READ: false,
  };
  updatedAuth.roles.MANAGER.permissions[PermissionTypes.FILEX_FILES] = {
    USE: true,
    READ: true,
  };
  mockAuthContext.mockReturnValue(updatedAuth);
  rerender();
  expect(result.current.map(({ id }) => id)).not.toContain('leaf-email');
  expect(result.current.map(({ id }) => id)).toContain('filex-files');
});

it('orders communication, work, and Browser links in their sidebar groups', async () => {
  grantBrowser();
  mockPathname = '/c/conversation-1';
  jest.spyOn(dataService, 'getBrowserViewerConfig').mockResolvedValue({
    viewerUrl: 'http://127.0.0.1:8325/viewer',
  });
  const auth = authFor('MANAGER');
  auth.roles.MANAGER.permissions[PermissionTypes.BROWSER] = { USE: true, READ: true };
  auth.roles.MANAGER.permissions[PermissionTypes.LEAF_EMAIL] = { USE: true, READ: true };
  auth.roles.MANAGER.permissions[PermissionTypes.FILEX_FILES] = { USE: true, READ: true };
  auth.roles.MANAGER.permissions[PermissionTypes.LEAF_CALENDAR] = { USE: true, READ: true };
  mockAuthContext.mockReturnValue(auth);

  const { result } = renderHook(() => useUnifiedSidebarLinks());
  await waitFor(() => expect(result.current.at(-1)?.id).toBe('browser-viewer'));
  expect(dataService.getBrowserViewerConfig).not.toHaveBeenCalled();

  expect(result.current.map(({ id }) => id)).toEqual([
    'conversations',
    'leaf-email',
    'leaf-whatsapp',
    'leaf-contacts',
    'filex-files',
    'leaf-tasks',
    'leaf-work-orders',
    'leaf-todos',
    'leaf-calendar',
    'leaf-notebook',
    'prompts',
    'browser-viewer',
  ]);
});

it('keeps the Browser entry available without an active Project conversation', () => {
  mockPathname = '/c/new';
  grantBrowser();
  jest.spyOn(dataService, 'getBrowserViewerConfig').mockResolvedValue({
    viewerUrl: 'http://127.0.0.1:8325/viewer',
  });

  const { result } = renderHook(() => useUnifiedSidebarLinks());

  expect(dataService.getBrowserViewerConfig).not.toHaveBeenCalled();
  expect(result.current.map(({ id }) => id)).toContain('browser-viewer');
});

it('opens Browser beside the current River Chat without navigating away', async () => {
  grantBrowser();
  jest.spyOn(dataService, 'getBrowserViewerConfig').mockResolvedValue({
    viewerUrl: 'http://127.0.0.1:8325/viewer',
  });
  mockPathname = '/c/conversation-1';

  const { result } = renderHook(() => useUnifiedSidebarLinks());
  await waitFor(() => expect(result.current.some(({ id }) => id === 'browser-viewer')).toBe(true));
  result.current.find(({ id }) => id === 'browser-viewer')?.onClick?.();

  expect(mockNavigate).not.toHaveBeenCalled();
});

it.each([
  { status: 'connected' as const, dotClass: 'bg-status-success-strong' },
  { status: 'ended' as const, dotClass: 'bg-text-primary' },
  { status: 'error' as const, dotClass: 'bg-status-warning-strong' },
])('shows the hidden Browser $status state in the sidebar icon', async ({ status, dotClass }) => {
  grantBrowser('local');
  jest.spyOn(dataService, 'getBrowserViewerConfig').mockResolvedValue({
    viewerUrl: 'http://127.0.0.1:8325/viewer',
  });
  mockPathname = '/c/conversation-1';
  const browserStore = getDefaultStore();
  browserStore.set(browserViewerStateAtom, {
    conversationId: 'conversation-1',
    identityScopeKey: currentBrowserIdentityScopeKey(),
    hidden: true,
    indicatorStatus: status,
  });

  const { result } = renderHook(() => useUnifiedSidebarLinks());
  await waitFor(() => expect(result.current.some(({ id }) => id === 'browser-viewer')).toBe(true));

  const browserIcon = result.current.find(({ id }) => id === 'browser-viewer')?.icon;
  if (!browserIcon) throw new Error('Browser sidebar link is unavailable');
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(createElement(browserIcon), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });

  expect(container.querySelector('.rounded-full')).toHaveClass(dotClass);
  browserStore.set(browserViewerStateAtom, null);
});

it.each([
  { status: 'connected' as const, dotClass: 'bg-status-success-strong' },
  { status: 'error' as const, dotClass: 'bg-status-warning-strong' },
])(
  'uses the visible Browser panel $status state when the server is still connecting',
  async ({ status, dotClass }) => {
    grantBrowser('local');
    jest.spyOn(dataService, 'getBrowserViewerConfig').mockResolvedValue({
      viewerUrl: 'http://127.0.0.1:8325/viewer',
    });
    jest.spyOn(dataService, 'getBrowserRunStatus').mockResolvedValue({ status: 'connecting' });
    mockPathname = '/c/conversation-1';
    const browserStore = getDefaultStore();
    browserStore.set(browserViewerStateAtom, {
      conversationId: 'conversation-1',
      identityScopeKey: currentBrowserIdentityScopeKey(),
      indicatorStatus: status,
    });

    const { result } = renderHook(() => useUnifiedSidebarLinks());
    await waitFor(() =>
      expect(result.current.some(({ id }) => id === 'browser-viewer')).toBe(true),
    );

    const browserIcon = result.current.find(({ id }) => id === 'browser-viewer')?.icon;
    if (!browserIcon) throw new Error('Browser sidebar link is unavailable');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(createElement(browserIcon), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      ),
    });

    await waitFor(() => {
      expect(container.querySelector('.rounded-full')).toHaveClass(dotClass);
    });
    browserStore.set(browserViewerStateAtom, null);
  },
);

it('keeps the Browser dot green when the session is open but the visible viewer is still connecting', async () => {
  grantBrowser('local');
  jest.spyOn(dataService, 'getBrowserViewerConfig').mockResolvedValue({
    viewerUrl: 'http://127.0.0.1:8325/viewer',
  });
  jest.spyOn(dataService, 'getBrowserRunStatus').mockResolvedValue({ status: 'session-open' });
  mockPathname = '/c/conversation-1';
  const browserStore = getDefaultStore();
  browserStore.set(browserViewerStateAtom, {
    conversationId: 'conversation-1',
    identityScopeKey: currentBrowserIdentityScopeKey(),
    indicatorStatus: 'connecting',
  });

  const { result } = renderHook(() => useUnifiedSidebarLinks());
  await waitFor(() => expect(result.current.some(({ id }) => id === 'browser-viewer')).toBe(true));

  const browserIcon = result.current.find(({ id }) => id === 'browser-viewer')?.icon;
  if (!browserIcon) throw new Error('Browser sidebar link is unavailable');
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(createElement(browserIcon), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });

  await waitFor(() => {
    expect(container.querySelector('.rounded-full')).toHaveClass('bg-status-success-strong');
  });
  browserStore.set(browserViewerStateAtom, null);
});

it.each([403, 503])('shows an error for local connected status after HTTP %s', async (status) => {
  grantBrowser('local');
  const statusRead = jest
    .spyOn(dataService, 'getBrowserRunStatus')
    .mockRejectedValue({ response: { status } });
  mockPathname = '/c/conversation-1';
  const browserStore = getDefaultStore();
  browserStore.set(browserViewerStateAtom, {
    conversationId: 'conversation-1',
    identityScopeKey: currentBrowserIdentityScopeKey(),
    indicatorStatus: 'connected',
  });

  const { result } = renderHook(() => useUnifiedSidebarLinks());
  await waitFor(() => expect(result.current.some(({ id }) => id === 'browser-viewer')).toBe(true));

  const browserIcon = result.current.find(({ id }) => id === 'browser-viewer')?.icon;
  if (!browserIcon) throw new Error('Browser sidebar link is unavailable');
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { container } = render(createElement(browserIcon), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });

  await waitFor(() => {
    expect(container.querySelector('.rounded-full')).toHaveClass('bg-status-warning-strong');
  });
  expect(statusRead).toHaveBeenCalledTimes(1);
  browserStore.set(browserViewerStateAtom, null);
});

it('uses the verified chat return before opening Browser when clicked outside chat', () => {
  grantBrowser();
  mockPathname = '/email';
  const localAuth = authFor('USER', 'local');
  localAuth.roles.USER.permissions[PermissionTypes.BROWSER] = { USE: true, READ: true };
  mockAuthContext.mockReturnValue(localAuth);
  const returnToChat = jest.fn();
  const { result } = renderHook(() => useUnifiedSidebarLinks(returnToChat));
  expect(result.current.some(({ id }) => id === 'browser-viewer')).toBe(true);
  result.current.find(({ id }) => id === 'browser-viewer')?.onClick?.();
  expect(returnToChat).toHaveBeenCalledWith(expect.any(Function), { requireExistingChat: true });
  expect(mockNavigate).not.toHaveBeenCalledWith('/c/new');
});

it('uses the LEAF calendar entry when the role has calendar access', () => {
  const auth = authFor('MANAGER');
  auth.roles.MANAGER.permissions[PermissionTypes.LEAF_CALENDAR] = { USE: true, READ: true };
  mockAuthContext.mockReturnValue(auth);
  const { result } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.map(({ id }) => id)).toContain('leaf-calendar');
  result.current.find(({ id }) => id === 'leaf-calendar')?.onClick?.();
  expect(mockNavigate).toHaveBeenCalledWith('/calendar');
});

it('shows Email to authenticated customers when Roundcube is configured, independent of role access', () => {
  mockAuthContext.mockReturnValue(authFor('USER', 'local'));
  mockStartupConfig = { interface: { roundcubeUrl: 'https://mail.example.com/' } };

  const { result, rerender } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.map(({ id }) => id)).toContain('leaf-email');

  const roleDenied = authFor('USER', 'local', {
    [PermissionTypes.LEAF_EMAIL]: { USE: false, READ: false },
  });
  mockAuthContext.mockReturnValue(roleDenied);
  rerender();
  expect(result.current.map(({ id }) => id)).toContain('leaf-email');

  mockAuthContext.mockReturnValue({ ...authFor('USER', 'local'), isAuthenticated: false });
  rerender();
  expect(result.current.map(({ id }) => id)).not.toContain('leaf-email');
});

it('does not expose feature links when role data or permissions are missing', () => {
  const { result, rerender } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.map(({ id }) => id)).not.toContain('leaf-email');
  mockAuthContext.mockReturnValue({ ...authFor('USER'), roles: undefined });
  rerender();
  expect(result.current.map(({ id }) => id)).not.toContain('leaf-email');
});

it.each(['ADMIN', 'USER', 'STAFF'])('uses the permissions of the %s role', (role) => {
  mockAuthContext.mockReturnValue(authFor(role));
  const { result } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.filter(({ id }) => id?.startsWith('leaf-'))).toHaveLength(6);
});

it.each([Permissions.USE, Permissions.READ])('hides every feature missing %s', (bit) => {
  const permissions = Object.fromEntries(
    featureTypes.map((type) => [
      type,
      {
        USE: bit !== Permissions.USE,
        READ: bit !== Permissions.READ,
      },
    ]),
  );
  mockAuthContext.mockReturnValue(authFor('ADMIN', 'leaf', permissions));
  const { result } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.map(({ id }) => id)).toEqual(['conversations', 'prompts']);
});

it('denies missing role permissions while loading and updates when loaded', () => {
  mockAuthContext.mockReturnValue({ ...authFor('USER'), roles: undefined });
  const { result, rerender } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.map(({ id }) => id)).toEqual(['conversations', 'prompts']);
  mockAuthContext.mockReturnValue(authFor('USER'));
  rerender();
  expect(result.current.some(({ id }) => id === 'leaf-tasks')).toBe(true);
});

it('shows permitted Notebook and Todos to non-LEAF roles, retaining LEAF-only restrictions', () => {
  mockAuthContext.mockReturnValue(authFor('STAFF', 'local'));
  const { result } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.map(({ id }) => id)).toEqual([
    'conversations',
    'leaf-todos',
    'leaf-notebook',
    'prompts',
  ]);
});

it('hides only the feature whose permissions are missing', () => {
  const auth = authFor('USER');
  delete auth.roles.USER.permissions[PermissionTypes.LEAF_NOTEBOOK];
  mockAuthContext.mockReturnValue(auth);
  const { result } = renderHook(() => useUnifiedSidebarLinks());
  expect(result.current.some(({ id }) => id === 'leaf-notebook')).toBe(false);
  expect(result.current.some(({ id }) => id === 'leaf-todos')).toBe(true);
});

describe('useUnifiedSidebarLinks LEAF Tasks entry', () => {
  it('adds the English Tasks entry for authenticated LEAF-native users and preserves navigation order', () => {
    const { result } = renderHook(() => useUnifiedSidebarLinks());

    expect(result.current.map(({ id }) => id)).toEqual([
      'conversations',
      'leaf-whatsapp',
      'leaf-contacts',
      'leaf-tasks',
      'leaf-work-orders',
      'leaf-todos',
      'leaf-notebook',
      'prompts',
    ]);
    const tasksLink = result.current[3];
    expect(tasksLink.title).toBe('com_ui_leaf_tasks_title');
    tasksLink.onClick?.();
    expect(mockNavigate).toHaveBeenCalledWith('/tasks');
  });

  it('keeps each feature link mapped to its translation key', () => {
    const { result } = renderHook(() => useUnifiedSidebarLinks());

    expect(
      result.current.filter(({ id }) => id.startsWith('leaf-')).map(({ title }) => title),
    ).toEqual([
      'com_ui_whatsapp_title',
      'com_ui_contacts_title',
      'com_ui_leaf_tasks_title',
      'com_ui_wo_title',
      'com_ui_todo_title',
      'com_ui_notebook_title',
    ]);
  });

  it.each([
    ['non-LEAF user', { isAuthenticated: true, user: { id: 'local-user', provider: 'local' } }],
    [
      'unauthenticated LEAF user',
      { isAuthenticated: false, user: { id: 'leaf-user', provider: 'leaf' } },
    ],
  ])('does not show Tasks for a %s', (_scenario, authContext) => {
    mockAuthContext.mockReturnValue(authContext);

    const { result } = renderHook(() => useUnifiedSidebarLinks());

    expect(result.current.some(({ id }) => id === 'leaf-tasks')).toBe(false);
    expect(result.current.some(({ id }) => id === 'leaf-work-orders')).toBe(false);
    expect(result.current.some(({ id }) => id === 'leaf-whatsapp')).toBe(false);
    expect(result.current.some(({ id }) => id === 'leaf-contacts')).toBe(false);
  });

  it('does not navigate again when the current route is already in the Tasks workspace', () => {
    mockPathname = '/tasks/764/2061';
    const { result } = renderHook(() => useUnifiedSidebarLinks());

    result.current.find(({ id }) => id === 'leaf-tasks')?.onClick?.();

    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('navigates from a route whose path only shares the Tasks prefix', () => {
    mockPathname = '/tasksXYZ';
    const { result } = renderHook(() => useUnifiedSidebarLinks());

    result.current.find(({ id }) => id === 'leaf-tasks')?.onClick?.();

    expect(mockNavigate).toHaveBeenCalledWith('/tasks');
  });
});

it('opens Contacts without navigating again on the current Contacts route', () => {
  const { result, rerender } = renderHook(() => useUnifiedSidebarLinks());
  const contacts = result.current.find(({ id }) => id === 'leaf-contacts');
  expect(contacts?.title).toBe('com_ui_contacts_title');
  contacts?.onClick?.();
  expect(mockNavigate).toHaveBeenCalledWith('/contacts');
  mockNavigate.mockClear();
  mockPathname = '/contacts';
  rerender();
  result.current.find(({ id }) => id === 'leaf-contacts')?.onClick?.();
  expect(mockNavigate).not.toHaveBeenCalled();
});

it('opens Work Orders and retains the current detail route when already there', () => {
  const { result, rerender } = renderHook(() => useUnifiedSidebarLinks());
  result.current.find(({ id }) => id === 'leaf-work-orders')?.onClick?.();
  expect(mockNavigate).toHaveBeenCalledWith('/work-orders');
  mockNavigate.mockClear();
  mockPathname = '/work-orders/764/1164';
  rerender();
  result.current.find(({ id }) => id === 'leaf-work-orders')?.onClick?.();
  expect(mockNavigate).not.toHaveBeenCalled();
});

it('opens the folder-icon FileX entry only with Files read access', () => {
  const auth = authFor('MANAGER');
  auth.roles.MANAGER.permissions[PermissionTypes.FILEX_FILES] = { USE: true, READ: true };
  mockAuthContext.mockReturnValue(auth);
  const { result, rerender } = renderHook(() => useUnifiedSidebarLinks());
  const filexLink = result.current.find(({ id }) => id === 'filex-files');
  expect(filexLink?.icon).toBe(Folder);
  filexLink?.onClick?.();
  expect(mockNavigate).toHaveBeenCalledWith('/files');
  auth.roles.MANAGER.permissions[PermissionTypes.FILEX_FILES] = { USE: true, READ: false };
  mockAuthContext.mockReturnValue({ ...auth });
  rerender();
  expect(result.current.map(({ id }) => id)).not.toContain('filex-files');
});
