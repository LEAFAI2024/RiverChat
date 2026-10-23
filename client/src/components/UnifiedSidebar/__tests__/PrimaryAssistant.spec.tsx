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

describe('PrimaryAssistant', () => {
  beforeEach(() => {
    mockHandleNewChatClick.mockClear();
    mockUseNewChat.mockClear();
  });

  it('shows a compact LEAF-branded link to the standard new-chat route', () => {
    render(<PrimaryAssistant onNavigate={jest.fn()} />);

    const link = screen.getByRole('link', { name: 'com_ui_leaf_assistant' });
    expect(link).toHaveAttribute('href', '/c/new');
    expect(link.querySelector('svg')).toHaveAttribute('data-mood', 'neutral');
    expect(link.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(link).toHaveClass('h-9');

    fireEvent.click(link);
    expect(mockHandleNewChatClick).toHaveBeenCalledTimes(1);
  });

  it('uses the caller navigation behavior after starting a chat', () => {
    const onNavigate = jest.fn();
    render(<PrimaryAssistant onNavigate={onNavigate} />);

    expect(mockUseNewChat).toHaveBeenCalledWith({ onNewChat: onNavigate });
  });

  it('supports a selected face without adding expression labels', () => {
    render(<PrimaryAssistant onNavigate={jest.fn()} mood="happy" />);

    const link = screen.getByRole('link', { name: 'com_ui_leaf_assistant' });
    expect(link.querySelector('svg')).toHaveAttribute('data-mood', 'happy');
    expect(link).not.toHaveTextContent(/GOOD|SOSO|BAD|SPECIAL/);
  });

  it('draws a frown for the sad assistant mood', () => {
    render(<PrimaryAssistant onNavigate={jest.fn()} mood="sad" />);

    const link = screen.getByRole('link', { name: 'com_ui_leaf_assistant' });
    const strokedPaths = link.querySelectorAll('svg path.stroke-text-primary');
    expect(strokedPaths[1]).toHaveAttribute('d', 'M18 30c1.3-4.8 10.7-4.8 12 0');
  });
});
