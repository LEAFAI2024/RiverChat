import React from 'react';
import { Provider, createStore } from 'jotai';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  Virtualizer,
  elementScroll,
  observeElementOffset,
  observeElementRect,
} from '@tanstack/react-virtual';
import type { TMessage } from 'librechat-data-provider';
import type { ThreadScrollControl } from '~/hooks/Messages/useVirtualMessageScrolling';
import type { ThreadRow } from '~/utils/thread';
import { autoScrollAtom } from '~/store/autoScroll';
import MessagesView from '../../MessagesView';
import List from '../List';

// Keep the virtualizer, its React adapter, the scrolling hook and MessagesView real.
// Only row bodies, surrounding app services and browser measurement boundaries are replaced.
jest.mock('../Row', () => ({
  __esModule: true,
  default: ({ row }: { row: ThreadRow }) => (
    <div
      data-testid={row.message.messageId}
      data-row-height={row.message.text === 'tall' ? 480 : 320}
    >
      {row.message.text}
    </div>
  ),
}));
jest.mock('../flag', () => ({ FLAT_THREAD: true }));
jest.mock('librechat-data-provider', () => ({ Constants: { NEW_CONVO: 'new' } }));
jest.mock('@librechat/chat/react', () => ({ useIsSubmitting: () => false }));
jest.mock('@librechat/client', () => ({
  Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
  applyFontSize: jest.fn(),
}));
jest.mock('~/Providers', () => ({
  MessagesViewProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useMessagesConversation: () => ({ conversation: { conversationId: 'conversation' } }),
  useMessagesSubmission: () => ({ isSubmitting: false, setAbortScroll: jest.fn() }),
  useChatContext: () => ({ index: 0, messagesKey: 'conversation' }),
  useFileMapContext: () => ({}),
}));
jest.mock('~/Providers/MessagePartsHostContext', () => ({
  MessagePartsHostProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  appMessagePartsHost: {},
}));
jest.mock('~/hooks', () => ({
  useScreenshot: () => ({ screenshotTargetRef: { current: null } }),
  useScrollbarGutter: jest.fn(),
  useConversationSeen: () => jest.fn(),
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/hooks/Messages', () => ({
  RowMountProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useProgressiveRowMount: () => null,
}));
jest.mock('~/hooks/Messages/useThreadRows', () => ({
  __esModule: true,
  default: () => mockHostRows,
}));
jest.mock('~/components/Chat/Subagents/surface', () => ({
  useChatSurface: () => ({ showScrollButton: true, maximizeChatSpace: false }),
}));
jest.mock('../../Content/Parts/PendingSteers', () => ({ __esModule: true, default: () => null }));
jest.mock('../../PendingTurn', () => ({ __esModule: true, default: () => null }));
jest.mock('../../MultiMessage', () => ({ __esModule: true, default: () => null }));
jest.mock('../../MessageNav', () => ({ __esModule: true, default: () => null }));
jest.mock('../../ScrollButton', () => ({
  __esModule: true,
  default: ({ scrollHandler }: { scrollHandler: () => void }) => (
    <button onClick={scrollHandler}>Latest</button>
  ),
}));
jest.mock('~/utils', () => ({
  cn: (...classes: Array<string | false | undefined>) => classes.filter(Boolean).join(' '),
}));

let mockHostRows: ThreadRow[] = [];
const HEADER = 56;
const FOOTER = 36;
const HEIGHT = 640;
let viewportHeight = HEIGHT;
let footerHeight = FOOTER;
let applyScrollWrites = true;
const scrollWrites = jest.fn<void, [number]>();

function makeRows(start = 0, count = 30, conversationId = 'conversation'): ThreadRow[] {
  return Array.from({ length: count }, (_, index) => {
    const id = start + index;
    const message: TMessage = {
      messageId: `message-${id}`,
      conversationId,
      parentMessageId: id === 0 ? null : `message-${id - 1}`,
      text: `Message ${id}`,
      isCreatedByUser: false,
    };
    return {
      source: message,
      message,
      parentKey: message.parentMessageId ?? '',
      depth: id,
      siblingIdx: 0,
      siblingCount: 1,
      childCount: 0,
    };
  });
}

function isScroller(element: HTMLElement): boolean {
  return (
    element.hasAttribute('data-message-scroll-anchor') ||
    element.dataset.testid === 'scroll-fixture'
  );
}

