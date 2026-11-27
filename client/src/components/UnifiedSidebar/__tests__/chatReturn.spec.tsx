import { createContext } from 'react';
import { Provider, createStore } from 'jotai';
import { Link, MemoryRouter, useLocation } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import UnifiedSidebar from '../UnifiedSidebar';

const mockAuth = jest.fn();
const mockAuthContext = createContext({ user: { id: 'owner-A' }, isAuthenticated: true });
const mockSidebarState = jest.fn();
const mockSetSidebarOpen = jest.fn();
const mockOpenMaster = jest.fn();
const mockMatterOpened = jest.fn();
let mockMasterReturned: (() => void) | undefined;
const mockReadConversation = jest.fn();
const mockToast = jest.fn();
let mockDraft = 0;
let mockRoom: { type: string; groupIds: string[] } | undefined = {
  type: 'single',
  groupIds: ['764'],
};
let mockLifecycle: object | null = null;
let mockAtomStore = createStore();
jest.mock('~/data-provider/Leaf/useMasterConversation', () => ({
  __esModule: true,
  default: (onReturned: () => void) => {
    mockMasterReturned = onReturned;
    return { open: mockOpenMaster };
  },
}));
jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () => mockLifecycle,
}));
jest.mock('~/data-provider/Leaf/requestRoom', () => ({ getLeafRequestRoom: () => mockRoom }));
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId, generation: 1 }),
  isLeafSessionCurrent: () => true,
}));
jest.mock('~/data-provider/Leaf/hooks', () => ({
  useLeafConversationRoom: (accountId: string, id: string) => ({
    data:
      accountId === 'owner-A' && ['A', 'B'].includes(id)
        ? { state: 'READY', type: 'single', groupIds: [id === 'A' ? '764' : '765'] }
        : null,
  }),
}));
jest.mock('~/hooks/Conversations/useNavigateToConvo', () => ({
  __esModule: true,
  default: () => ({ navigateToConvo: jest.fn() }),
  supersedeNavigation: jest.fn(),
}));
jest.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({}) }));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  dataService: { getConversationById: (...args: string[]) => mockReadConversation(...args) },
}));

jest.mock('@librechat/client', () => ({
  pxToRem: (value: number) => `${value}px`,
  useRemScale: () => 1,
  useMediaQuery: () => false,
  useToastContext: () => ({ showToast: mockToast }),
}));
jest.mock('~/hooks/AuthContext', () => {
  const { useContext } = jest.requireActual('react');
  return { useAuthContext: () => useContext(mockAuthContext) };
});
jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useChatHelpers: () => ({}),
}));
jest.mock('~/hooks/Nav/useSidebarState', () => ({
  __esModule: true,
  default: () => mockSidebarState(),
}));
jest.mock('~/hooks/Nav/useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: mockSetSidebarOpen }),
}));
jest.mock('~/hooks/Nav/useUnifiedSidebarLinks', () => ({
  __esModule: true,
  default: (returnToChat: (callback: (route?: string) => void, options?: { requireExistingChat?: boolean }) => void) => [
    { id: 'leaf-matter', onClick: () => returnToChat(mockMatterOpened) },
    {
      id: 'browser-viewer',
      onClick: () =>
        returnToChat((route) => mockMatterOpened(route), { requireExistingChat: true }),
    },
  ],
}));
jest.mock('~/utils', () => ({
  cn: (...values: string[]) => values.join(' '),
  getNewConversationDraftToken: () => mockDraft,
}));
jest.mock('~/Providers', () => {
  const { createContext } = jest.requireActual('react');
  const Provider = ({ children }: { children: ReactNode }) => <>{children}</>;
  return {
    ChatContext: createContext(null),
    ChatFormProvider: Provider,
    ActivePanelProvider: Provider,
  };
});
jest.mock('~/components/SidePanel/Nav', () => () => null);
jest.mock('~/components/Nav/AgentMarketplaceButton', () => () => null);
jest.mock('~/components/Chat/Input/Files/MyFilesModal', () => ({ MyFilesModal: () => null }));
jest.mock('~/components/Leaf/WhatsApp/Navigation', () => () => null);
jest.mock('../Sidebar', () => {
  const { Link } = jest.requireActual('react-router-dom');
  return {
    __esModule: true,
    default: ({
      onLeaveInsights,
      onExpand,
      onChatReturn,
      links,
    }: {
      onLeaveInsights: () => void;
      onExpand: () => void;
      onChatReturn: () => void;
      links: Array<{ id: string; onClick: () => void }>;
    }) => (
      <>
        <button onClick={onChatReturn ?? onLeaveInsights}>{'desktop history'}</button>
        <button onClick={onExpand}>{'desktop expand'}</button>
        <button onClick={links.find((link) => link.id === 'leaf-matter')?.onClick}>Matter</button>
        <button onClick={links.find((link) => link.id === 'browser-viewer')?.onClick}>Browser</button>
        <Link to="/c/new">{'New chat'}</Link>
      </>
    ),
  };
});
jest.mock('../mobile', () => {
  const { Link } = jest.requireActual('react-router-dom');
  return {
    MobileHeader: ({ onLeaveInsights }: { onLeaveInsights: () => void }) => (
      <button onClick={onLeaveInsights}>{'mobile history'}</button>
    ),
    MobileShortcutTargets: ({ onLeaveInsights }: { onLeaveInsights: () => void }) => (
      <button onClick={onLeaveInsights}>{'mobile shortcut'}</button>
    ),
    MobileBottomBar: () => <Link to="/c/new">{'New chat'}</Link>,
  };
});

