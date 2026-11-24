import { fireEvent, render, screen } from '@testing-library/react';

const mockBrowserViewerStateAtom = Symbol('browserViewerStateAtom');
const mockBrowserViewerConversationAtom = Symbol('browserViewerConversationAtom');
const mockActiveGenerationAtom = Symbol('activeGenerationAtom');
const mockActiveGenerationCreatedAtByConvoId = jest.fn(() => mockActiveGenerationAtom);
const mockSetOpenConversation = jest.fn();
let mockBrowserViewerState: {
  conversationId: string;
  browserRunId?: string;
  autoOpenedGenerationAt?: number;
  hidden?: boolean;
} | null = null;
let mockOpenConversation: string | null = null;

jest.mock('jotai', () => ({
  useAtom: () => [mockOpenConversation, mockSetOpenConversation],
  useAtomValue: (atom: symbol) => {
    if (atom === mockBrowserViewerStateAtom) {
      return mockBrowserViewerState;
    }
    if (atom === mockActiveGenerationAtom) {
      return 123;
    }
    return null;
  },
}));
jest.mock('./state', () => ({
  browserViewerConversationAtom: mockBrowserViewerConversationAtom,
  browserViewerStateAtom: mockBrowserViewerStateAtom,
}));
jest.mock(
  '@librechat/chat/react',
  () => ({
    activeGenerationCreatedAtByConvoId: mockActiveGenerationCreatedAtByConvoId,
  }),
  { virtual: true },
);
jest.mock(
  '@librechat/client',
  () => ({
    Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
      <button {...props}>{children}</button>
    ),
  }),
  { virtual: true },
);
jest.mock('../../../hooks', () => ({ useLocalize: () => (key: string) => key }));

const { BrowserViewerButton } = require('./Button') as typeof import('./Button');

beforeEach(() => {
  mockBrowserViewerState = null;
  mockOpenConversation = null;
  mockSetOpenConversation.mockClear();
  mockActiveGenerationCreatedAtByConvoId.mockClear();
});

it('does not show for an ordinary active generation without a Browser run', () => {
  render(<BrowserViewerButton conversationId="conversation-1" />);

  expect(screen.queryByRole('button')).not.toBeInTheDocument();
  expect(mockActiveGenerationCreatedAtByConvoId).not.toHaveBeenCalled();
});

it('shows while a Browser tool is opening before the run ID is available', () => {
  mockBrowserViewerState = {
    conversationId: 'conversation-1',
    autoOpenedGenerationAt: 123,
  };

  render(<BrowserViewerButton conversationId="conversation-1" />);

  expect(screen.getByRole('button', { name: 'com_ui_browser_viewer_open' })).toBeInTheDocument();
});

it('reopens the Browser panel for the current conversation without submitting a chat message', () => {
  mockBrowserViewerState = { conversationId: 'conversation-1', browserRunId: 'run-1' };
  mockOpenConversation = 'conversation-1';

  render(<BrowserViewerButton conversationId="conversation-1" />);
  const button = screen.getByRole('button', { name: 'com_ui_browser_viewer_hide' });

  expect(button).toHaveAttribute('type', 'button');
  fireEvent.click(button);
  expect(mockSetOpenConversation).toHaveBeenCalledWith(null);
});

it('does not show a Browser run attached to another conversation', () => {
  mockBrowserViewerState = { conversationId: 'conversation-1', browserRunId: 'run-1' };

  render(<BrowserViewerButton conversationId="conversation-2" />);

  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