function listHeight(scrollable: HTMLElement): number {
  const list = scrollable.querySelector<HTMLElement>('[data-testid="virtualized-message-list"]');
  return list ? Number.parseFloat(list.style.height) : 0;
}

function rect(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    left: 0,
    right: 800,
    bottom: top + height,
    width: 800,
    height,
    toJSON: () => ({}),
  };
}

/** Manually delivered browser resize notifications; never supplies virtual items or offsets. */
class BoundaryResizeObserver implements ResizeObserver {
  static instances = new Set<BoundaryResizeObserver>();
  private targets = new Set<Element>();

  constructor(private callback: ResizeObserverCallback) {
    BoundaryResizeObserver.instances.add(this);
  }

  observe(target: Element) {
    this.targets.add(target);
  }
  unobserve(target: Element) {
    this.targets.delete(target);
  }
  disconnect() {
    this.targets.clear();
    BoundaryResizeObserver.instances.delete(this);
  }

  static resize(target: Element) {
    const contentRect = target.getBoundingClientRect();
    const size = { inlineSize: contentRect.width, blockSize: contentRect.height };
    const entry: ResizeObserverEntry = {
      target,
      contentRect,
      borderBoxSize: [size],
      contentBoxSize: [size],
      devicePixelContentBoxSize: [size],
    };
    for (const observer of BoundaryResizeObserver.instances) {
      if (observer.targets.has(target)) observer.callback([entry], observer);
    }
  }
}

function frames(count = 12) {
  for (let index = 0; index < count; index++) {
    act(() => {
      jest.advanceTimersByTime(16);
    });
  }
}

function readAt(scrollable: HTMLDivElement, offset: number) {
  act(() => {
    scrollable.scrollTop = offset;
    fireEvent.scroll(scrollable);
  });
  frames();
}

function expectEnd(scrollable: HTMLDivElement) {
  expect(scrollable.scrollTop).toBeCloseTo(scrollable.scrollHeight - scrollable.clientHeight, 0);
}

function mountList(initial: Partial<React.ComponentProps<typeof List>> = {}, autoScroll = false) {
  const store = createStore();
  store.set(autoScrollAtom, autoScroll);
  const scrollableRef = React.createRef<HTMLDivElement>();
  const navigationRef: React.MutableRefObject<((id: string) => boolean) | null> = { current: null };
  const scrollControlRef: React.MutableRefObject<ThreadScrollControl | null> = { current: null };
  let props: React.ComponentProps<typeof List> = {
    rows: makeRows(),
    currentEditId: null,
    setCurrentEditId: jest.fn(),
    scrollableRef,
    navigationRef,
    scrollControlRef,
    initialMessagesReady: true,
    latestRequest: 0,
    readerIntent: { current: 0 },
    ...initial,
  };
  const tree = () => (
    <Provider store={store}>
      <div ref={scrollableRef} data-testid="scroll-fixture">
        <List {...props} />
      </div>
    </Provider>
  );
  const view = render(tree());
  const scrollable = screen.getByTestId<HTMLDivElement>('scroll-fixture');
  frames();
  return {
    ...view,
    scrollable,
    navigationRef,
    scrollControlRef,
    update(next: Partial<React.ComponentProps<typeof List>>) {
      props = { ...props, ...next };
      view.rerender(tree());
      frames();
    },
  };
}

let originalResizeObserver: typeof ResizeObserver;
let originalScrollTo: PropertyDescriptor | undefined;

