import { Provider, createStore } from 'jotai';
import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { act, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SOCIAL_ROOM_CREATE_EVENT } from '~/components/Social/events';
import PrimaryAssistant from '../PrimaryAssistant';

const mockHandleNewChatClick = jest.fn();
const mockStartNewChat = jest.fn();
const mockAuthUser = { id: 'account-1', provider: 'local' };
const mockRoom = {
  type: 'single',
  groupIds: ['1'],
  rcSelection: { id: 'assignment-1', version: 3 },
};
const mockBootstrap = jest.fn();
const mockUnread = jest.fn();
const mockActiveJobIds: string[] = [];
function CurrentPath() {
  return <span data-testid="current-path">{useLocation().pathname}</span>;
}
jest.mock('~/data-provider/Leaf/masterBootstrap', () => ({
  bootstrapMasterConversation: (...args: unknown[]) => mockBootstrap(...args),
  masterConversationKey: (accountId: string, room: { type: string; groupIds: string[] }) => [
    'leafMasterConversation',
    accountId,
    room.type,
    [...room.groupIds].sort().join(','),
  ],
}));
jest.mock('~/data-provider', () => ({
  useActiveJobs: () => ({ data: { activeJobIds: mockActiveJobIds } }),
  useMarkConversationUnreadMutation: () => ({ mutate: mockUnread, isLoading: false }),
  useGetStartupConfig: () => ({
    data: {
      modelSpecs: {
        enforce: true,
        list: [{ name: 'master', preset: { endpoint: 'openAI', model: 'model' } }],
      },
    },
  }),
}));
jest.mock('~/data-provider/Leaf/requestRoom', () => ({ getLeafRequestRoom: () => mockRoom }));
jest.mock('~/data-provider/Leaf/session', () => ({
  ...jest.requireActual('~/data-provider/Leaf/session'),
  captureLeafSession: () => ({ accountId: 'account-1', generation: 1 }),
  isLeafSessionCurrent: () => true,
}));
const mockNavigateToConvo = jest.fn();

jest.mock('~/hooks/Conversations/useNavigateToConvo', () => ({
  __esModule: true,
  default: () => ({ navigateToConvo: mockNavigateToConvo }),
  supersedeNavigation: jest.fn(),
}));

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: mockAuthUser }),
}));

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));
const mockUseNewChat = jest.fn((_options: { onNewChat: () => void }) => ({
  handleNewChatClick: mockHandleNewChatClick,
  startNewChat: mockStartNewChat,
}));

jest.mock('~/hooks', () => ({
  __esModule: true,
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/hooks/Conversations/useNewChat', () => ({
  __esModule: true,
  default: (options: { onNewChat: () => void }) => {
    mockUseNewChat(options);
    return { handleNewChatClick: mockHandleNewChatClick, startNewChat: mockStartNewChat };
  },
}));

function renderAssistant(
  onNavigate = jest.fn(),
  mood?: 'neutral' | 'happy' | 'sad',
  compact = false,
  ref?: React.Ref<{ open: () => void }>,
  masterId?: string,
  path = '/',
  masterAgentId?: string,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => {} },
  });
  return render(
    <Provider store={createStore()}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>
          <CurrentPath />
          <Routes>
            <Route
              path="/c/:conversationId"
              element={
                <PrimaryAssistant
                  ref={ref}
                  onNavigate={onNavigate}
                  mood={mood}
                  compact={compact}
                  masterId={masterId}
                  masterAgentId={masterAgentId}
                />
              }
            />
            <Route
              path="/"
              element={
                <PrimaryAssistant
                  ref={ref}
                  onNavigate={onNavigate}
                  mood={mood}
                  compact={compact}
                  masterId={masterId}
                  masterAgentId={masterAgentId}
                />
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );
}