function Harness() {
  const location = useLocation();
  return (
    <mockAuthContext.Provider value={mockAuth()}>
      <output data-testid="route">
        {location.pathname}
        {location.search}
        {location.hash}
      </output>
      <Link to="/c/A?view=chat#message-1">{'Chat A'}</Link>
      <Link to="/c/B">{'Chat B'}</Link>
      <Link to="/email">Email</Link>
      <Link to="/social/rooms">Group Chat</Link>
      <Link to="/tasks/764/2061">{'Tasks'}</Link>
      <Link to="/todos">{'ToDo'}</Link>
      <Link to="/whatsapp">WhatsApp</Link>
      <Link to="/files">FileX</Link>
      <Link to="/notebook?note=one">{'Notebook'}</Link>
      <UnifiedSidebar switchToHistory={false} />
    </mockAuthContext.Provider>
  );
}

const view = (route = '/c/A?view=chat#message-1') => (
  <Provider store={mockAtomStore}>
    <MemoryRouter initialEntries={[route]}>
      <Harness />
    </MemoryRouter>
  </Provider>
);
const click = (name: string) =>
  fireEvent.click(
    screen.getByRole(
      name === 'New chat' ||
        ['Chat A', 'Chat B', 'Email', 'Group Chat', 'Tasks', 'ToDo', 'Notebook', 'WhatsApp', 'FileX'].includes(name)
        ? 'link'
        : 'button',
      { name },
    ),
  );

beforeEach(() => {
  mockDraft = 0;
  mockAtomStore = createStore();
  mockOpenMaster.mockReset();
  mockMatterOpened.mockReset();
  mockReadConversation
    .mockReset()
    .mockImplementation(async (id: string) => ({ conversationId: id }));
  mockToast.mockReset();
  mockLifecycle = null;
  mockRoom = { type: 'single', groupIds: ['764'] };
  mockAuth.mockReturnValue({ user: { id: 'owner-A' }, isAuthenticated: true });
  mockSidebarState.mockReturnValue({ isSmallScreen: false, expanded: true });
});

const leafUser = () => {
  mockAuth.mockReturnValue({ user: { id: 'owner-A', provider: 'leaf' }, isAuthenticated: true });
  mockLifecycle = {};
};

test.each(['desktop history', 'mobile history', 'mobile shortcut'])(
  'LEAF %s returns to its existing chat instead of recording New Chat',
  async (handler) => {
    leafUser();
    mockSidebarState.mockReturnValue({
      isSmallScreen: handler.startsWith('mobile'),
      expanded: true,
    });
    render(view());
    click('New chat');
    click('Tasks');
    await act(async () => click(handler));
    await waitFor(() =>
      expect(screen.getByTestId('route')).toHaveTextContent('/c/A?view=chat#message-1'),
    );
    expect(mockReadConversation).toHaveBeenCalledWith('A');
    expect(mockOpenMaster).not.toHaveBeenCalled();
  },
);