beforeEach(() => {
  jest.useFakeTimers();
  localStorage.clear();
  viewportHeight = HEIGHT;
  footerHeight = FOOTER;
  applyScrollWrites = true;
  mockHostRows = makeRows();
  scrollWrites.mockClear();
  originalResizeObserver = window.ResizeObserver;
  window.ResizeObserver = BoundaryResizeObserver;
  originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value(this: HTMLElement, options: ScrollToOptions) {
      if (!isScroller(this)) throw new Error('Unexpected scroll target');
      const top = options.top;
      if (typeof top !== 'number' || !Number.isFinite(top))
        throw new Error('Invalid scroll offset');
      scrollWrites(top);
      if (!applyScrollWrites) return;
      const previous = this.scrollTop;
      this.scrollTop = Math.max(0, Math.min(top, this.scrollHeight - this.clientHeight));
      if (previous !== this.scrollTop) {
        window.setTimeout(() => this.dispatchEvent(new Event('scroll')), 0);
      }
    },
  });
  jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return isScroller(this) ? viewportHeight : 0;
  });
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return isScroller(this) ? 800 : 0;
  });
  jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
    this: HTMLElement,
  ) {
    return isScroller(this) ? HEADER + listHeight(this) + footerHeight : 0;
  });
  jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (isScroller(this)) return rect(0, viewportHeight);
    const scrollable = this.closest<HTMLElement>(
      '[data-message-scroll-anchor], [data-testid="scroll-fixture"]',
    );
    if (!scrollable) return rect(0, 0);
    if (this.dataset.testid === 'virtualized-message-list') {
      return rect(HEADER - scrollable.scrollTop, Number.parseFloat(this.style.height));
    }
    if (this.hasAttribute('data-index')) {
      const translate = /translateY\(([-\d.]+)px\)/.exec(this.style.transform);
      if (!translate) throw new Error('Expected a positioned virtual row');
      const body = this.querySelector<HTMLElement>('[data-row-height]');
      if (!body) throw new Error('Expected a measured row body');
      return rect(
        HEADER + Number(translate[1]) - scrollable.scrollTop,
        Number(body.dataset.rowHeight),
      );
    }
    return rect(0, 0);
  });
});

afterEach(() => {
  cleanup();
  jest.clearAllTimers();
  jest.restoreAllMocks();
  window.ResizeObserver = originalResizeObserver;
  BoundaryResizeObserver.instances.clear();
  if (originalScrollTo) Object.defineProperty(HTMLElement.prototype, 'scrollTo', originalScrollTo);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  jest.useRealTimers();
});

