import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { TMessage } from 'librechat-data-provider';

let mockMessagesKey = 'convo-1';
let mockMaximizeChatSpace = false;
let mockFlatThread = false;
let mockMountWindow: { start: number; end: number } | null = null;
const mockScrollableRef = { current: null as HTMLDivElement | null };

jest.mock('jotai', () => ({
  ...jest.requireActual('jotai'),
  useAtomValue: () => false,
}));

jest.mock('recoil', () => ({
  useRecoilValue: () => false,
}));

jest.mock('~/hooks', () => ({
  useScreenshot: () => ({ screenshotTargetRef: { current: null } }),
  useMessageScrolling: () => ({
    conversation: { conversationId: 'convo-1' },
    contentRef: { current: null },
    scrollableRef: mockScrollableRef,
    messagesEndRef: { current: null },
    handleSmoothToRef: jest.fn(),
    debouncedHandleScroll: jest.fn(),
    handleNearBottomChange: jest.fn(),
  }),
  useScrollbarGutter: jest.fn(),
  useConversationSeen: () => jest.fn(),
  useLocalize: () => (key: string) => key,
}));

jest.mock('~/Providers', () => ({
  MessagesViewProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useChatContext: () => ({ index: 0, latestMessageDepth: 0, messagesKey: mockMessagesKey }),
  useFileMapContext: () => ({}),
}));

jest.mock('~/hooks/Messages', () => ({
  RowMountProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useProgressiveRowMount: () => mockMountWindow,
}));

jest.mock('~/hooks/Messages/useThreadRows', () => ({
  __esModule: true,
  default: () => [],
}));

jest.mock('~/components/Chat/Subagents/surface', () => ({
  useChatSurface: () => ({ showScrollButton: false, maximizeChatSpace: mockMaximizeChatSpace }),
}));

jest.mock('~/store/autoScroll', () => ({ autoScrollAtom: {} }));
jest.mock('~/store', () => ({
  __esModule: true,
  default: {},
}));

jest.mock('../Thread', () => ({
  get FLAT_THREAD() {
    return mockFlatThread;
  },
  ThreadList: () => <div data-testid="flat-thread" />,
}));

jest.mock('../MultiMessage', () => ({
  __esModule: true,
  default: ({
    messagesTree,
    setCurrentEditId,
  }: {
    messagesTree?: TMessage[] | null;
    setCurrentEditId: (id: string) => void;
  }) => {
    const localize = jest.requireMock('~/hooks').useLocalize();
    return (
      <div data-testid="multi-message">
        <button type="button" onClick={() => setCurrentEditId('assistant-1')}>
          {localize('com_ui_edit')}
        </button>
        {messagesTree?.map((message) => (
          <div className="message-render" id={message.messageId} key={message.messageId} />
        ))}
      </div>
    );
  },
}));

jest.mock('../Content/Parts/PendingSteers', () => ({
  __esModule: true,
  default: ({ conversationId, fullWidth }: { conversationId: string; fullWidth: boolean }) => (
    <div
      data-testid="pending-steers"
      data-conversation-id={conversationId}
      data-full-width={String(fullWidth)}
    />
  ),
}));

jest.mock('../PendingTurn', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../ScrollButton', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('../MessageNav', () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock('~/utils', () => ({
  cn: (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' '),
}));

import MessagesView from '../MessagesView';

const messageTree = [
  {
    messageId: 'assistant-1',
    conversationId: 'convo-1',
  },
] as unknown as TMessage[];