test('LEAF with no recent chat opens the fixed Master without navigating to New Chat', async () => {
  leafUser();
  render(view('/tasks'));
  await act(async () => click('desktop history'));
  expect(mockOpenMaster).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('route')).toHaveTextContent('/tasks');
});

test('Browser with no existing chat shows guidance without opening Master or a new chat', async () => {
  leafUser();
  render(view('/tasks'));
  await act(async () => click('Browser'));
  expect(mockToast).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'com_ui_browser_viewer_chat_required' }),
  );
  expect(mockOpenMaster).not.toHaveBeenCalled();
  expect(screen.getByTestId('route')).toHaveTextContent('/tasks');
});

test('Browser with a revoked recent chat fails closed without opening Master', async () => {
  leafUser();
  mockReadConversation.mockRejectedValue({ status: 404 });
  render(view('/c/A'));
  click('Tasks');
  await act(async () => click('Browser'));
  expect(mockReadConversation).toHaveBeenCalledWith('A');
  expect(mockToast).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'com_ui_browser_viewer_chat_required' }),
  );
  expect(mockOpenMaster).not.toHaveBeenCalled();
  expect(screen.getByTestId('route')).toHaveTextContent('/tasks');
});

test('Browser from a native non-chat page revalidates and returns to its last chat', async () => {
  render(view('/c/A'));
  click('Tasks');
  await act(async () => click('Browser'));
  expect(mockReadConversation).toHaveBeenCalledWith('A');
  expect(screen.getByTestId('route')).toHaveTextContent('/c/A');
});

test('Browser from a native page with no prior chat shows guidance without creating one', async () => {
  render(view('/tasks'));
  await act(async () => click('Browser'));
  expect(mockToast).toHaveBeenCalledWith(
    expect.objectContaining({ message: 'com_ui_browser_viewer_chat_required' }),
  );
  expect(screen.getByTestId('route')).toHaveTextContent('/tasks');
});

test('Email returns to the last one-to-one chat route instead of a group-chat list', async () => {
  leafUser();
  render(view('/c/A'));
  click('Email');
  await act(async () => click('desktop history'));
  expect(screen.getByTestId('route')).toHaveTextContent('/c/A');
  expect(screen.getByTestId('route')).not.toHaveTextContent('/social/rooms');
});

test('Group Chat to Email to Chat returns to the prior verified one-to-one chat', async () => {
  leafUser();
  render(view('/c/A'));
  click('Group Chat');
  click('Email');
  await act(async () => click('desktop history'));
  expect(screen.getByTestId('route')).toHaveTextContent('/c/A');
  expect(mockOpenMaster).not.toHaveBeenCalled();
});

test.each(['/c/new', '/agents', '/files'])(
  'LEAF Chat History from %s opens Master when no recent chat exists',
  async (route) => {
    leafUser();
    render(view(route));
    await act(async () => click('desktop history'));
    expect(mockOpenMaster).toHaveBeenCalledTimes(1);
    expect(mockReadConversation).not.toHaveBeenCalled();
  },
);

test('LEAF ordinary sidebar expansion keeps an explicitly opened New Chat', () => {
  leafUser();
  render(view('/c/new'));
  click('desktop expand');
  expect(mockOpenMaster).not.toHaveBeenCalled();
  expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
});

test('LEAF keeps recent routes separate across Group changes and ignores the departing route', async () => {
  leafUser();
  const { rerender } = render(view());
  mockRoom = { type: 'single', groupIds: ['765'] };
  leafUser();
  rerender(view());
  click('Tasks');
  await act(async () => click('desktop history'));
  expect(mockOpenMaster).toHaveBeenCalledTimes(1);
  expect(mockReadConversation).not.toHaveBeenCalled();
  click('Chat B');
  click('Tasks');
  mockRoom = { type: 'single', groupIds: ['764'] };
  leafUser();
  rerender(view());
  await act(async () => click('desktop history'));
  await waitFor(() =>
    expect(screen.getByTestId('route')).toHaveTextContent('/c/A?view=chat#message-1'),
  );
});

