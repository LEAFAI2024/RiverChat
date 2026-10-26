import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { Constants, QueryKeys, DEFAULT_HISTORY_CACHE_TTL_MS } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { retainMessages, PIN_RECHECK_MS, RELEASE_SETTLE_MS } from '../retention';
import { messageCursor } from '../cursor';
import 'test/encoding';

const TTL = DEFAULT_HISTORY_CACHE_TTL_MS;
/** React Query's own default `cacheTime`, which a retained history must outlive. */
const NATIVE_CACHE_TIME = 5 * 60_000;

const history = (conversationId: string): TMessage[] => [
  { messageId: `${conversationId}-1`, conversationId, text: conversationId } as TMessage,
];

const seed = (queryClient: QueryClient, conversationId: string) =>
  queryClient.setQueryData([QueryKeys.messages, conversationId], history(conversationId));

const isCached = (queryClient: QueryClient, conversationId: string) =>
  queryClient.getQueryCache().find([QueryKeys.messages, conversationId]) != null;

/** Mounts a reader the way an on-screen view does; the returned function unmounts it. */
const observe = (queryClient: QueryClient, conversationId: string): (() => void) => {
  const observer = new QueryObserver(queryClient, {
    queryKey: [QueryKeys.messages, conversationId],
    enabled: false,
  });
  return observer.subscribe(() => undefined);
};

/** Opens a conversation and leaves it, which is when its retention clock starts. */
const visit = (queryClient: QueryClient, conversationId: string) => {
  seed(queryClient, conversationId);
  observe(queryClient, conversationId)();
};