describe('List with the real TanStack virtualizer (controlled DOM geometry)', () => {
  it('requires the actual end-anchor API supplied by react-virtual 3.14.22 / virtual-core 3.19.7', () => {
    const virtualizer = new Virtualizer<HTMLDivElement, HTMLDivElement>({
      count: 0,
      getScrollElement: () => null,
      estimateSize: () => 320,
      observeElementRect,
      observeElementOffset,
      scrollToFn: elementScroll,
      anchorTo: 'end',
      followOnAppend: true,
      scrollEndThreshold: 8,
    });
    expect(jest.isMockFunction(Virtualizer)).toBe(false);
    expect(typeof virtualizer.scrollToEnd).toBe('function');
    expect(typeof virtualizer.cancelScroll).toBe('function');
    expect(virtualizer.options.anchorTo).toBe('end');
    expect(virtualizer.options.followOnAppend).toBe(true);
  });

  it('waits for initialMessagesReady false → true and lands once even with stream auto-follow off', () => {
    const view = mountList({ initialMessagesReady: false });
    expect(view.scrollable.scrollTop).toBe(0);
    view.update({ initialMessagesReady: true });
    expectEnd(view.scrollable);
    expect(screen.getByTestId('message-29')).toBeInTheDocument();
    readAt(view.scrollable, 1037);
    view.update({ rows: [...makeRows()] });
    expect(view.scrollable.scrollTop).toBe(1037);
  });

  it('preserves the keyed row DOM, measured height and intra-row offset across a prepend', () => {
    const rows = makeRows(20, 30);
    rows[4] = { ...rows[4], message: { ...rows[4].message, text: 'tall' } };
    const view = mountList({ rows });
    // Measure the tall retained row before reading partway through it.
    readAt(view.scrollable, HEADER + 4 * 320 + 73);
    const body = screen.getByTestId('message-24');
    const wrapper = body.parentElement!;
    expect(wrapper.getBoundingClientRect().height).toBe(480);
    const before = wrapper.getBoundingClientRect().top;
    const beforeScroll = view.scrollable.scrollTop;
    view.update({ rows: [...makeRows(10, 10), ...rows] });
    expect(screen.getByTestId('message-24')).toBe(body);
    expect(wrapper).toHaveAttribute('data-index', '14');
    expect(wrapper.getBoundingClientRect().top).toBeCloseTo(before, 0);
    expect(wrapper.getBoundingClientRect().height).toBe(480);
    expect(view.scrollable.scrollTop - beforeScroll).toBeCloseTo(10 * 320, 0);
  });

  it('forwards explicit toLatest and retargets an outstanding command when the end grows', () => {
    const view = mountList();
    readAt(view.scrollable, 901);
    applyScrollWrites = false;
    scrollWrites.mockClear();
    act(() => {
      view.scrollControlRef.current!.toLatest();
    });
    expect(scrollWrites).toHaveBeenCalled();
    expect(view.scrollable.scrollTop).toBe(901);
    footerHeight += 200;
    applyScrollWrites = true;
    frames();
    expectEnd(view.scrollable);
  });

  it('forwards cancel and stops an outstanding end command from reclaiming the reader offset', () => {
    const view = mountList();
    readAt(view.scrollable, 901);
    applyScrollWrites = false;
    act(() => {
      view.scrollControlRef.current!.toLatest();
    });
    const writesAtCancel = scrollWrites.mock.calls.length;
    expect(writesAtCancel).toBeGreaterThan(0);
    act(() => {
      view.scrollControlRef.current!.cancel();
    });
    footerHeight += 200;
    applyScrollWrites = true;
    frames();
    expect(view.scrollable.scrollTop).toBe(901);
    expect(scrollWrites).toHaveBeenCalledTimes(writesAtCancel);
    view.unmount();
    expect(view.scrollControlRef.current).toBeNull();
    expect(view.navigationRef.current).toBeNull();
  });

  it('lands a same-count latest-page replacement when latestRequest changes', () => {
    const view = mountList();
    readAt(view.scrollable, 901);
    view.update({ rows: makeRows(100), latestRequest: 1 });
    expectEnd(view.scrollable);
    expect(screen.getByTestId('message-129')).toBeInTheDocument();
    expect(screen.queryByTestId('message-29')).not.toBeInTheDocument();
    expect(view.navigationRef.current!('message-29')).toBe(false);
    readAt(view.scrollable, 1037);
    view.update({ rows: [...makeRows(100)], latestRequest: 1 });
    expect(view.scrollable.scrollTop).toBe(1037);
  });

  it('prunes an evicted measured key before it returns outside the mounted range', () => {
    const rows = makeRows();
    rows[4] = { ...rows[4], message: { ...rows[4].message, text: 'tall' } };
    const view = mountList({ rows });
    readAt(view.scrollable, HEADER + 4 * 320 + 73);
    expect(screen.getByTestId('message-4').parentElement!.getBoundingClientRect().height).toBe(480);
    expect(screen.getByTestId('virtualized-message-list').style.height).toBe(`${30 * 320 + 160}px`);

    view.update({ rows: makeRows(100), latestRequest: 1 });
    expect(screen.getByTestId('virtualized-message-list').style.height).toBe(`${30 * 320}px`);
    view.update({ rows: makeRows(), latestRequest: 2 });
    // The returned key is offscreen, so a stale 480px cache cannot be corrected by a new DOM measure.
    expect(screen.queryByTestId('message-4')).toBeNull();
    expect(screen.getByTestId('virtualized-message-list').style.height).toBe(`${30 * 320}px`);
    expectEnd(view.scrollable);
  });

  it('waits for a zero-height container to become measurable without consuming initial landing', () => {
    viewportHeight = 0;
    const view = mountList();
    expect(view.scrollable.scrollTop).toBe(0);
    act(() => {
      viewportHeight = HEIGHT;
      BoundaryResizeObserver.resize(view.scrollable);
    });
    frames();
    expectEnd(view.scrollable);
    expect(screen.getByTestId('message-29')).toBeInTheDocument();
  });

  it('honors reader intent recorded before readiness and still allows an explicit latest request', () => {
    const readerIntent = { current: 0 };
    const view = mountList({ initialMessagesReady: false, readerIntent });
    readAt(view.scrollable, 901);
    readerIntent.current++;
    view.update({ initialMessagesReady: true });
    expect(view.scrollable.scrollTop).toBe(901);
    view.update({ latestRequest: 1 });
    expectEnd(view.scrollable);
  });

  it('follows appended rows only at the end when stream auto-follow is enabled', () => {
    const view = mountList({}, true);
    view.update({ rows: makeRows(0, 31) });
    expectEnd(view.scrollable);
    readAt(view.scrollable, 1037);
    view.update({ rows: makeRows(0, 32) });
    expect(view.scrollable.scrollTop).toBe(1037);
  });

  it('does not follow measured row growth when auto-scroll is disabled', () => {
    const view = mountList({}, false);
    const top = view.scrollable.scrollTop;
    const rows = makeRows();
    rows[29] = { ...rows[29], message: { ...rows[29].message, text: 'tall' } };
    view.update({ rows });
    expect(view.scrollable.scrollTop).toBe(top);
  });

  it('does not reattach on resize after the reader leaves the end by sixty pixels', () => {
    const view = mountList({}, true);
    readAt(view.scrollable, view.scrollable.scrollTop - 60);
    act(() => view.scrollControlRef.current!.cancel());
    const top = view.scrollable.scrollTop;
    const rows = makeRows();
    rows[29] = { ...rows[29], message: { ...rows[29].message, text: 'tall' } };
    view.update({ rows });
    expect(view.scrollable.scrollTop).toBe(top);
    act(() => view.scrollControlRef.current!.followIfPinned());
    expect(view.scrollable.scrollTop).toBe(top);
  });

  it('does not land a delayed latest command after a reader gesture', () => {
    const readerIntent = { current: 0 };
    const view = mountList({ initialMessagesReady: false, readerIntent });
    readAt(view.scrollable, 901);
    view.update({ latestRequest: 1 });
    readerIntent.current++;
    view.update({ initialMessagesReady: true });
    expect(view.scrollable.scrollTop).toBe(901);
  });
});

