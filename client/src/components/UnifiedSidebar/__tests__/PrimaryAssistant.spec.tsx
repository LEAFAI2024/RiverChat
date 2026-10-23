import { Provider, createStore } from 'jotai';
import { fireEvent, render, screen } from '@testing-library/react';
import PrimaryAssistant from '../PrimaryAssistant';

const mockHandleNewChatClick = jest.fn();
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

function renderAssistant(onNavigate = jest.fn(), mood?: 'neutral' | 'happy' | 'sad') {
  return render(
    <Provider store={createStore()}>
      <PrimaryAssistant onNavigate={onNavigate} mood={mood} />
    </Provider>,
  );
}

describe('PrimaryAssistant', () => {
  beforeEach(() => {
    mockHandleNewChatClick.mockClear();
    mockUseNewChat.mockClear();
    localStorage.clear();
  });

  it('shows a compact LEAF-branded link to the standard new-chat route', () => {
    renderAssistant();

    const link = screen.getByRole('link', { name: 'com_ui_leaf_assistant' });
    expect(link).toHaveAttribute('href', '/c/new');
    expect(link.querySelector('svg')).toHaveAttribute('data-mood', 'neutral');
    expect(link.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(link.parentElement).toHaveClass('h-12', 'md:h-11');
    expect(link.querySelector('svg')).toHaveClass('size-9', 'md:size-7');
    expect(link.querySelector('svg rect')).toHaveAttribute('style', 'fill: var(--brand-leaf);');

    fireEvent.click(link);
    expect(mockHandleNewChatClick).toHaveBeenCalledTimes(1);
  });

  it('uses the caller navigation behavior after starting a chat', () => {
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
});