describe('retainMessages', () => {
  let queryClient: QueryClient;
  let pinned: Set<string>;
  let stop: () => void;

  beforeEach(() => {
    jest.useFakeTimers();
    queryClient = new QueryClient();
    pinned = new Set();
    stop = retainMessages(queryClient, { isPinned: (id) => pinned.has(id) });
  });

  afterEach(() => {
    stop();
    queryClient.clear();
    jest.useRealTimers();
  });

  it('releases the last conversation left once its history outlives the TTL', () => {
    visit(queryClient, 'a');

    jest.advanceTimersByTime(TTL - 1);
    expect(isCached(queryClient, 'a')).toBe(true);

    jest.advanceTimersByTime(1);
    expect(isCached(queryClient, 'a')).toBe(false);
  });

  it('keeps only the most recently left conversation across a burst of switches', () => {
    visit(queryClient, 'a');
    jest.advanceTimersByTime(10);
    visit(queryClient, 'b');
    jest.advanceTimersByTime(10);
    visit(queryClient, 'c');

    jest.advanceTimersByTime(RELEASE_SETTLE_MS);

    expect(isCached(queryClient, 'a')).toBe(false);
    expect(isCached(queryClient, 'b')).toBe(false);
    expect(isCached(queryClient, 'c')).toBe(true);
  });

  it('keeps observed, pinned and fetching histories, and placeholder or list queries', () => {
    seed(queryClient, 'on-screen');
    const unmount = observe(queryClient, 'on-screen');
    visit(queryClient, 'running');
    pinned.add('running');
    visit(queryClient, 'loading');
    queryClient.getQueryCache().find([QueryKeys.messages, 'loading'])?.setState({
      fetchStatus: 'fetching',
    });
    queryClient.setQueryData([QueryKeys.messages, Constants.NEW_CONVO], history('new'));
    queryClient.setQueryData([QueryKeys.messages, { conversationId: 'listed' }], {
      pages: [],
      pageParams: [],
    });
    visit(queryClient, 'idle');

    jest.advanceTimersByTime(TTL * 2);

    expect(isCached(queryClient, 'idle')).toBe(false);
    expect(isCached(queryClient, 'on-screen')).toBe(true);
    expect(isCached(queryClient, 'running')).toBe(true);
    expect(isCached(queryClient, 'loading')).toBe(true);
    expect(isCached(queryClient, Constants.NEW_CONVO)).toBe(true);
    expect(
      queryClient.getQueryData([QueryKeys.messages, { conversationId: 'listed' }]),
    ).toBeDefined();

    unmount();
    pinned.delete('running');
    jest.advanceTimersByTime(TTL);

    expect(isCached(queryClient, 'running')).toBe(false);
    expect(isCached(queryClient, 'on-screen')).toBe(false);
  });

  it('caps every conversation cache update and retains the active history window', () => {
    const boundedStop = retainMessages(queryClient, {
      isPinned: () => true,
      messageLimit: 3,
    });
    const rows = (ids: string[]) =>
      ids.map(
        (messageId) =>
          ({
            messageId,
            conversationId: 'bounded',
            createdAt: '2026-10-26T01:02:03.456Z',
          }) as TMessage,
      );

    queryClient.setQueryData([QueryKeys.messages, 'bounded'], rows(['1', '2', '3', '4', '5']));
    expect(
      queryClient
        .getQueryData<TMessage[]>([QueryKeys.messages, 'bounded'])
        ?.map((message) => message.messageId),
    ).toEqual(['3', '4', '5']);

    queryClient.setQueryData([QueryKeys.messagePageState, 'bounded'], { mode: 'older' });
    queryClient.setQueryData([QueryKeys.messages, 'bounded'], rows(['0', '1', '2', '3', '4']));
    expect(
      queryClient
        .getQueryData<TMessage[]>([QueryKeys.messages, 'bounded'])
        ?.map((message) => message.messageId),
    ).toEqual(['0', '1', '2']);
    boundedStop();
  });

  it('bounds a 10,000-message history to the configured conversation window', () => {
    const boundedStop = retainMessages(queryClient, {
      isPinned: () => true,
      messageLimit: 120,
    });
    const rows = Array.from({ length: 10_000 }, (_, index) => ({
      messageId: `large-${index}`,
      conversationId: 'large-history',
      text: `Synthetic message ${index}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    })) as TMessage[];

    queryClient.setQueryData([QueryKeys.messages, 'large-history'], rows);

    const retained = queryClient.getQueryData<TMessage[]>([QueryKeys.messages, 'large-history']);
    expect(retained).toHaveLength(120);
    expect(retained?.[0].messageId).toBe('large-9880');
    expect(retained?.at(-1)?.messageId).toBe('large-9999');
    boundedStop();
  });

  it.each(['latest', 'older'])(
    'does not evict an unreloadable %s boundary and retries after hydration',
    (mode) => {
      const boundedStop = retainMessages(queryClient, { isPinned: () => true, messageLimit: 3 });
      const rows = Array.from({ length: 5 }, (_, index) => ({
        messageId: `row-${index}`,
        conversationId: 'hydrating',
        createdAt: index === 2 ? undefined : '2026-10-26T01:02:03.456Z',
      })) as TMessage[];
      const cursorKey = [
        mode === 'older' ? QueryKeys.messagePageNewerCursor : QueryKeys.messagePageCursor,
        'hydrating',
      ];
      queryClient.setQueryData([QueryKeys.messagePageState, 'hydrating'], { mode });
      queryClient.setQueryData(cursorKey, 'original-boundary');
      try {
        queryClient.setQueryData([QueryKeys.messages, 'hydrating'], rows);
        expect(queryClient.getQueryData([QueryKeys.messages, 'hydrating'])).toHaveLength(5);
        expect(queryClient.getQueryData(cursorKey)).toBe('original-boundary');
        const hydrated = rows.map((row) => ({ ...row, createdAt: '2026-10-26T01:02:03.456Z' }));
        queryClient.setQueryData([QueryKeys.messages, 'hydrating'], hydrated);
        expect(queryClient.getQueryData([QueryKeys.messages, 'hydrating'])).toHaveLength(3);
        expect(queryClient.getQueryData(cursorKey)).toBe(
          messageCursor(hydrated[2], mode === 'older' ? 1 : -1),
        );
      } finally {
        boundedStop();
      }
    },
  );

  it('restarts the clock when a left conversation is opened again', () => {
    visit(queryClient, 'a');
    jest.advanceTimersByTime(TTL / 2);
    const unmount = observe(queryClient, 'a');

    jest.advanceTimersByTime(TTL);
    expect(isCached(queryClient, 'a')).toBe(true);

    unmount();
    jest.advanceTimersByTime(TTL - 1);
    expect(isCached(queryClient, 'a')).toBe(true);
    jest.advanceTimersByTime(1);
    expect(isCached(queryClient, 'a')).toBe(false);
  });

  it('waits for pending mutations, whose callbacks write into these caches', async () => {
    let settle: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const mutation = queryClient.getMutationCache().build(queryClient, {
      mutationFn: () => gate,
    });
    const pending = mutation.execute();
    visit(queryClient, 'a');
    visit(queryClient, 'b');

    jest.advanceTimersByTime(TTL * 2);
    expect(isCached(queryClient, 'a')).toBe(true);
    expect(isCached(queryClient, 'b')).toBe(true);

    settle();
    await pending;
    jest.advanceTimersByTime(RELEASE_SETTLE_MS);

    expect(isCached(queryClient, 'a')).toBe(false);
    expect(isCached(queryClient, 'b')).toBe(false);
  });

  it('owns collection, so a pinned history outlives the native cacheTime', () => {
    stop();
    queryClient.clear();
    seed(queryClient, 'mounted-first');
    const unmount = observe(queryClient, 'mounted-first');
    visit(queryClient, 'left-first');
    stop = retainMessages(queryClient, { isPinned: (id) => pinned.has(id) });
    pinned.add('mounted-first').add('left-first').add('running');
    unmount();
    visit(queryClient, 'running');

    jest.advanceTimersByTime(NATIVE_CACHE_TIME * 2);

    expect(isCached(queryClient, 'mounted-first')).toBe(true);
    expect(isCached(queryClient, 'left-first')).toBe(true);
    expect(isCached(queryClient, 'running')).toBe(true);
  });

  it('releases a history seeded without ever being observed', () => {
    seed(queryClient, 'forked');

    jest.advanceTimersByTime(TTL);
    expect(isCached(queryClient, 'forked')).toBe(true);
    jest.advanceTimersByTime(RELEASE_SETTLE_MS);
    expect(isCached(queryClient, 'forked')).toBe(false);
  });

  it('applies the configured grace and recent count', () => {
    stop();
    stop = retainMessages(queryClient, { isPinned: () => false, recent: 2, ttlMs: 10_000 });
    visit(queryClient, 'a');
    jest.advanceTimersByTime(10);
    visit(queryClient, 'b');
    jest.advanceTimersByTime(10);
    visit(queryClient, 'c');

    jest.advanceTimersByTime(RELEASE_SETTLE_MS);
    expect(isCached(queryClient, 'a')).toBe(false);
    expect(isCached(queryClient, 'b')).toBe(true);
    expect(isCached(queryClient, 'c')).toBe(true);

    jest.advanceTimersByTime(10_000);
    expect(isCached(queryClient, 'b')).toBe(false);
    expect(isCached(queryClient, 'c')).toBe(false);
  });

  it('rechecks a pinned history soon after its pin clears, whatever the TTL', () => {
    stop();
    stop = retainMessages(queryClient, {
      isPinned: (id) => pinned.has(id),
      recent: 0,
      ttlMs: 60 * 60_000,
    });
    pinned.add('running');
    visit(queryClient, 'running');
    jest.advanceTimersByTime(RELEASE_SETTLE_MS);
    expect(isCached(queryClient, 'running')).toBe(true);

    pinned.delete('running');
    jest.advanceTimersByTime(PIN_RECHECK_MS);

    expect(isCached(queryClient, 'running')).toBe(false);
  });

  it('keeps exempt histories without polling them', () => {
    stop();
    stop = retainMessages(queryClient, {
      isPinned: () => false,
      isExempt: (id) => id === 'assistant',
      recent: 0,
    });
    visit(queryClient, 'assistant');

    jest.advanceTimersByTime(RELEASE_SETTLE_MS);

    expect(isCached(queryClient, 'assistant')).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('leaves a fetching history alone at startup instead of re-arming it', async () => {
    stop();
    queryClient.clear();
    let signal: AbortSignal | undefined;
    const pending = queryClient.fetchQuery([QueryKeys.messages, 'sharing'], (context) => {
      signal = context.signal;
      return new Promise<TMessage[]>(() => undefined);
    });
    stop = retainMessages(queryClient, { isPinned: () => false });

    expect(signal?.aborted).toBe(false);
    expect(queryClient.getQueryState([QueryKeys.messages, 'sharing'])?.fetchStatus).toBe(
      'fetching',
    );
    void pending.catch(() => undefined);
  });

  it('releases the full tool-call parts fetched for a conversation along with its history', () => {
    const part = (conversationId: string, index: number) => [
      QueryKeys.toolCallPart,
      conversationId,
      `${conversationId}-1`,
      index,
      'call',
      '',
      '',
      'rev',
    ];
    const isPartCached = (key: unknown[]) => queryClient.getQueryCache().find(key) != null;
    visit(queryClient, 'a');
    queryClient.setQueryData(part('a', 1), { tool_call: { output: 'full' } });
    queryClient.setQueryData(part('b', 1), { tool_call: { output: 'other conversation' } });
    seed(queryClient, 'b');
    const stillOpen = observe(queryClient, 'b');

    jest.advanceTimersByTime(TTL);
    expect(isCached(queryClient, 'a')).toBe(false);
    expect(isPartCached(part('a', 1))).toBe(false);
    expect(isPartCached(part('b', 1))).toBe(true);

    queryClient.setQueryData(part('b', 2), { tool_call: { output: 'cleared' } });
    queryClient.removeQueries([QueryKeys.messages, 'b'], { exact: true });
    expect(isPartCached(part('b', 2))).toBe(false);
    stillOpen();
  });

  it('restores the messages query defaults on cleanup', () => {
    expect(queryClient.getQueryDefaults([QueryKeys.messages])?.cacheTime).toBe(Infinity);
    stop();
    expect(queryClient.getQueryDefaults([QueryKeys.messages])?.cacheTime).toBeUndefined();
  });

  it('releases nothing after cleanup', () => {
    visit(queryClient, 'a');
    visit(queryClient, 'b');
    stop();

    jest.advanceTimersByTime(TTL * 2);

    expect(isCached(queryClient, 'a')).toBe(true);
    expect(isCached(queryClient, 'b')).toBe(true);
  });
});
