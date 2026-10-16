import React from 'react';
import '@testing-library/jest-dom';
import { render, screen } from 'test/layout-test-utils';
import { dataService } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { useResumeOnLoad } from '~/hooks';
import ChatView from '../ChatView';

const mockParams = jest.fn();
const mockConversation = jest.fn();

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useParams: () => mockParams(),
}));

/** Auth is out of scope for heading selection; keep the shared harness wrappers. */
jest.mock('~/hooks/AuthContext', () => ({
  AuthContextProvider: ({ children }: { children: React.ReactNode }) => children,
  useAuthContext: () => ({ isAuthenticated: false, user: null, roles: {} }),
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
}));

jest.mock('../Presentation', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
jest.mock('../Header', () => ({ __esModule: true, default: () => <div /> }));
jest.mock('../Footer', () => ({ __esModule: true, default: () => <div /> }));
jest.mock('../Landing', () => ({ __esModule: true, default: () => <div /> }));
jest.mock('../Messages/MessagesView', () => ({
  __esModule: true,
  default: ({ messagesTree }: { messagesTree: Array<{ messageId: string }> | null }) => (
    <div data-testid="messages-view" data-message-count={messagesTree?.length ?? 0} />
  ),
}));
jest.mock('../Input/ChatForm', () => ({ __esModule: true, default: () => <div /> }));
jest.mock('../Input/ConversationStarters', () => ({ __esModule: true, default: () => <div /> }));
jest.mock('../Selection/ApprovalHistory', () => ({ __esModule: true, default: () => <div /> }));

describe('ChatView page heading', () => {
  beforeEach(() => {
    mockParams.mockReturnValue({});
    mockConversation.mockReturnValue(null);
  });

  test('exposes a single h1 to assistive technology', () => {
    render(<ChatView messagesQuery={{ data: undefined, isLoading: false, isFetching: false }} />);

    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
  });

  test('keeps the heading visually hidden', () => {
    render(<ChatView messagesQuery={{ data: undefined, isLoading: false, isFetching: false }} />);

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
      'overflow-hidden',
    );
  });
});

describe('ChatView route-owned message acquisition', () => {
  test('stops the loading spinner when a saved voice conversation has no messages', () => {
    mockParams.mockReturnValue({ conversationId: 'voice-convo' });
    mockConversation.mockReturnValue({ conversationId: 'voice-convo', title: 'New Chat' });
    render(<ChatView messagesQuery={{ data: [], isLoading: false, isFetching: false }} />);

    expect(screen.getByTestId('messages-view')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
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