test('LEAF revalidates a missing/revoked recent chat and resolves Master instead', async () => {
  leafUser();
  mockReadConversation.mockRejectedValue({ status: 404 });
  render(view());
  click('Tasks');
  await act(async () => click('desktop history'));
  expect(mockOpenMaster).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('route')).toHaveTextContent('/tasks');
});

test('LEAF does not return an old account route after switching users', async () => {
  leafUser();
  const { rerender } = render(view());
  mockAuth.mockReturnValue({ user: { id: 'owner-B', provider: 'leaf' }, isAuthenticated: true });
  rerender(view());
  click('Tasks');
  await act(async () => click('desktop history'));
  expect(mockOpenMaster).toHaveBeenCalledTimes(1);
  expect(mockReadConversation).not.toHaveBeenCalled();
});

test('LEAF unavailable scope fails visibly without opening a new or remembered chat', async () => {
  leafUser();
  mockRoom = undefined;
  render(view('/tasks'));
  await act(async () => click('desktop history'));
  expect(mockToast).toHaveBeenCalled();
  expect(mockReadConversation).not.toHaveBeenCalled();
  expect(mockOpenMaster).not.toHaveBeenCalled();
});

test('LEAF transport failures keep the recent chat and show an error instead of treating it as absent', async () => {
  leafUser();
  mockReadConversation.mockRejectedValue({ status: 503 });
  render(view());
  click('Tasks');
  await act(async () => click('desktop history'));
  expect(mockToast).toHaveBeenCalledTimes(1);
  expect(mockOpenMaster).not.toHaveBeenCalled();
  mockReadConversation.mockResolvedValue({ conversationId: 'A' });
  await act(async () => click('desktop history'));
  expect(screen.getByTestId('route')).toHaveTextContent('/c/A?view=chat#message-1');
});

test('LEAF abandons a delayed recent-chat result after the user opens a different chat', async () => {
  leafUser();
  let finish: (value: { conversationId: string }) => void = () => {};
  mockReadConversation.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(view());
  click('Tasks');
  click('desktop history');
  click('Chat B');
  await act(async () => finish({ conversationId: 'A' }));
  expect(screen.getByTestId('route')).toHaveTextContent('/c/B');
  expect(mockOpenMaster).not.toHaveBeenCalled();
});

test.each(['success', 'rejected'])(
  'LEAF ignores a pending %s return when New Chat replaces the draft at the same URL',
  async (outcome) => {
    leafUser();
    let finish: () => void = () => {};
    mockReadConversation.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          finish = () =>
            outcome === 'success' ? resolve({ conversationId: 'A' }) : reject({ status: 404 });
        }),
    );
    render(view());
    click('New chat');
    click('desktop history');
    mockDraft++;
    await act(async () => finish());
    expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
    expect(mockOpenMaster).not.toHaveBeenCalled();
  },
);

test.each(['desktop history', 'desktop expand', 'mobile history', 'mobile shortcut'])(
  '%s restores the latest exact chat route from Tasks, ToDo and Notebook',
  (handler) => {
    mockSidebarState.mockReturnValue({
      isSmallScreen: handler.startsWith('mobile'),
      expanded: true,
    });
    render(view());
    for (const feature of ['Tasks', 'ToDo', 'Notebook']) {
      click(feature);
      click(handler);
      expect(screen.getByTestId('route')).toHaveTextContent('/c/A?view=chat#message-1');
    }
    click('Chat B');
    click('Tasks');
    click(handler);
    expect(screen.getByTestId('route')).toHaveTextContent('/c/B');
  },
);

test.each([false, true])('no previous chat returns to new chat (mobile=%s)', (isSmallScreen) => {
  mockSidebarState.mockReturnValue({ isSmallScreen, expanded: true });
  render(view('/tasks'));
  click(isSmallScreen ? 'mobile history' : 'desktop history');
  expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
});

test.each([false, true])(
  'New chat stays new despite a remembered chat (mobile=%s)',
  (isSmallScreen) => {
    mockSidebarState.mockReturnValue({ isSmallScreen, expanded: true });
    render(view());
    click('Tasks');
    click('New chat');
    expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
    click('Notebook');
    click(isSmallScreen ? 'mobile history' : 'desktop history');
    expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
  },
);