describe('PrimaryAssistant', () => {
  it.each([false, true])('highlights the bound Master route (compact=%s)', (compact) => {
    jest.spyOn(dataService, 'getConversationById').mockResolvedValue({
      conversationId: 'master-id',
    } as never);
    renderAssistant(jest.fn(), undefined, compact, undefined, 'master-id', '/c/master-id');
    const entry = screen.getByTestId('primary-assistant-entry');
    expect(entry).toHaveAttribute('aria-current', 'page');
    expect(entry).toHaveClass('bg-surface-nav-selected');
  });

  it.each(['/c/new', '/c/staff-room', '/'])('does not highlight Master at %s', (path) => {
    jest.spyOn(dataService, 'getConversationById').mockResolvedValue({
      conversationId: 'master-id',
    } as never);
    renderAssistant(jest.fn(), undefined, false, undefined, 'master-id', path);
    const entry = screen.getByTestId('primary-assistant-entry');
    expect(entry).not.toHaveAttribute('aria-current');
    expect(entry).not.toHaveClass('bg-surface-nav-selected');
  });
  beforeEach(() => {
    mockAuthUser.provider = 'local';
    mockActiveJobIds.length = 0;
    mockStartNewChat.mockClear();
    mockNavigateToConvo.mockClear();
    mockBootstrap.mockReset();
    mockHandleNewChatClick.mockClear();
    mockUseNewChat.mockClear();
    localStorage.clear();
    mockHandleNewChatClick.mockImplementation((event: { preventDefault: () => void }) => {
      event.preventDefault();
    });
  });

  it('offers only mark as unread for Master', async () => {
    jest.spyOn(dataService, 'getConversationById').mockResolvedValueOnce({
      conversationId: 'master-id',
      isArchived: false,
      pinned: false,
    } as never);
    renderAssistant(jest.fn(), undefined, false, undefined, 'master-id');
    await waitFor(() => expect(dataService.getConversationById).toHaveBeenCalledWith('master-id'));
    fireEvent.click(screen.getByRole('button', { name: 'com_nav_convo_menu_options' }));
    expect(screen.queryByText('com_ui_pin')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_unpin')).not.toBeInTheDocument();
    const unread = await screen.findByText('com_ui_mark_unread');
    await waitFor(() =>
      expect(unread.closest('[role="menuitem"]')).not.toHaveAttribute('aria-disabled', 'true'),
    );
    fireEvent.click(unread);
    expect(mockUnread).toHaveBeenCalledWith({ conversationId: 'master-id' }, expect.any(Object));
    fireEvent.click(screen.getByRole('button', { name: 'com_nav_convo_menu_options' }));
    expect(screen.queryByText('com_ui_rename')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_archive')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_delete')).not.toBeInTheDocument();
  });

  it('opens group creation from the Master menu for a LEAF account', async () => {
    mockAuthUser.provider = 'leaf';
    const onCreate = jest.fn();
    window.addEventListener(SOCIAL_ROOM_CREATE_EVENT, onCreate);
    try {
      renderAssistant();
      fireEvent.click(screen.getByRole('button', { name: 'com_nav_convo_menu_options' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'com_social_rooms_new_chat' }));

      expect(onCreate).toHaveBeenCalledTimes(1);
      expect(mockStartNewChat).not.toHaveBeenCalled();
      expect(mockNavigateToConvo).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(SOCIAL_ROOM_CREATE_EVENT, onCreate);
    }
  });

  it('keeps the active Master open when marking it unread', async () => {
    mockUnread.mockClear();
    jest.spyOn(dataService, 'getConversationById').mockResolvedValueOnce({
      conversationId: 'master-id',
      isArchived: false,
    } as never);
    renderAssistant(jest.fn(), undefined, false, undefined, 'master-id', '/c/master-id');
    await waitFor(() => expect(dataService.getConversationById).toHaveBeenCalledWith('master-id'));
    fireEvent.click(screen.getByRole('button', { name: 'com_nav_convo_menu_options' }));
    fireEvent.click(await screen.findByText('com_ui_mark_unread'));
    expect(mockUnread).toHaveBeenCalledWith({ conversationId: 'master-id' }, expect.any(Object));
    expect(screen.getByTestId('current-path')).toHaveTextContent('/c/master-id');
  });

  it('shows the existing branded new-chat entry through regular chat', () => {
    renderAssistant();

    const link = screen.getByRole('link', { name: 'com_ui_leaf_assistant' });
    expect(link).toHaveAttribute('href', '/c/new');
    expect(link.querySelector('svg')).toHaveAttribute('data-mood', 'neutral');
    expect(link.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(link.parentElement).toHaveClass('h-12', 'md:h-11');
    expect(
      link.querySelector('[data-testid="primary-assistant-running-avatar"] > span'),
    ).toHaveClass('size-7', 'md:size-9');
    expect(link.querySelector('svg rect')).toHaveAttribute('fill', 'var(--brand-leaf)');

    fireEvent.click(link);
    expect(mockHandleNewChatClick).toHaveBeenCalledTimes(1);
  });

  it('uses the saved Marketplace appearance for the fixed Master entry', async () => {
    jest.spyOn(dataService, 'getAgentAppearance').mockResolvedValue({ master_agent: 'angry' });
    renderAssistant(jest.fn(), undefined, false, undefined, undefined, '/', 'master_agent');

    const entry = screen.getByRole('link', { name: 'com_ui_leaf_assistant' });
    await waitFor(() => expect(entry.querySelector('svg')).toHaveAttribute('data-mood', 'angry'));
    expect(dataService.getAgentAppearance).toHaveBeenCalled();
  });

  it('preserves the caller new-chat behavior through regular chat', () => {
    const onNavigate = jest.fn();
    renderAssistant(onNavigate);

    expect(mockUseNewChat).toHaveBeenCalledWith({ onNewChat: onNavigate });
  });

  it('opens the saved personal Master conversation for the selected Group', async () => {
    mockAuthUser.provider = 'leaf';
    jest
      .spyOn(dataService, 'resolveLeafMasterConversation')
      .mockResolvedValueOnce({ conversationId: 'saved-id' });
    jest
      .spyOn(dataService, 'getConversationById')
      .mockResolvedValueOnce({ conversationId: 'saved-id' } as never);
    const onNavigate = jest.fn();
    renderAssistant(onNavigate);
    fireEvent.click(screen.getByRole('link', { name: 'com_ui_leaf_assistant' }));
    await waitFor(() =>
      expect(mockNavigateToConvo).toHaveBeenCalledWith({ conversationId: 'saved-id' }),
    );
    expect(onNavigate).toHaveBeenCalled();
    expect(mockStartNewChat).not.toHaveBeenCalled();
  });

  it('preserves modified link clicks for the browser', () => {
    mockAuthUser.provider = 'leaf';
    renderAssistant();
    const link = screen.getByRole('link', { name: 'com_ui_leaf_assistant' });
    const event = createEvent.click(link, { ctrlKey: true });

    fireEvent(link, event);

    expect(event.defaultPrevented).toBe(false);
    expect(mockNavigateToConvo).not.toHaveBeenCalled();
  });

  it('opens the selected Group Master when requested by the community switch', async () => {
    mockAuthUser.provider = 'leaf';
    jest
      .spyOn(dataService, 'resolveLeafMasterConversation')
      .mockResolvedValueOnce({ conversationId: 'saved-id' });
    jest
      .spyOn(dataService, 'getConversationById')
      .mockResolvedValueOnce({ conversationId: 'saved-id' } as never);
    const ref = createRef<{ open: () => void }>();
    renderAssistant(jest.fn(), undefined, false, ref);
    act(() => ref.current?.open());
    await waitFor(() =>
      expect(mockNavigateToConvo).toHaveBeenCalledWith({ conversationId: 'saved-id' }),
    );
  });

  it('opens the server-resolved and claimed first Master chat', async () => {
    mockAuthUser.provider = 'leaf';
    const claim = jest.spyOn(dataService, 'claimLeafMasterConversation');
    const resolve = jest
      .spyOn(dataService, 'resolveLeafMasterConversation')
      .mockResolvedValueOnce({ conversationId: null });
    mockBootstrap.mockResolvedValueOnce({
      conversationId: 'first-id',
      endpoint: 'openAI',
      model: 'model',
    });
    renderAssistant();
    fireEvent.click(screen.getByRole('link', { name: 'com_ui_leaf_assistant' }));
    await waitFor(() =>
      expect(mockNavigateToConvo).toHaveBeenCalledWith({
        conversationId: 'first-id',
        endpoint: 'openAI',
        model: 'model',
      }),
    );
    expect(resolve).toHaveBeenCalledWith({ type: 'single', groupIds: ['1'] });
    expect(mockBootstrap).toHaveBeenCalledWith(mockRoom);
    expect(claim).not.toHaveBeenCalled();
    expect(mockStartNewChat).not.toHaveBeenCalled();
  });

  it('does not expose the first chat until server-side binding succeeds', async () => {
    mockAuthUser.provider = 'leaf';
    jest
      .spyOn(dataService, 'resolveLeafMasterConversation')
      .mockResolvedValueOnce({ conversationId: null });
    let finish: (value: {
      conversationId: string;
      endpoint: 'agents';
      agent_id: string;
      model: string;
    }) => void = () => {
      throw new Error('not initialized');
    };
    mockBootstrap.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderAssistant();
    fireEvent.click(screen.getByRole('link', { name: 'com_ui_leaf_assistant' }));
    await waitFor(() => expect(mockBootstrap).toHaveBeenCalled());
    expect(mockNavigateToConvo).not.toHaveBeenCalled();
    finish({
      conversationId: 'first-id',
      endpoint: 'agents',
      agent_id: 'master-agent',
      model: 'model',
    });
    await waitFor(() => expect(mockNavigateToConvo).toHaveBeenCalled());
  });

  it('does not open a Master chat when server-side binding fails', async () => {
    mockAuthUser.provider = 'leaf';
    const claim = jest.spyOn(dataService, 'claimLeafMasterConversation');
    jest
      .spyOn(dataService, 'resolveLeafMasterConversation')
      .mockResolvedValueOnce({ conversationId: null });
    mockBootstrap.mockRejectedValueOnce(new Error('failure'));
    renderAssistant();
    fireEvent.click(screen.getByRole('link', { name: 'com_ui_leaf_assistant' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_leaf_master_open_failed');
    expect(mockNavigateToConvo).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
  });

  it('shows an error rather than opening a new chat if lookup fails', async () => {
    mockAuthUser.provider = 'leaf';
    jest
      .spyOn(dataService, 'resolveLeafMasterConversation')
      .mockRejectedValueOnce(new Error('failure'));
    renderAssistant();
    fireEvent.click(screen.getByRole('link', { name: 'com_ui_leaf_assistant' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_leaf_master_open_failed');
    expect(mockStartNewChat).not.toHaveBeenCalled();
  });

  it('supports a selected face without adding expression labels', () => {
    renderAssistant(jest.fn(), 'happy');

    const link = screen.getByRole('link', { name: 'com_ui_leaf_assistant' });
    expect(link.querySelector('svg')).toHaveAttribute('data-mood', 'happy');
    expect(link).not.toHaveTextContent(/GOOD|SOSO|BAD|SPECIAL/);
  });

  it('draws a frown for the sad assistant mood', () => {
    renderAssistant(jest.fn(), 'sad');

    const link = screen.getByRole('link', { name: 'com_ui_leaf_assistant' });
    const icon = link.querySelector('svg');
    expect(icon).toHaveAttribute('data-mood', 'sad');
    expect(icon?.querySelector('[data-face-expression] path')).toBeTruthy();
  });

  it('keeps the Master name fixed and does not offer rename', async () => {
    localStorage.setItem('leafAssistantName', JSON.stringify('Old custom name'));
    renderAssistant();

    fireEvent.click(screen.getByRole('button', { name: 'com_nav_convo_menu_options' }));
    expect(screen.queryByRole('menuitem', { name: 'com_ui_delete' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'com_ui_rename' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'com_ui_leaf_assistant' })).toBeInTheDocument();
    expect(localStorage.getItem('leafAssistantName')).toBe(JSON.stringify('Old custom name'));
  });
  it.each([false, true])('opens regular chat without Workspace (compact=%s)', (compact) => {
    const settings = jest.spyOn(dataService, 'getWorkspaceSettings');
    const ensure = jest.spyOn(dataService, 'ensureWorkspaceMaster');
    try {
      renderAssistant(jest.fn(), 'neutral', compact);
      const entry = screen.getByRole('link', { name: 'com_ui_leaf_assistant' });
      expect(entry).toHaveAttribute('href', '/c/new');
      if (compact) {
        expect(entry.textContent).toBe('');
        expect(
          entry.querySelector('[data-testid="primary-assistant-running-avatar"] > span'),
        ).toHaveClass('size-7');
      }
      fireEvent.click(entry);
      expect(mockHandleNewChatClick).toHaveBeenCalledTimes(1);
      expect(settings).not.toHaveBeenCalled();
      expect(ensure).not.toHaveBeenCalled();
      expect(
        screen.queryByRole('link', { name: 'com_ui_workspace_title' }),
      ).not.toBeInTheDocument();
    } finally {
      settings.mockRestore();
      ensure.mockRestore();
    }
  });

  it('centers the running ring over the assistant avatar', () => {
    mockActiveJobIds.push('master-id');
    renderAssistant(jest.fn(), undefined, false, undefined, 'master-id');

    const avatar = screen.getByTestId('primary-assistant-running-avatar');
    const ring = avatar.querySelector('svg.absolute');
    expect(avatar).toHaveClass('convo-running-avatar');
    expect(ring).toHaveClass('top-1/2', 'left-1/2', '-translate-x-1/2', '-translate-y-1/2');
  });
});
import { createRef } from 'react';
