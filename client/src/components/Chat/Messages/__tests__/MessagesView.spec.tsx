import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { TMessage } from 'librechat-data-provider';

let mockMessagesKey = 'convo-1';
let mockMaximizeChatSpace = false;
let mockFlatThread = false;
let mockMountWindow: { start: number; end: number } | null = null;
let mockProgressiveAnchorBottom: boolean | undefined;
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
  useProgressiveRowMount: ({ anchorBottom }: { anchorBottom: boolean }) => {
    mockProgressiveAnchorBottom = anchorBottom;
    return mockMountWindow;
  },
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

function scrollUpToTop(scrollable: HTMLDivElement, deltaY = -100): void {
  fireEvent.wheel(scrollable, { deltaY });
}

describe('MessagesView pending steers', () => {
  beforeEach(() => {
    mockMessagesKey = 'convo-1';
    mockMaximizeChatSpace = false;
    mockFlatThread = false;
    mockMountWindow = null;
    mockProgressiveAnchorBottom = undefined;
    mockScrollableRef.current = null;
  });

  it('starts long conversations from the latest end independently of stream auto-follow', () => {
    render(<MessagesView messagesTree={messageTree} messages={messageTree} />);

    /** useAtomValue is deliberately mocked false above: opening at the latest
     *  message must not depend on the separate stream-follow preference. */
    expect(mockProgressiveAnchorBottom).toBe(true);
  });

  it('loads older pages when the reader scrolls toward the history boundary, not during initial layout', () => {
    const loadOlder = jest.fn(() => true);
    render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={{
          hasOlder: true,
          isLoadingOlder: false,
          loadOlderError: false,
          loadOlder,
        }}
      />,
    );

    Object.defineProperty(mockScrollableRef.current!, 'scrollHeight', {
      configurable: true,
      value: 500,
    });
    Object.defineProperty(mockScrollableRef.current!, 'clientHeight', {
      configurable: true,
      value: 300,
    });
    expect(loadOlder).not.toHaveBeenCalled();

    mockScrollableRef.current!.scrollTop = 100;
    scrollUpToTop(mockScrollableRef.current!, -60);

    expect(loadOlder).toHaveBeenCalledTimes(1);
  });

  it('does not load older pages for a programmatic scroll event at the top', () => {
    const loadOlder = jest.fn(() => true);
    render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={{
          hasOlder: true,
          isLoadingOlder: false,
          loadOlderError: false,
          loadOlder,
        }}
      />,
    );

    const scrollable = mockScrollableRef.current!;
    Object.defineProperty(scrollable, 'scrollHeight', { configurable: true, value: 500 });
    Object.defineProperty(scrollable, 'clientHeight', { configurable: true, value: 300 });
    scrollable.scrollTop = 0;
    fireEvent.scroll(scrollable);

    expect(loadOlder).not.toHaveBeenCalled();

    scrollUpToTop(scrollable);

    expect(loadOlder).toHaveBeenCalledTimes(1);
  });

  it('does not treat a later programmatic jump as the result of an unrelated upward gesture', () => {
    const loadOlder = jest.fn(() => true);
    render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={{
          hasOlder: true,
          isLoadingOlder: false,
          loadOlderError: false,
          loadOlder,
        }}
      />,
    );

    const scrollable = mockScrollableRef.current!;
    Object.defineProperty(scrollable, 'scrollHeight', { configurable: true, value: 500 });
    Object.defineProperty(scrollable, 'clientHeight', { configurable: true, value: 300 });
    scrollable.scrollTop = 100;
    fireEvent.scroll(scrollable);
    fireEvent.wheel(scrollable, { deltaY: -10 });

    expect(loadOlder).not.toHaveBeenCalled();

    scrollable.scrollTop = 0;
    fireEvent.scroll(scrollable);

    expect(loadOlder).not.toHaveBeenCalled();
  });

  it('automatically loads older pages at the top and preserves scroll position only after a prepend', () => {
    const loadOlder = jest.fn(() => true);
    const olderMessages = {
      hasOlder: true,
      isLoadingOlder: true,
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
    scrollable.scrollTop = 0;
    olderMessages.isLoadingOlder = false;
    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    scrollUpToTop(scrollable);
    expect(loadOlder).toHaveBeenCalledTimes(1);

    olderMessages.isLoadingOlder = true;
    height = 540;
    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={[...messageTree]}
        olderMessages={olderMessages}
      />,
    );
    expect(scrollable.scrollTop).toBe(0);

    height = 700;
    olderMessages.isLoadingOlder = false;
    olderMessages.hasOlder = false;
    const withOlder = [
      { messageId: 'old', conversationId: 'convo-1' },
      ...messageTree,
    ] as TMessage[];
    rerender(
      <MessagesView messagesTree={withOlder} messages={withOlder} olderMessages={olderMessages} />,
    );
    expect(scrollable.scrollTop).toBe(200);
    rerender(
      <MessagesView
        messagesTree={withOlder}
        messages={withOlder}
        olderMessages={{ ...olderMessages, loadOlderError: true }}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_load_older_messages_error');
  });

  it('automatically loads newer pages at the bottom without a jump-to-latest button', () => {
    const loadNewer = jest.fn(() => true);
    const olderMessages = {
      hasOlder: false,
      hasNewer: true,
      isLoadingOlder: false,
      isLoadingNewer: true,
      loadOlderError: false,
      loadNewerError: false,
      loadOlder: jest.fn(() => false),
      loadNewer,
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
    Object.defineProperty(scrollable, 'clientHeight', { configurable: true, value: 500 });
    scrollable.scrollTop = 400;
    olderMessages.isLoadingNewer = false;
    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    expect(loadNewer).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'com_ui_load_newer_messages' })).toBeNull();
  });

  it('does not apply an old scroll snapshot to a different conversation', () => {
    const olderMessages = {
      hasOlder: true,
      isLoadingOlder: true,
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
    scrollable.scrollTop = 0;
    olderMessages.isLoadingOlder = false;
    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    scrollUpToTop(scrollable);

    height = 700;
    olderMessages.isLoadingOlder = true;
    const anotherConversation = [{ messageId: 'other', conversationId: 'convo-2' }] as TMessage[];
    rerender(
      <MessagesView
        messagesTree={anotherConversation}
        messages={anotherConversation}
        olderMessages={olderMessages}
      />,
    );
    expect(scrollable.scrollTop).toBe(0);
  });

  it('keeps a visible message in place when the total height does not grow after prepend', () => {
    const olderMessages = {
      hasOlder: true,
      isLoadingOlder: true,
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
    scrollable.scrollTop = 0;
    olderMessages.isLoadingOlder = false;
    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    scrollUpToTop(scrollable);
    expect(scrollable.style.getPropertyValue('--message-scroll-anchor')).toBe('none');
    expect(screen.queryByRole('button', { name: 'com_ui_load_older_messages' })).toBeNull();

    scrollable.scrollTop = 150;
    olderMessages.isLoadingOlder = true;
    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    rowTop = 120;
    olderMessages.isLoadingOlder = false;
    olderMessages.hasOlder = false;
    const withOlder = [
      { messageId: 'old', conversationId: 'convo-1' },
      ...messageTree,
    ] as TMessage[];
    rerender(
      <MessagesView messagesTree={withOlder} messages={withOlder} olderMessages={olderMessages} />,
    );
    expect(scrollable.scrollTop).toBe(320);
    expect(scrollable.style.getPropertyValue('--message-scroll-anchor')).toBe('auto');
    expect(screen.queryByRole('button', { name: 'com_ui_load_older_messages' })).toBeNull();
  });

  it('restores native anchoring when an immediately settled page adds no new row', () => {
    const olderMessages = {
      hasOlder: true,
      isLoadingOlder: true,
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
    scrollable.scrollTop = 0;
    olderMessages.isLoadingOlder = false;
    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    scrollUpToTop(scrollable);
    expect(scrollable.style.getPropertyValue('--message-scroll-anchor')).toBe('none');
    olderMessages.isLoadingOlder = true;
    olderMessages.hasOlder = false;
    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={{ ...olderMessages, completedOlderRequest: 1 }}
      />,
    );
    expect(scrollable.style.getPropertyValue('--message-scroll-anchor')).toBe('auto');
  });

  it('loads older pages on reader scroll even when recursive progressive mounting is active', () => {
    mockMountWindow = { start: 0, end: 15 };
    const loadOlder = jest.fn(() => true);
    const olderMessages = {
      hasOlder: true,
      isLoadingOlder: true,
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
    olderMessages.isLoadingOlder = false;
    rerender(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={olderMessages}
      />,
    );
    const scrollable = mockScrollableRef.current!;
    scrollUpToTop(scrollable);
    expect(loadOlder).toHaveBeenCalledTimes(1);
  });

  it('loads an initial older page when the first page does not overflow the viewport', () => {
    const loadOlder = jest.fn(() => true);
    const originalObserver = global.ResizeObserver;
    let notify: ResizeObserverCallback | undefined;
    global.ResizeObserver = class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback;
      }

      observe() {}

      disconnect() {}

      unobserve() {}
    } as unknown as typeof ResizeObserver;
    render(
      <MessagesView
        messagesTree={messageTree}
        messages={messageTree}
        olderMessages={{ hasOlder: true, isLoadingOlder: false, loadOlderError: false, loadOlder }}
      />,
    );

    Object.defineProperty(mockScrollableRef.current!, 'scrollHeight', {
      configurable: true,
      value: 200,
    });
    Object.defineProperty(mockScrollableRef.current!, 'clientHeight', {
      configurable: true,
      value: 400,
    });
    act(() => notify?.([], {} as ResizeObserver));
    global.ResizeObserver = originalObserver;

    expect(loadOlder).toHaveBeenCalledTimes(1);
  });

  it('remeasures the paging edge after the scroll container changes size', () => {
    const originalObserver = global.ResizeObserver;
    let notify: ResizeObserverCallback | undefined;
    global.ResizeObserver = class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        notify = callback;
      }

      observe() {}

      disconnect() {}

      unobserve() {}
    } as unknown as typeof ResizeObserver;

    try {
      const loadOlder = jest.fn(() => true);
      const olderMessages = {
        hasOlder: false,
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
      const scrollable = mockScrollableRef.current!;
      Object.defineProperty(scrollable, 'scrollHeight', { configurable: true, value: 1000 });
      Object.defineProperty(scrollable, 'clientHeight', { configurable: true, value: 500 });
      scrollable.scrollTop = 400;

      olderMessages.hasOlder = true;
      rerender(
        <MessagesView
          messagesTree={messageTree}
          messages={messageTree}
          olderMessages={olderMessages}
        />,
      );
      scrollable.scrollTop = 0;
      act(() => notify?.([], {} as ResizeObserver));

      expect(loadOlder).not.toHaveBeenCalled();

      scrollUpToTop(scrollable);
      expect(loadOlder).toHaveBeenCalledTimes(1);
    } finally {
      global.ResizeObserver = originalObserver;
    }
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