test.each(['switch', 'logout'])(
  '%s clears the prior owner route and does not reuse it after return',
  (action) => {
    const { rerender } = render(view());
    click('Tasks');
    mockAuth.mockReturnValue(
      action === 'switch'
        ? { user: { id: 'owner-B' }, isAuthenticated: true }
        : { user: { id: 'owner-A' }, isAuthenticated: false },
    );
    rerender(view());
    click('Tasks');
    click('desktop history');
    expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
    mockAuth.mockReturnValue({ user: { id: 'owner-A' }, isAuthenticated: true });
    rerender(view());
    click('ToDo');
    click('desktop history');
    expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
    click('Chat B');
    click('Notebook');
    click('desktop history');
    expect(screen.getByTestId('route')).toHaveTextContent('/c/B');
  },
);

test('does not associate the previous owner chat route with a new owner during account switch', () => {
  const { rerender } = render(view());
  mockAuth.mockReturnValue({ user: { id: 'owner-B' }, isAuthenticated: true });
  rerender(view());
  click('Tasks');
  click('desktop history');
  expect(screen.getByTestId('route')).toHaveTextContent('/c/new');
});

test.each([false, true])(
  'late authentication records the existing exact chat route without a route change (mobile=%s)',
  (isSmallScreen) => {
    mockSidebarState.mockReturnValue({ isSmallScreen, expanded: true });
    mockAuth.mockReturnValue({ user: undefined, isAuthenticated: false });
    const { rerender } = render(view());
    mockAuth.mockReturnValue({ user: { id: 'owner-A' }, isAuthenticated: true });
    rerender(view());
    expect(screen.getByTestId('route')).toHaveTextContent('/c/A?view=chat#message-1');
    click('Tasks');
    click(isSmallScreen ? 'mobile history' : 'desktop history');
    expect(screen.getByTestId('route')).toHaveTextContent('/c/A?view=chat#message-1');
  },
);

test.each(['WhatsApp', 'FileX', 'Tasks'])(
  'Matter from %s uses the authenticated current-Project chat return',
  async (menu) => {
    leafUser();
    render(view());
    click(menu);
    await act(async () => click('Matter'));
    await waitFor(() =>
      expect(screen.getByTestId('route')).toHaveTextContent('/c/A?view=chat#message-1'),
    );
    expect(mockReadConversation).toHaveBeenCalledWith('A');
    expect(mockOpenMaster).not.toHaveBeenCalled();
    expect(mockMatterOpened).toHaveBeenCalled();
  },
);


test('Matter stays closed when returning to a recent chat fails', async () => {
  leafUser();
  mockReadConversation.mockRejectedValue({ status: 503 });
  render(view());
  click('Tasks');
  await act(async () => click('Matter'));
  expect(mockToast).toHaveBeenCalled();
  expect(mockMatterOpened).not.toHaveBeenCalled();
});

test('Matter stays closed when a pending return is superseded', async () => {
  leafUser();
  let finish: (value: { conversationId: string }) => void = () => {};
  mockReadConversation.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  render(view());
  click('Tasks');
  click('Matter');
  click('Chat B');
  await act(async () => finish({ conversationId: 'A' }));
  expect(mockMatterOpened).not.toHaveBeenCalled();
  expect(screen.getByTestId('route')).toHaveTextContent('/c/B');
});


test('Matter opens only after Master navigation succeeds when there is no recent chat', async () => {
  leafUser();
  mockOpenMaster.mockImplementation(async () => mockMasterReturned?.());
  render(view('/files'));
  await act(async () => click('Matter'));
  expect(mockOpenMaster).toHaveBeenCalledTimes(1);
  expect(mockMatterOpened).toHaveBeenCalledTimes(1);
});

test('repeated Matter clicks do not open a stale return', async () => {
  leafUser();
  const finish: Array<(value: { conversationId: string }) => void> = [];
  mockReadConversation.mockImplementation(() => new Promise((resolve) => { finish.push(resolve); }));
  render(view());
  click('Tasks');
  click('Matter');
  click('Matter');
  await act(async () => finish[0]({ conversationId: 'A' }));
  expect(mockMatterOpened).not.toHaveBeenCalled();
  await act(async () => finish[1]({ conversationId: 'A' }));
  expect(mockMatterOpened).toHaveBeenCalledTimes(1);
});