describe('reader input through the actual MessagesView → List → virtualizer', () => {
  it('reattaches at the real end after downward momentum outlives the paging input window', () => {
    const store = createStore();
    store.set(autoScrollAtom, true);
    const content = () => (
      <Provider store={store}>
        <MessagesView
          messagesTree={mockHostRows.map((row) => row.message)}
          messages={mockHostRows.map((row) => row.message)}
        />
      </Provider>
    );
    const view = render(content());
    frames();
    const scrollable = view.container.querySelector<HTMLDivElement>(
      '[data-message-scroll-anchor]',
    )!;
    readAt(scrollable, 901);
    fireEvent.wheel(scrollable, { deltaY: -40 });
    fireEvent.wheel(scrollable, { deltaY: 40 });
    act(() => jest.advanceTimersByTime(300));
    readAt(scrollable, scrollable.scrollHeight - scrollable.clientHeight);
    mockHostRows = mockHostRows.map((row, index) =>
      index === mockHostRows.length - 1
        ? { ...row, message: { ...row.message, text: 'tall' } }
        : row,
    );
    view.rerender(content());
    frames();
    expectEnd(scrollable);
  });
  function mountMessages() {
    const store = createStore();
    store.set(autoScrollAtom, false);
    const messages = mockHostRows.map((row) => row.message);
    const view = render(
      <Provider store={store}>
        <MessagesView messagesTree={messages} messages={messages} />
      </Provider>,
    );
    frames();
    const scrollable = view.container.querySelector<HTMLDivElement>('[data-message-scroll-anchor]');
    if (!scrollable) throw new Error('MessagesView did not attach its scroll container');
    expectEnd(scrollable);
    readAt(scrollable, 901);
    applyScrollWrites = false;
    scrollWrites.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Latest' }));
    expect(scrollWrites).toHaveBeenCalled();
    expect(scrollable.scrollTop).toBe(901);
    return scrollable;
  }

  it.each(['wheel', 'keyboard', 'touch', 'pointer'] as const)(
    '%s input cancels a pending end command before the next animation frame',
    (input) => {
      const scrollable = mountMessages();
      if (input === 'wheel') fireEvent.wheel(scrollable, { deltaY: -80 });
      if (input === 'keyboard') fireEvent.keyDown(scrollable, { key: 'PageUp' });
      if (input === 'touch') {
        fireEvent.touchStart(scrollable, { touches: [{ clientY: 100 }] });
        fireEvent.touchMove(scrollable, { touches: [{ clientY: 150 }] });
      }
      if (input === 'pointer') {
        fireEvent.pointerDown(scrollable);
        scrollable.scrollTop = 881;
        fireEvent.scroll(scrollable);
        fireEvent.pointerUp(scrollable);
      }
      const readerOffset = scrollable.scrollTop;
      const writesAtInput = scrollWrites.mock.calls.length;
      footerHeight += 200;
      applyScrollWrites = true;
      frames();
      expect(scrollWrites).toHaveBeenCalledTimes(writesAtInput);
      expect(scrollable.scrollTop).toBe(readerOffset);
    },
  );

  it('keeps an end command active for a keyboard event originating from an input field', () => {
    const scrollable = mountMessages();
    const input = document.createElement('input');
    scrollable.append(input);
    fireEvent.keyDown(input, { key: 'PageUp' });
    footerHeight += 200;
    applyScrollWrites = true;
    frames();
    expectEnd(scrollable);
    input.remove();
  });
});
