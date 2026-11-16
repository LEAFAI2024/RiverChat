import { fireEvent, render, screen } from '@testing-library/react';
import { BrowserViewerButton } from './Button';

const mockSetOpenConversation = jest.fn();
jest.mock('jotai', () => ({
  atom: jest.fn(() => ({})),
  useAtom: () => [null, mockSetOpenConversation],
  useAtomValue: () => 123,
}));
jest.mock('@librechat/chat/react', () => ({ activeGenerationCreatedAtByConvoId: () => ({}) }), {
  virtual: true,
});
jest.mock('@librechat/client', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));

it('reopens the Browser panel for the current conversation without submitting a chat message', () => {
  mockSetOpenConversation.mockClear();
  render(<BrowserViewerButton conversationId="conversation-1" />);
  const button = screen.getByRole('button', { name: 'com_ui_browser_viewer_open' });
  expect(button).toHaveAttribute('type', 'button');
  fireEvent.click(button);
  expect(mockSetOpenConversation).toHaveBeenCalledWith('conversation-1');
});