describe('MessagesView pending steers', () => {
  beforeEach(() => {
    mockMessagesKey = 'convo-1';
    mockMaximizeChatSpace = false;
    mockFlatThread = false;
    mockMountWindow = null;
    mockScrollableRef.current = null;
  });

  it('shows older-page retry and preserves scroll position only after a prepend', () => {
    const loadOlder = jest.fn(() => true);
    const olderMessages = {
      hasOlder: true,
      isLoadingOlder: false,
      loadOlderError: false,
      loadOlder,
    };
    const { rerender } = render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    const scrollable = mockScrollableRef.current;
    expect(scrollable).not.toBeNull();
    if (!scrollable) return;
    let height = 500;
    Object.defineProperty(scrollable, 'scrollHeight', { configurable: true, get: () => height });
    scrollable.scrollTop = 120;
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_load_older_messages' }));
    expect(loadOlder).toHaveBeenCalledTimes(1);

    height = 540;
    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={[...messageTree]}
        olderMessages={olderMessages}
      />,
    );
    expect(scrollable.scrollTop).toBe(120);

    height = 700;
    const withOlder = [
      { messageId: 'old', conversationId: 'convo-1' },
      ...messageTree,
    ] as TMessage[];
    rerender(
      <MessagesView messagesTree={withOlder} messages={withOlder} olderMessages={olderMessages} />,
    );
    expect(scrollable.scrollTop).toBe(320);
    rerender(
      <MessagesView
        messagesTree={withOlder}
        messages={withOlder}
        olderMessages={{ ...olderMessages, loadOlderError: true }}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_load_older_messages_error');
  });

  it('returns to the latest page and scrolls only after that page commits', () => {
    const loadLatest = jest.fn(() => true);
    const olderMessages = {
      hasOlder: false,
      hasLoadedOlder: true,
      canLoadLatest: true,
      isLoadingOlder: false,
      completedOlderRequest: 0,
      loadOlderError: false,
      loadOlder: jest.fn(() => false),
      isLoadingLatest: false,
      loadLatestError: false,
      latestPageRevision: 0,
      loadLatest,
    };
    const { rerender } = render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    const scrollable = mockScrollableRef.current;
    expect(scrollable).not.toBeNull();
    if (!scrollable) return;
    Object.defineProperty(scrollable, 'scrollHeight', { configurable: true, value: 900 });
    scrollable.scrollTop = 120;

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_back_to_latest_messages' }));
    expect(loadLatest).toHaveBeenCalledTimes(1);
    expect(scrollable.scrollTop).toBe(120);

    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={{
          ...olderMessages,
          isLoadingLatest: false,
          latestPageRevision: 1,
        }}
      />,
    );
    expect(scrollable.scrollTop).toBe(900);
  });

  it('does not jump to latest when the fetch fails', () => {
    const olderMessages = {
      hasOlder: false,
      hasLoadedOlder: true,
      canLoadLatest: true,
      isLoadingOlder: false,
      completedOlderRequest: 0,
      loadOlderError: false,
      loadOlder: jest.fn(() => false),
      isLoadingLatest: false,
      loadLatestError: false,
      latestPageRevision: 0,
      loadLatest: jest.fn(() => true),
    };
    const { rerender } = render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    const scrollable = mockScrollableRef.current;
    expect(scrollable).not.toBeNull();
    if (!scrollable) return;
    Object.defineProperty(scrollable, 'scrollHeight', { configurable: true, value: 900 });
    scrollable.scrollTop = 120;

    fireEvent.click(screen.getByRole('button', { name: 'com_ui_back_to_latest_messages' }));
    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={{ ...olderMessages, loadLatestError: true }}
      />,
    );

    expect(scrollable.scrollTop).toBe(120);
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_back_to_latest_messages_error');
  });

  it('protects a message edit started before or during a latest-page request', () => {
    const loadLatest = jest.fn((_canReplace?: () => boolean) => true);
    const olderMessages = {
      hasOlder: false,
      hasLoadedOlder: true,
      canLoadLatest: true,
      isLoadingOlder: false,
      loadOlderError: false,
      loadOlder: jest.fn(() => false),
      loadLatest,
    };
    render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    const latestButton = screen.getByRole('button', { name: 'com_ui_back_to_latest_messages' });
    fireEvent.click(latestButton);
    const canReplace = loadLatest.mock.calls[0][0];
    expect(canReplace?.()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_edit' }));
    expect(canReplace?.()).toBe(false);
    expect(latestButton).toBeDisabled();
    fireEvent.click(latestButton);
    expect(loadLatest).toHaveBeenCalledTimes(1);
  });

  it('does not start latest-page loading while a message edit is already open', () => {
    const loadLatest = jest.fn(() => true);
    render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={{
          hasOlder: false,
          hasLoadedOlder: true,
          canLoadLatest: true,
          isLoadingOlder: false,
          loadOlderError: false,
          loadOlder: jest.fn(() => false),
          loadLatest,
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_edit' }));
    const latestButton = screen.getByRole('button', { name: 'com_ui_back_to_latest_messages' });
    expect(latestButton).toBeDisabled();
    fireEvent.click(latestButton);
    expect(loadLatest).not.toHaveBeenCalled();
  });

  it('does not jump an empty destination when an old latest request finishes', () => {
    const olderMessages = {
      hasOlder: false,
      hasLoadedOlder: true,
      canLoadLatest: true,
      isLoadingOlder: false,
      loadOlderError: false,
      loadOlder: jest.fn(() => false),
      latestPageRevision: 0,
      loadLatest: jest.fn(() => true),
    };
    const { rerender } = render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    const scrollable = mockScrollableRef.current!;
    Object.defineProperty(scrollable, 'scrollHeight', { configurable: true, value: 900 });
    scrollable.scrollTop = 120;
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_back_to_latest_messages' }));
    mockMessagesKey = 'convo-2';
    rerender(
      <MessagesView
        messagesTree={[]}
        messages={[]}
        olderMessages={{ ...olderMessages, latestPageRevision: 1 }}
      />,
    );
    expect(scrollable.scrollTop).toBe(120);
  });

  it('does not apply an old scroll snapshot to a different conversation', () => {
    const olderMessages = {
      hasOlder: true,
      isLoadingOlder: false,
      loadOlderError: false,
      loadOlder: jest.fn(() => true),
    };
    const { rerender } = render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    const scrollable = mockScrollableRef.current;
    expect(scrollable).not.toBeNull();
    if (!scrollable) return;
    let height = 500;
    Object.defineProperty(scrollable, 'scrollHeight', { configurable: true, get: () => height });
    scrollable.scrollTop = 120;
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_load_older_messages' }));

    height = 700;
    const anotherConversation = [{ messageId: 'other', conversationId: 'convo-2' }] as TMessage[];
    rerender(
      <MessagesView
        messagesTree={anotherConversation}
        messages={anotherConversation}
        olderMessages={olderMessages}
      />,
    );
    expect(scrollable.scrollTop).toBe(120);
  });

  it('keeps a visible message in place when the total height does not grow after prepend', () => {
    const olderMessages = {
      hasOlder: true,
      isLoadingOlder: false,
      loadOlderError: false,
      loadOlder: jest.fn(() => true),
    };
    const { rerender } = render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    const scrollable = mockScrollableRef.current;
    const anchor = document.getElementById('assistant-1');
    expect(scrollable).not.toBeNull();
    expect(anchor).not.toBeNull();
    if (!scrollable || !anchor) return;
    Object.defineProperty(scrollable, 'scrollHeight', { configurable: true, get: () => 1000 });
    scrollable.getBoundingClientRect = () => ({ top: 0, bottom: 500 }) as DOMRect;
    let rowTop = 100;
    anchor.getBoundingClientRect = () => ({ top: rowTop, bottom: rowTop + 40 }) as DOMRect;
    scrollable.scrollTop = 120;
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_load_older_messages' }));
    expect(scrollable.style.getPropertyValue('--message-scroll-anchor')).toBe('none');
    expect(screen.getByRole('button', { name: 'com_ui_load_older_messages' })).toBeDisabled();

    scrollable.scrollTop = 150;
    rowTop = 270;
    const withOlder = [
      { messageId: 'old', conversationId: 'convo-1' },
      ...messageTree,
    ] as TMessage[];
    rerender(
      <MessagesView messagesTree={withOlder} messages={withOlder} olderMessages={olderMessages} />,
    );
    expect(scrollable.scrollTop).toBe(350);
    expect(scrollable.style.getPropertyValue('--message-scroll-anchor')).toBe('auto');
    expect(screen.getByRole('button', { name: 'com_ui_load_older_messages' })).toBeEnabled();
  });

  it('restores native anchoring when an immediately settled page adds no new row', () => {
    const olderMessages = {
      hasOlder: true,
      isLoadingOlder: false,
      loadOlderError: false,
      completedOlderRequest: 0,
      loadOlder: jest.fn(() => true),
    };
    const { rerender } = render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    const scrollable = mockScrollableRef.current;
    expect(scrollable).not.toBeNull();
    if (!scrollable) return;
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_load_older_messages' }));
    expect(scrollable.style.getPropertyValue('--message-scroll-anchor')).toBe('none');
    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={{ ...olderMessages, completedOlderRequest: 1 }}
      />,
    );
    expect(scrollable.style.getPropertyValue('--message-scroll-anchor')).toBe('auto');
  });

  it('waits for progressive mounting before allowing older-page insertion', () => {
    mockMountWindow = { start: 0, end: 15 };
    const loadOlder = jest.fn(() => true);
    render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={{ hasOlder: true, isLoadingOlder: false, loadOlderError: false, loadOlder }}
      />,
    );
    const button = screen.getByRole('button', { name: 'com_ui_load_older_messages' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(loadOlder).not.toHaveBeenCalled();
  });

  it('keeps the failed-steer surface mounted in the recursive renderer', () => {
    render(<MessagesView messagesTree={messageTree} messages={messageTree} />);

    expect(screen.getByTestId('multi-message')).toBeInTheDocument();
    expect(screen.getByTestId('pending-steers')).toHaveAttribute('data-conversation-id', 'convo-1');
    expect(screen.queryByTestId('flat-thread')).not.toBeInTheDocument();
  });

  it.each([false, true])(
    'passes the host chat width preference (%s) to pending steers',
    (fullWidth) => {
      mockMaximizeChatSpace = fullWidth;
      render(<MessagesView messagesTree={messageTree} messages={messageTree} />);

      expect(screen.getByTestId('pending-steers')).toHaveAttribute(
        'data-full-width',
        String(fullWidth),
      );
    },
  );

  it('passes the full-width preference in the flat renderer too', () => {
    mockMaximizeChatSpace = true;
    mockFlatThread = true;
    render(<MessagesView messagesTree={messageTree} messages={messageTree} />);

    expect(screen.getByTestId('flat-thread')).toBeInTheDocument();
    expect(screen.getByTestId('pending-steers')).toHaveAttribute('data-full-width', 'true');
    expect(screen.queryByTestId('multi-message')).not.toBeInTheDocument();
  });

  it('keys the pending surface to the rendered tree, not the lagging context', () => {
    /** Warm-cache navigation renders the destination tree while the Recoil
     *  conversation still names the source chat. Cancel and Escalate must act
     *  on the run the reader is looking at. */
    const destinationTree = [
      { messageId: 'assistant-2', conversationId: 'convo-2' },
    ] as unknown as TMessage[];

    render(<MessagesView messagesTree={destinationTree} messages={destinationTree} />);

    expect(screen.getByTestId('pending-steers')).toHaveAttribute('data-conversation-id', 'convo-2');
  });

  it('pins the screenshot identity to the rendered transcript and replaces it on navigation', () => {
    const view = render(<MessagesView messagesTree={messageTree} messages={messageTree} />);
    const initialTarget = screen.getByTestId('screenshot-target');
    expect(initialTarget).toHaveAttribute('data-conversation-id', 'convo-1');
    const destinationTree = [{ ...messageTree[0], conversationId: 'convo-2' }];
    view.rerender(<MessagesView messagesTree={destinationTree} messages={destinationTree} />);
    const destinationTarget = screen.getByTestId('screenshot-target');
    expect(destinationTarget).toHaveAttribute('data-conversation-id', 'convo-2');
    expect(destinationTarget).not.toBe(initialTarget);
    expect(initialTarget.isConnected).toBe(false);
  });

  it('keeps recovery visible while the message tree is temporarily empty', () => {
    render(<MessagesView messagesTree={[]} messages={[]} />);

    expect(screen.getByTestId('pending-steers')).toHaveAttribute('data-conversation-id', 'convo-1');
  });

  it('keys an empty destination to the route, not the lagging context', () => {
    /** Warm navigation to a chat whose tree is still empty: no message names the
     *  destination, and the context still names the source run. */
    mockMessagesKey = 'convo-2';
    render(<MessagesView messagesTree={[]} messages={[]} />);

    expect(screen.getByTestId('pending-steers')).toHaveAttribute('data-conversation-id', 'convo-2');
  });
});
