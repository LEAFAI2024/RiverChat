import { Provider, createStore } from 'jotai';
import { dataService } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import PrimaryAssistant from '../PrimaryAssistant';

const mockHandleNewChatClick = jest.fn();
const mockStartNewChat = jest.fn();
const mockAuthUser = { id: 'account-1', provider: 'local' };
const mockRoom = { type: 'single', groupIds: ['1'] };
const mockBootstrap = jest.fn();
const mockArchive = jest.fn();
const mockUnread = jest.fn();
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
  useArchiveConvoMutation: () => ({ mutate: mockArchive, isLoading: false }),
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

  it('offers unread and rename for Master without offering archive or delete', async () => {
    jest
      .spyOn(dataService, 'getConversationById')
      .mockResolvedValueOnce({ conversationId: 'master-id', isArchived: false } as never);
    renderAssistant(jest.fn(), undefined, false, undefined, 'master-id');
    await waitFor(() => expect(dataService.getConversationById).toHaveBeenCalledWith('master-id'));
    fireEvent.click(screen.getByRole('button', { name: 'com_nav_convo_menu_options' }));
    const unread = await screen.findByText('com_ui_mark_unread');
    await waitFor(() =>
      expect(unread.closest('[role="menuitem"]')).not.toHaveAttribute('aria-disabled', 'true'),
    );
    fireEvent.click(unread);
    expect(mockUnread).toHaveBeenCalledWith({ conversationId: 'master-id' }, expect.any(Object));
    fireEvent.click(screen.getByRole('button', { name: 'com_nav_convo_menu_options' }));
    expect(screen.getByText('com_ui_rename')).toBeInTheDocument();
    expect(screen.queryByText('com_ui_archive')).not.toBeInTheDocument();
    expect(screen.queryByText('com_ui_delete')).not.toBeInTheDocument();
  });

  it('allows restoring an already archived Master without offering archive', async () => {
    mockArchive.mockClear();
    jest.spyOn(dataService, 'getConversationById').mockResolvedValueOnce({
      conversationId: 'master-id',
      isArchived: true,
    } as never);
    renderAssistant(jest.fn(), undefined, false, undefined, 'master-id');
    await waitFor(() => expect(dataService.getConversationById).toHaveBeenCalledWith('master-id'));
    fireEvent.click(screen.getByRole('button', { name: 'com_nav_convo_menu_options' }));
    fireEvent.click(await screen.findByText('com_ui_unarchive'));
    expect(mockArchive).toHaveBeenCalledWith(
      { conversationId: 'master-id', isArchived: false },
      expect.any(Object),
    );
    expect(screen.queryByText('com_ui_archive')).not.toBeInTheDocument();
  });

  it('leaves the active Master before marking it unread', async () => {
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
    expect(screen.getByTestId('current-path')).toHaveTextContent('/c/new');
  });

  it('shows the existing branded new-chat entry through regular chat', () => {
    renderAssistant();

    const link = screen.getByRole('link', { name: 'com_ui_leaf_assistant' });
    expect(link).toHaveAttribute('href', '/c/new');
    expect(link.querySelector('svg')).toHaveAttribute('data-mood', 'neutral');
    expect(link.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(link.parentElement).toHaveClass('h-12', 'md:h-11');
    expect(link.querySelector('svg')).toHaveClass('size-7', 'md:size-9');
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

  it('saves and claims a first Master chat before opening it', async () => {
    mockAuthUser.provider = 'leaf';
    jest
      .spyOn(dataService, 'resolveLeafMasterConversation')
      .mockResolvedValueOnce({ conversationId: null });
    mockBootstrap.mockResolvedValueOnce({
      conversationId: 'first-id',
      endpoint: 'openAI',
      model: 'model',
    });
    jest
      .spyOn(dataService, 'claimLeafMasterConversation')
      .mockResolvedValueOnce({ conversationId: 'first-id' });
    renderAssistant();
    fireEvent.click(screen.getByRole('link', { name: 'com_ui_leaf_assistant' }));
    await waitFor(() =>
      expect(mockNavigateToConvo).toHaveBeenCalledWith({
        conversationId: 'first-id',
        endpoint: 'openAI',
        model: 'model',
      }),
    );
    expect(mockBootstrap).toHaveBeenCalledWith(mockRoom, 'model');
    expect(mockStartNewChat).not.toHaveBeenCalled();
  });

  it('does not expose the first chat until its Master binding succeeds', async () => {
    mockAuthUser.provider = 'leaf';
    jest
      .spyOn(dataService, 'resolveLeafMasterConversation')
      .mockResolvedValueOnce({ conversationId: null });
    mockBootstrap.mockResolvedValueOnce({
      conversationId: 'first-id',
      endpoint: 'openAI',
      model: 'model',
    });
    let finish: (value: { conversationId: string }) => void = () => {
      throw new Error('not initialized');
    };
    jest.spyOn(dataService, 'claimLeafMasterConversation').mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderAssistant();
    fireEvent.click(screen.getByRole('link', { name: 'com_ui_leaf_assistant' }));
    await waitFor(() => expect(dataService.claimLeafMasterConversation).toHaveBeenCalled());
    expect(mockNavigateToConvo).not.toHaveBeenCalled();
    finish({ conversationId: 'first-id' });
    await waitFor(() => expect(mockNavigateToConvo).toHaveBeenCalled());
  });

  it('does not open an unbound Master chat when binding fails', async () => {
    mockAuthUser.provider = 'leaf';
    jest
      .spyOn(dataService, 'resolveLeafMasterConversation')
      .mockResolvedValueOnce({ conversationId: null });
    mockBootstrap.mockResolvedValueOnce({
      conversationId: 'first-id',
      endpoint: 'openAI',
      model: 'model',
    });
    jest
      .spyOn(dataService, 'claimLeafMasterConversation')
      .mockRejectedValueOnce(new Error('failure'));
    renderAssistant();
    fireEvent.click(screen.getByRole('link', { name: 'com_ui_leaf_assistant' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_leaf_master_open_failed');
    expect(mockNavigateToConvo).not.toHaveBeenCalled();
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
    const strokedPaths = link.querySelectorAll('svg path.stroke-text-primary');
    expect(strokedPaths[1]).toHaveAttribute('d', 'M18 30c1.3-4.8 10.7-4.8 12 0');
  });

  it('saves a user-defined assistant display name and uses it as the entry label', async () => {
    renderAssistant();

    fireEvent.click(screen.getByRole('button', { name: 'com_nav_convo_menu_options' }));
    expect(screen.queryByRole('menuitem', { name: 'com_ui_delete' })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'com_ui_rename' }));
    const input = screen.getByRole('textbox', { name: 'com_ui_leaf_assistant_name_placeholder' });
    fireEvent.change(input, { target: { value: 'Facilities Helper' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_assistant_save_name' }));

    expect(screen.getByRole('link', { name: 'Facilities Helper' })).toBeInTheDocument();
    expect(localStorage.getItem('leafAssistantName')).toBe('"Facilities Helper"');
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'com_nav_convo_menu_options' }),
    );
  });

  it('returns focus to the menu trigger when editing is cancelled with Escape', async () => {
    renderAssistant();

    fireEvent.click(screen.getByRole('button', { name: 'com_nav_convo_menu_options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'com_ui_rename' }));
    const input = screen.getByRole('textbox', { name: 'com_ui_leaf_assistant_name_placeholder' });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(screen.getByRole('link', { name: 'com_ui_leaf_assistant' })).toBeInTheDocument();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'com_nav_convo_menu_options' }),
    );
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
        expect(entry.querySelector('svg')).toHaveClass('size-7', { exact: true });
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
});
import { createRef } from 'react';
