import { Provider, createStore } from 'jotai';
import { MemoryRouter } from 'react-router-dom';
import { dataService, QueryKeys } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PrimaryAssistant from '../PrimaryAssistant';

const mockHandleNewChatClick = jest.fn();

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'account-1', provider: 'local' } }),
}));

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));
const mockUseNewChat = jest.fn((_options: { onNewChat: () => void }) => ({
  handleNewChatClick: mockHandleNewChatClick,
}));

jest.mock('~/hooks', () => ({
  __esModule: true,
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/hooks/Conversations/useNewChat', () => ({
  __esModule: true,
  default: (options: { onNewChat: () => void }) => {
    mockUseNewChat(options);
    return { handleNewChatClick: mockHandleNewChatClick };
  },
}));

function renderAssistant(
  onNavigate = jest.fn(),
  mood?: 'neutral' | 'happy' | 'sad',
  enabled = false,
  compact = false,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => {} },
  });
  queryClient.setQueryData([QueryKeys.workspaceSettings, 'account-1'], {
    enabled,
    todoWakeEnabled: false,
    masterAgentConfigured: enabled,
    maxDescriptionLength: 2000,
    maxDispatchLength: 8000,
  });
  return render(
    <Provider store={createStore()}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <PrimaryAssistant onNavigate={onNavigate} mood={mood} compact={compact} />
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );
}

describe('PrimaryAssistant', () => {
  beforeEach(() => {
    mockHandleNewChatClick.mockClear();
    mockUseNewChat.mockClear();
    localStorage.clear();
    jest.spyOn(dataService, 'getWorkspaceSettings').mockResolvedValue({
      enabled: false,
      todoWakeEnabled: false,
      masterAgentConfigured: false,
      maxDescriptionLength: 2000,
      maxDispatchLength: 8000,
    });
    mockHandleNewChatClick.mockImplementation((event: { preventDefault: () => void }) => {
      event.preventDefault();
    });
  });

  it('shows the existing branded new-chat entry when Workspace is explicitly disabled', () => {
    renderAssistant();

    const link = screen.getByRole('link', { name: 'com_ui_leaf_assistant' });
    expect(link).toHaveAttribute('href', '/c/new');
    expect(link.querySelector('svg')).toHaveAttribute('data-mood', 'neutral');
    expect(link.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(link.parentElement).toHaveClass('h-12', 'md:h-11');
    expect(link.querySelector('svg')).toHaveClass('size-9', 'md:size-7');
    expect(link.querySelector('svg rect')).toHaveAttribute('fill', 'var(--brand-leaf)');

    fireEvent.click(link);
    expect(mockHandleNewChatClick).toHaveBeenCalledTimes(1);
  });

  it('preserves the caller new-chat behavior when Workspace is explicitly disabled', () => {
    const onNavigate = jest.fn();
    renderAssistant(onNavigate);

    expect(mockUseNewChat).toHaveBeenCalledWith({ onNewChat: onNavigate });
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

  it('saves a user-defined assistant display name and uses it as the entry label', () => {
    renderAssistant();

    const renameButton = screen.getByRole('button', { name: 'com_ui_rename_leaf_assistant' });
    fireEvent.click(renameButton);
    const input = screen.getByRole('textbox', { name: 'com_ui_leaf_assistant_name_placeholder' });
    fireEvent.change(input, { target: { value: 'Facilities Helper' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_assistant_save_name' }));

    expect(screen.getByRole('link', { name: 'Facilities Helper' })).toBeInTheDocument();
    expect(localStorage.getItem('leafAssistantName')).toBe('"Facilities Helper"');
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'com_ui_rename_leaf_assistant' }),
    );
  });

  it('returns focus to the rename trigger when editing is cancelled with Escape', () => {
    renderAssistant();

    const renameButton = screen.getByRole('button', { name: 'com_ui_rename_leaf_assistant' });
    fireEvent.click(renameButton);
    const input = screen.getByRole('textbox', { name: 'com_ui_leaf_assistant_name_placeholder' });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(screen.getByRole('link', { name: 'com_ui_leaf_assistant' })).toBeInTheDocument();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'com_ui_rename_leaf_assistant' }),
    );
  });
  it.each([false, true])(
    'shows the saved-agent error without falling back (compact=%s)',
    async (compact) => {
      jest.spyOn(dataService, 'getWorkspaceSettings').mockResolvedValue({
        enabled: true,
        todoWakeEnabled: false,
        masterAgentConfigured: true,
        maxDescriptionLength: 2000,
        maxDispatchLength: 8000,
      });
      const ensure = jest.spyOn(dataService, 'ensureWorkspaceMaster').mockRejectedValueOnce({
        isAxiosError: true,
        response: { data: { code: 'MASTER_AGENT_REQUIRED' } },
      });
      const onNavigate = jest.fn();
      renderAssistant(onNavigate, 'neutral', true, compact);
      const entry = screen.getByRole('button', { name: 'com_ui_leaf_assistant' });
      await waitFor(() => expect(entry).toBeEnabled());
      if (compact) expect(entry.textContent).toBe('');
      fireEvent.click(entry);
      expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_workspace_agent_required');
      expect(ensure).toHaveBeenCalledTimes(1);
      expect(mockUseNewChat).not.toHaveBeenCalled();
      expect(mockHandleNewChatClick).not.toHaveBeenCalled();
      expect(onNavigate).not.toHaveBeenCalled();
      expect(screen.queryByRole('link', { name: 'com_ui_leaf_assistant' })).not.toBeInTheDocument();
      const setupLink = screen.getByRole('link', { name: 'com_ui_workspace_setup' });
      expect(setupLink).toHaveAttribute('href', '/workspace#master-setup');
      fireEvent.click(setupLink);
      expect(onNavigate).toHaveBeenCalledTimes(1);
    },
  );
});
