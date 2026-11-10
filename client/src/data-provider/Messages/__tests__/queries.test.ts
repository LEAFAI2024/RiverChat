import { createElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Constants, QueryKeys, dataService } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import {
  getStableMessages,
  fetchRecentConversationMessages,
  mergeRecentMessagePage,
  shouldPreserveMessagesOnNotFound,
  useGetMessagesByConvoId,
  useOlderMessages,
} from '../queries';
import { clearMessagesCache, logger } from '~/utils';
import { retainMessages } from '../retention';
import 'test/encoding';

jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      getMessagesByConvoId: jest.fn(),
      listMessages: jest.fn(),
    },
  };
});

jest.mock('~/utils', () => {
  const actual = jest.requireActual('~/utils');
  return {
    ...actual,
    logger: {
      ...actual.logger,
      warn: jest.fn(),
    },
  };
});

const message = (overrides: Partial<TMessage>): TMessage =>
  ({
    messageId: 'message-id',
    conversationId: 'convo-id',
    parentMessageId: '00000000-0000-0000-0000-000000000000',
    text: '',
    sender: 'User',
    isCreatedByUser: true,
    createdAt: '2026-05-21T12:00:00.000Z',
    updatedAt: '2026-05-21T12:00:00.000Z',
    ...overrides,
  }) as TMessage;

const mockListMessages = jest.mocked(dataService.listMessages);
const page = (
  messages: TMessage[],
  nextCursor: string | null = null,
  oppositeCursor: string | null = null,
) => ({
  messages: [...messages].reverse(),
  nextCursor,
  oppositeCursor,
});

function createWrapper(queryClient: QueryClient, initialEntry: string) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(MemoryRouter, { initialEntries: [initialEntry] }, children),
    );
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  jest.clearAllMocks();
});

describe('getStableMessages', () => {
  it('keeps cache when an empty result races with unhydrated stream messages', () => {
    const currentMessages = [
      message({ messageId: 'persisted-1' }),
      message({ messageId: 'user-2', createdAt: undefined, updatedAt: undefined }),
      message({
        messageId: 'user-2_',
        parentMessageId: 'user-2',
        isCreatedByUser: false,
        createdAt: undefined,
        updatedAt: undefined,
      }),
    ];

    const result = getStableMessages({
      pathname: '/c/convo-id',
      result: [],
      currentMessages,
      isStreaming: true,
    });

    expect(result).toBe(currentMessages);
  });

  it('keeps cache when a prefix result races with a pending assistant tail', () => {
    const currentMessages = [
      message({ messageId: 'persisted-1' }),
      message({ messageId: 'user-2', createdAt: undefined, updatedAt: undefined }),
      message({
        messageId: 'user-2_',
        parentMessageId: 'user-2',
        isCreatedByUser: false,
        createdAt: undefined,
        updatedAt: undefined,
      }),
    ];

    const result = getStableMessages({
      pathname: '/c/convo-id',
      result: [currentMessages[0]],
      currentMessages,
      isStreaming: true,
    });

    expect(result).toBe(currentMessages);
  });

  it('accepts a shorter result when the app is not streaming', () => {
    const currentMessages = [
      message({ messageId: 'persisted-1' }),
      message({
        messageId: 'user-2_',
        parentMessageId: 'user-2',
        isCreatedByUser: false,
        createdAt: undefined,
        updatedAt: undefined,
      }),
    ];
    const serverMessages = [currentMessages[0]];

    const result = getStableMessages({
      pathname: '/c/convo-id',
      result: serverMessages,
      currentMessages,
      isStreaming: false,
    });

    expect(result).toBe(serverMessages);
  });

  it('accepts a shorter result when an unhydrated message is not the assistant tail', () => {
    const currentMessages = [
      message({ messageId: 'persisted-1' }),
      message({ messageId: 'old-unhydrated', createdAt: undefined, updatedAt: undefined }),
      message({ messageId: 'persisted-3' }),
    ];
    const serverMessages = [currentMessages[0]];

    const result = getStableMessages({
      pathname: '/c/convo-id',
      result: serverMessages,
      currentMessages,
      isStreaming: true,
    });

    expect(result).toBe(serverMessages);
  });

  it('accepts a shorter result when the server result is not a prefix of cache', () => {
    const currentMessages = [
      message({ messageId: 'persisted-1' }),
      message({ messageId: 'persisted-2' }),
      message({
        messageId: 'persisted-2_',
        parentMessageId: 'persisted-2',
        isCreatedByUser: false,
        createdAt: undefined,
        updatedAt: undefined,
      }),
    ];
    const serverMessages = [message({ messageId: 'different-1' })];

    const result = getStableMessages({
      pathname: '/c/convo-id',
      result: serverMessages,
      currentMessages,
      isStreaming: true,
    });

    expect(result).toBe(serverMessages);
  });

  it('accepts a shorter result when an unhydrated assistant tail has no parent turn', () => {
    const currentMessages = [
      message({ messageId: 'persisted-1' }),
      message({
        messageId: 'orphaned-response_',
        isCreatedByUser: false,
        createdAt: undefined,
        updatedAt: undefined,
      }),
    ];
    const serverMessages = [currentMessages[0]];

    const result = getStableMessages({
      pathname: '/c/convo-id',
      result: serverMessages,
      currentMessages,
      isStreaming: true,
    });

    expect(result).toBe(serverMessages);
  });

  it('accepts fewer persisted messages when the cache is fully hydrated', () => {
    const currentMessages = [
      message({ messageId: 'persisted-1' }),
      message({ messageId: 'persisted-2' }),
      message({ messageId: 'persisted-3' }),
    ];
    const serverMessages = [currentMessages[0], currentMessages[1]];

    const result = getStableMessages({
      pathname: '/c/convo-id',
      result: serverMessages,
      currentMessages,
      isStreaming: true,
    });

    expect(result).toBe(serverMessages);
  });

  it('does not preserve cache on the new conversation route', () => {
    const currentMessages = [message({ messageId: 'user-1', createdAt: undefined })];

    const result = getStableMessages({
      pathname: '/c/new',
      result: [],
      currentMessages,
      isStreaming: true,
    });

    expect(result).toEqual([]);
  });
});

describe('mergeRecentMessagePage', () => {
  it('keeps messages before a moving latest boundary instead of treating them as deleted', () => {
    const sequence = Array.from({ length: 122 }, (_, index) =>
      message({ messageId: `message-${index + 1}` }),
    );
    const result = mergeRecentMessagePage(sequence.slice(82), sequence.slice(0, 120), true);
    expect(result.messages.map((row) => row.messageId)).toEqual(
      sequence.map((row) => row.messageId),
    );
    expect(result.keptOlder).toBe(true);
  });

  it('keeps already loaded older rows and replaces overlapping reply content', () => {
    const result = mergeRecentMessagePage(
      [message({ messageId: 'recent', text: 'updated' })],
      [message({ messageId: 'old' }), message({ messageId: 'recent', text: 'stale' })],
      true,
    );
    expect(result.keptOlder).toBe(true);
    expect(result.messages.map((item) => item.messageId)).toEqual(['old', 'recent']);
    expect(result.messages[1].text).toBe('updated');
  });

  it('does not restore absent rows when the server returns the complete conversation', () => {
    const result = mergeRecentMessagePage(
      [message({ messageId: 'A' }), message({ messageId: 'B' })],
      [
        message({ messageId: 'older' }),
        message({ messageId: 'deleted' }),
        message({ messageId: 'A' }),
        message({ messageId: 'B' }),
      ],
      false,
    );
    expect(result.messages.map((item) => item.messageId)).toEqual(['A', 'B']);
    expect(result.keptOlder).toBe(false);
  });

  it('does not restore a deleted row inside the returned page boundary', () => {
    const result = mergeRecentMessagePage(
      [message({ messageId: 'A' }), message({ messageId: 'B' })],
      [
        message({ messageId: 'older' }),
        message({ messageId: 'A' }),
        message({ messageId: 'deleted' }),
        message({ messageId: 'B' }),
      ],
      true,
    );
    expect(result.messages.map((item) => item.messageId)).toEqual(['older', 'A', 'B']);
  });
});

describe('shouldPreserveMessagesOnNotFound', () => {
  it('keeps cache when a transient 404 races with a pending assistant tail', () => {
    const currentMessages = [
      message({ messageId: 'persisted-1' }),
      message({ messageId: 'user-2' }),
      message({
        messageId: 'user-2_',
        parentMessageId: 'user-2',
        isCreatedByUser: false,
        createdAt: undefined,
        updatedAt: undefined,
      }),
    ];

    expect(
      shouldPreserveMessagesOnNotFound({
        pathname: '/c/convo-id',
        currentMessages,
        isStreaming: true,
      }),
    ).toBe(true);
  });

  it('does not preserve cache when no stream or active job is live', () => {
    const currentMessages = [
      message({ messageId: 'persisted-1' }),
      message({ messageId: 'user-2' }),
      message({
        messageId: 'user-2_',
        parentMessageId: 'user-2',
        isCreatedByUser: false,
        createdAt: undefined,
        updatedAt: undefined,
      }),
    ];

    expect(
      shouldPreserveMessagesOnNotFound({
        pathname: '/c/convo-id',
        currentMessages,
        isStreaming: false,
      }),
    ).toBe(false);
  });

  it('does not preserve cache on the new conversation route', () => {
    const currentMessages = [
      message({ messageId: 'user-1' }),
      message({
        messageId: 'user-1_',
        parentMessageId: 'user-1',
        isCreatedByUser: false,
        createdAt: undefined,
        updatedAt: undefined,
      }),
    ];

    expect(
      shouldPreserveMessagesOnNotFound({
        pathname: '/c/new',
        currentMessages,
        isStreaming: true,
      }),
    ).toBe(false);
  });

  it('does not preserve cache when there is no pending assistant tail', () => {
    const currentMessages = [message({ messageId: 'persisted-1' })];

    expect(
      shouldPreserveMessagesOnNotFound({
        pathname: '/c/convo-id',
        currentMessages,
        isStreaming: true,
      }),
    ).toBe(false);
  });
});

describe('useGetMessagesByConvoId', () => {
  it.each(['older', 'newer'] as const)(
    'keeps the %s reading window when a latest-page background refetch completes',
    async (mode) => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const cached = [message({ messageId: 'history-1' }), message({ messageId: 'history-2' })];
      queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
      queryClient.setQueryData([QueryKeys.messagePageState, 'convo-id'], { mode });
      queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'older-boundary');
      queryClient.setQueryData([QueryKeys.messagePageNewerCursor, 'convo-id'], 'newer-boundary');
      queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['latest-before']);
      mockListMessages.mockResolvedValue(page([message({ messageId: 'latest-after' })]));
      const { result, unmount } = renderHook(
        () => useGetMessagesByConvoId('convo-id', { enabled: false }),
        { wrapper: createWrapper(queryClient, '/c/convo-id') },
      );

      try {
        await act(async () => {
          await result.current.refetch();
        });
        expect(result.current.data).toEqual(cached);
        expect(queryClient.getQueryData([QueryKeys.messagePageState, 'convo-id'])).toEqual({
          mode,
        });
        expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe(
          'older-boundary',
        );
        expect(queryClient.getQueryData([QueryKeys.messagePageNewerCursor, 'convo-id'])).toBe(
          'newer-boundary',
        );
        expect(queryClient.getQueryData([QueryKeys.messageRecentIds, 'convo-id'])).toEqual([
          'latest-before',
        ]);
      } finally {
        unmount();
        queryClient.clear();
      }
    },
  );

  it('loads only the newest page and records the older cursor after a fresh session', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const newest = [message({ messageId: 'older' }), message({ messageId: 'newest' })];
    mockListMessages.mockResolvedValue(page(newest, 'cursor-1'));

    const { result, unmount } = renderHook(() => useGetMessagesByConvoId('convo-id'), {
      wrapper: createWrapper(queryClient, '/c/convo-id'),
    });

    await waitFor(() => expect(result.current.data).toEqual(newest));
    expect(mockListMessages).toHaveBeenCalledWith(
      { conversationId: 'convo-id', pageSize: 40 },
      { toolPreviews: true },
    );
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe('cursor-1');
    expect(queryClient.getQueryData([QueryKeys.messageRecentIds, 'convo-id'])).toEqual([
      'older',
      'newest',
    ]);
    unmount();
  });

  it('retains loaded older messages and their cursor after a fresh reply refetch', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = [message({ messageId: 'old' }), message({ messageId: 'recent' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'older-cursor');
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['recent']);
    mockListMessages.mockResolvedValue(
      page([message({ messageId: 'recent', text: 'updated' })], 'new-cursor'),
    );

    const { result, unmount } = renderHook(
      () => useGetMessagesByConvoId('convo-id', { enabled: false }),
      { wrapper: createWrapper(queryClient, '/c/convo-id') },
    );
    let refetchData: TMessage[] | undefined;
    await act(async () => {
      refetchData = (await result.current.refetch()).data;
    });

    expect(mockListMessages).toHaveBeenCalledWith(
      { conversationId: 'convo-id', pageSize: 40 },
      { toolPreviews: true },
    );
    expect(refetchData?.[1].text).toBe('updated');
    expect(refetchData?.map((item) => item.messageId)).toEqual(['old', 'recent']);
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe(
      'older-cursor',
    );
    unmount();
  });

  it('keeps the recent-page boundary past cache expiry while the chat remains open', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = [message({ messageId: 'old' }), message({ messageId: 'recent' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['recent']);
    mockListMessages.mockResolvedValue(page([message({ messageId: 'recent' })], 'new-cursor'));

    const { result, unmount } = renderHook(
      () => useGetMessagesByConvoId('convo-id', { enabled: false }),
      { wrapper: createWrapper(queryClient, '/c/convo-id') },
    );
    try {
      jest.useFakeTimers();
      act(() => jest.advanceTimersByTime(5 * 60 * 1000 + 1));
    } finally {
      jest.useRealTimers();
    }

    expect(queryClient.getQueryData([QueryKeys.messageRecentIds, 'convo-id'])).toEqual(['recent']);
    await act(async () => {
      await result.current.refetch();
    });
    expect(result.current.data?.map((item) => item.messageId)).toEqual(['old', 'recent']);
    unmount();
  });

  it('observes optimistic new-chat messages without requesting them from the API', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const optimisticMessages = [message({ conversationId: Constants.NEW_CONVO as string })];

    const { result, unmount } = renderHook(() => useGetMessagesByConvoId(Constants.NEW_CONVO), {
      wrapper: createWrapper(queryClient, '/c/new'),
    });

    await waitFor(() => {
      expect(result.current.data).toEqual([]);
    });
    expect(mockListMessages).not.toHaveBeenCalled();

    act(() => {
      queryClient.setQueryData([QueryKeys.messages, Constants.NEW_CONVO], optimisticMessages);
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(optimisticMessages);
    });

    await act(async () => {
      await result.current.refetch();
    });
    expect(result.current.data).toEqual(optimisticMessages);
    expect(mockListMessages).not.toHaveBeenCalled();

    unmount();
  });

  it('loads server history after a cleared empty cache is removed', async () => {
    const conversationId = 'convo-id';
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const serverMessages = [message({ messageId: 'persisted-1' })];
    mockListMessages.mockResolvedValue(page(serverMessages));
    queryClient.setQueryData([QueryKeys.messages, conversationId], []);

    clearMessagesCache(queryClient, conversationId);
    expect(queryClient.getQueryData([QueryKeys.messages, conversationId])).toBeUndefined();

    const { result, unmount } = renderHook(() => useGetMessagesByConvoId(conversationId), {
      wrapper: createWrapper(queryClient, `/c/${conversationId}`),
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(serverMessages);
    });
    expect(mockListMessages).toHaveBeenCalledTimes(1);
    expect(mockListMessages).toHaveBeenCalledWith(
      { conversationId, pageSize: 40 },
      { toolPreviews: true },
    );

    unmount();
  });

  it('does not discard server history when an empty cache changes during the initial request', async () => {
    const conversationId = 'convo-id';
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const request = deferred<ReturnType<typeof page>>();
    const serverMessages = [message({ messageId: 'persisted-1' })];
    const interveningMessages = [
      message({ messageId: 'intervening-user', createdAt: undefined, updatedAt: undefined }),
    ];
    mockListMessages.mockReturnValue(request.promise);

    const { result, unmount } = renderHook(() => useGetMessagesByConvoId(conversationId), {
      wrapper: createWrapper(queryClient, `/c/${conversationId}`),
    });

    await waitFor(() => {
      expect(mockListMessages).toHaveBeenCalledWith(
        { conversationId, pageSize: 40 },
        { toolPreviews: true },
      );
    });

    act(() => {
      queryClient.setQueryData([QueryKeys.messages, conversationId], interveningMessages);
    });

    await act(async () => {
      request.resolve(page(serverMessages));
      await request.promise;
    });

    await waitFor(() => {
      expect(result.current.data).toEqual(serverMessages);
    });
    expect(queryClient.getQueryData([QueryKeys.messages, conversationId])).toEqual(serverMessages);

    unmount();
  });

  it('keeps a concurrent cache write during a warm refetch', async () => {
    const conversationId = 'convo-id';
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const request = deferred<ReturnType<typeof page>>();
    const cachedMessages = [message({ messageId: 'persisted-1' })];
    const staleServerMessages = [message({ messageId: 'persisted-1', text: 'stale' })];
    const concurrentMessages = [
      ...cachedMessages,
      message({ messageId: 'new-user', createdAt: undefined, updatedAt: undefined }),
    ];
    queryClient.setQueryData([QueryKeys.messages, conversationId], cachedMessages);
    mockListMessages.mockReturnValue(request.promise);

    const { result, unmount } = renderHook(
      () => useGetMessagesByConvoId(conversationId, { enabled: false }),
      { wrapper: createWrapper(queryClient, `/c/${conversationId}`) },
    );

    const refetchPromise = result.current.refetch();

    await waitFor(() => {
      expect(mockListMessages).toHaveBeenCalledWith(
        { conversationId, pageSize: 40 },
        { toolPreviews: true },
      );
    });

    act(() => {
      queryClient.setQueryData([QueryKeys.messages, conversationId], concurrentMessages);
    });

    let refetchData: TMessage[] | undefined;
    await act(async () => {
      request.resolve(page(staleServerMessages));
      refetchData = (await refetchPromise).data;
    });

    expect(refetchData).toEqual(concurrentMessages);
    expect(queryClient.getQueryData([QueryKeys.messages, conversationId])).toEqual(
      concurrentMessages,
    );

    unmount();
  });

  it('applies fresh server data when a warm cache is unchanged during refetch', async () => {
    const conversationId = 'convo-id';
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const cachedMessages = [message({ messageId: 'persisted-1', text: 'cached' })];
    const freshServerMessages = [message({ messageId: 'persisted-1', text: 'fresh' })];
    queryClient.setQueryData([QueryKeys.messages, conversationId], cachedMessages);
    mockListMessages.mockResolvedValue(page(freshServerMessages));

    const { result, unmount } = renderHook(
      () => useGetMessagesByConvoId(conversationId, { enabled: false }),
      { wrapper: createWrapper(queryClient, `/c/${conversationId}`) },
    );

    let refetchData: TMessage[] | undefined;
    await act(async () => {
      refetchData = (await result.current.refetch()).data;
    });

    expect(refetchData).toEqual(freshServerMessages);
    expect(queryClient.getQueryData([QueryKeys.messages, conversationId])).toEqual(
      freshServerMessages,
    );

    unmount();
  });

  it('keeps a concurrent warm cache write when the refetch fails', async () => {
    const conversationId = 'convo-id';
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const request = deferred<ReturnType<typeof page>>();
    const cachedMessages = [message({ messageId: 'persisted-1' })];
    const concurrentMessages = [
      ...cachedMessages,
      message({ messageId: 'new-user', createdAt: undefined, updatedAt: undefined }),
    ];
    queryClient.setQueryData([QueryKeys.messages, conversationId], cachedMessages);
    mockListMessages.mockReturnValue(request.promise);

    const { result, unmount } = renderHook(
      () => useGetMessagesByConvoId(conversationId, { enabled: false }),
      { wrapper: createWrapper(queryClient, `/c/${conversationId}`) },
    );

    const refetchPromise = result.current.refetch();

    await waitFor(() => {
      expect(mockListMessages).toHaveBeenCalledWith(
        { conversationId, pageSize: 40 },
        { toolPreviews: true },
      );
    });

    act(() => {
      queryClient.setQueryData([QueryKeys.messages, conversationId], concurrentMessages);
      request.reject({ status: 500 });
    });

    let refetchData: TMessage[] | undefined;
    await act(async () => {
      refetchData = (await refetchPromise).data;
    });

    expect(refetchData).toEqual(concurrentMessages);
    expect(queryClient.getQueryData([QueryKeys.messages, conversationId])).toEqual(
      concurrentMessages,
    );
    expect(result.current.isError).toBe(false);

    unmount();
  });

  it('keeps cache during submitting cleanup when active job cache still marks the stream active', async () => {
    const conversationId = 'convo-id';
    const currentMessages = [
      message({ messageId: 'persisted-1' }),
      message({ messageId: 'user-2', createdAt: undefined, updatedAt: undefined }),
      message({
        messageId: 'user-2_',
        parentMessageId: 'user-2',
        isCreatedByUser: false,
        createdAt: undefined,
        updatedAt: undefined,
      }),
    ];
    const serverMessages = [currentMessages[0]];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData([QueryKeys.messages, conversationId], currentMessages);
    queryClient.setQueryData([QueryKeys.activeJobs], { activeJobIds: [conversationId] });

    mockListMessages.mockResolvedValue(page(serverMessages));

    const { result, unmount } = renderHook(
      () => useGetMessagesByConvoId(conversationId, undefined, { isStreaming: false }),
      { wrapper: createWrapper(queryClient, `/c/${conversationId}`) },
    );

    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() => {
      expect(result.current.data).toBe(currentMessages);
    });
    expect(mockListMessages).toHaveBeenCalledWith(
      { conversationId, pageSize: 40 },
      { toolPreviews: true },
    );
    expect(queryClient.getQueryData([QueryKeys.messages, conversationId])).toBe(currentMessages);

    unmount();
  });

  it('keeps cache when a transient 404 races with a regenerated pending assistant tail', async () => {
    const conversationId = 'convo-id';
    const currentMessages = [
      message({ messageId: 'persisted-1' }),
      message({
        messageId: 'user-2',
        parentMessageId: 'persisted-1',
      }),
      message({
        messageId: 'user-2_',
        parentMessageId: 'user-2',
        isCreatedByUser: false,
        createdAt: undefined,
        updatedAt: undefined,
      }),
    ];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData([QueryKeys.messages, conversationId], currentMessages);

    mockListMessages.mockRejectedValueOnce({ status: 404 });

    const { result, unmount } = renderHook(
      () => useGetMessagesByConvoId(conversationId, { enabled: false }, { isStreaming: true }),
      { wrapper: createWrapper(queryClient, `/c/${conversationId}`) },
    );

    await act(async () => {
      await result.current.refetch();
    });

    await waitFor(() => {
      expect(result.current.data).toBe(currentMessages);
    });
    expect(mockListMessages).toHaveBeenCalledWith(
      { conversationId, pageSize: 40 },
      { toolPreviews: true },
    );
    expect(queryClient.getQueryData([QueryKeys.messages, conversationId])).toBe(currentMessages);
    expect(logger.warn).toHaveBeenCalledWith(
      'messages',
      expect.stringContaining('returned 404 while cache has a pending assistant tail'),
      currentMessages,
    );

    unmount();
  });
});

describe('useOlderMessages', () => {
  it.each([120, 123])(
    'resumes from the retained edge when reversing a %s-message cache window',
    async (limit) => {
      const records = Array.from({ length: 300 }, (_, index) => {
        const createdAt = new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString();
        return {
          ...message({ messageId: `message-${String(index + 1).padStart(3, '0')}` }),
          createdAt,
          updatedAt: createdAt,
        };
      });
      const cursorFor = (row: TMessage, order: 1 | -1) =>
        `v1.${Buffer.from(
          JSON.stringify({ field: 'createdAt', order, value: row.createdAt, id: row.messageId }),
        ).toString('base64url')}`;
      mockListMessages.mockImplementation(async (params) => {
        if (!params || !params.cursor?.startsWith('v1.') || params.pageSize == null) {
          throw new Error('Expected cursor paging parameters');
        }
        const { cursor, sortDirection, pageSize } = params;
        const boundary: { field: string; order: number; value: string; id: string } = JSON.parse(
          Buffer.from(cursor.slice(3), 'base64url').toString('utf8'),
        );
        const order = sortDirection === 'asc' ? 1 : -1;
        expect(boundary.field).toBe('createdAt');
        expect(boundary.order).toBe(order);
        const eligible = records.filter((row) => {
          const delta = new Date(row.createdAt).getTime() - new Date(boundary.value).getTime();
          if (delta !== 0) return order * delta > 0;
          if (row.messageId === boundary.id) return false;
          return order * (row.messageId < boundary.id ? -1 : 1) > 0;
        });
        if (order === -1) eligible.reverse();
        const messages = eligible.slice(0, pageSize);
        return {
          messages,
          nextCursor:
            eligible.length > messages.length
              ? cursorFor(messages[messages.length - 1], order)
              : null,
          oppositeCursor: messages.length ? cursorFor(messages[0], order === 1 ? -1 : 1) : null,
        };
      });
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      queryClient.setQueryData([QueryKeys.messages, 'convo-id'], records.slice(120, 240));
      queryClient.setQueryData([QueryKeys.messagePageState, 'convo-id'], { mode: 'older' });
      queryClient.setQueryData(
        [QueryKeys.messagePageCursor, 'convo-id'],
        cursorFor(records[120], -1),
      );
      queryClient.setQueryData(
        [QueryKeys.messagePageNewerCursor, 'convo-id'],
        cursorFor(records[239], 1),
      );
      const stop = retainMessages(queryClient, { messageLimit: limit, isPinned: () => true });
      const ids = () =>
        queryClient
          .getQueryData<TMessage[]>([QueryKeys.messages, 'convo-id'])
          ?.map((row) => row.messageId);
      let unmount: (() => void) | undefined;
      try {
        const hook = renderHook(() => useOlderMessages('convo-id'), {
          wrapper: createWrapper(queryClient, '/c/convo-id'),
        });
        const { result } = hook;
        unmount = hook.unmount;
        act(() => expect(result.current.loadOlder()).toBe(true));
        await waitFor(() => {
          expect(result.current.completedOlderRequest).toBe(1);
          expect(result.current.isLoadingOlder).toBe(false);
        });
        expect(result.current.loadOlderError).toBe(false);
        expect(ids()).toEqual(records.slice(100, 100 + limit).map((row) => row.messageId));
        expect(queryClient.getQueryData([QueryKeys.messagePageNewerCursor, 'convo-id'])).toBe(
          cursorFor(records[99 + limit], 1),
        );
        act(() => expect(result.current.loadNewer()).toBe(true));
        await waitFor(() => {
          expect(result.current.completedNewerRequest).toBe(1);
          expect(result.current.isLoadingNewer).toBe(false);
        });
        expect(result.current.loadNewerError).toBe(false);
        expect(ids()).toEqual(records.slice(120, 120 + limit).map((row) => row.messageId));
        expect(mockListMessages).toHaveBeenCalledTimes(2);
        act(() => expect(result.current.loadNewer()).toBe(true));
        await waitFor(() => {
          expect(result.current.completedNewerRequest).toBe(2);
          expect(result.current.isLoadingNewer).toBe(false);
        });
        expect(result.current.loadNewerError).toBe(false);
        expect(ids()).toEqual(records.slice(140, 140 + limit).map((row) => row.messageId));
        expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe(
          cursorFor(records[140], -1),
        );
        act(() => expect(result.current.loadOlder()).toBe(true));
        await waitFor(() => {
          expect(result.current.completedOlderRequest).toBe(2);
          expect(result.current.isLoadingOlder).toBe(false);
        });
        expect(result.current.loadOlderError).toBe(false);
        expect(ids()).toEqual(records.slice(120, 120 + limit).map((row) => row.messageId));
        expect(mockListMessages).toHaveBeenCalledTimes(4);
      } finally {
        unmount?.();
        stop();
        queryClient.clear();
        mockListMessages.mockReset();
      }
    },
  );

  it('preserves the unchanged reverse boundary and resumes latest updates at the end', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const recent = [message({ messageId: 'm3' }), message({ messageId: 'm4' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], recent);
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['m3', 'm4']);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'older-cursor');
    queryClient.setQueryData([QueryKeys.messagePageNewerCursor, 'convo-id'], 'newer-cursor');
    mockListMessages
      .mockResolvedValueOnce(
        page([message({ messageId: 'm1' }), message({ messageId: 'm2' })], null, 'inside-window'),
      )
      .mockResolvedValueOnce(
        page([message({ messageId: 'm6' }), message({ messageId: 'm5' })], 'newer-cursor-2'),
      )
      .mockResolvedValueOnce(
        page([message({ messageId: 'm8' }), message({ messageId: 'm7' })], null),
      );
    const { result, unmount } = renderHook(
      () => ({
        ...useOlderMessages('convo-id'),
        latest: useGetMessagesByConvoId('convo-id', { enabled: false }),
      }),
      { wrapper: createWrapper(queryClient, '/c/convo-id') },
    );
    try {
      act(() => expect(result.current.loadOlder()).toBe(true));
      await waitFor(() => {
        expect(result.current.completedOlderRequest).toBe(1);
        expect(result.current.isLoadingOlder).toBe(false);
      });
      expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toEqual([
        expect.objectContaining({ messageId: 'm1' }),
        expect.objectContaining({ messageId: 'm2' }),
        expect.objectContaining({ messageId: 'm3' }),
        expect.objectContaining({ messageId: 'm4' }),
      ]);

      act(() => expect(result.current.loadNewer()).toBe(true));
      await waitFor(() => {
        expect(result.current.completedNewerRequest).toBe(1);
        expect(result.current.isLoadingNewer).toBe(false);
      });
      expect(mockListMessages).toHaveBeenLastCalledWith(
        { conversationId: 'convo-id', pageSize: 20, cursor: 'newer-cursor', sortDirection: 'asc' },
        { toolPreviews: true },
      );
      expect(
        queryClient
          .getQueryData<TMessage[]>([QueryKeys.messages, 'convo-id'])
          ?.map((item) => item.messageId),
      ).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
      act(() => expect(result.current.loadNewer()).toBe(true));
      await waitFor(() => {
        expect(result.current.completedNewerRequest).toBe(2);
        expect(result.current.isLoadingNewer).toBe(false);
        expect(result.current.hasNewer).toBe(false);
      });
      expect(
        queryClient
          .getQueryData<TMessage[]>([QueryKeys.messages, 'convo-id'])
          ?.map((item) => item.messageId),
      ).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']);
      expect(queryClient.getQueryData([QueryKeys.messagePageState, 'convo-id'])).toEqual({
        mode: 'latest',
      });
      const refreshed = Array.from({ length: 9 }, (_, index) =>
        message({ messageId: `m${index + 1}` }),
      );
      mockListMessages.mockResolvedValueOnce(page(refreshed));
      await act(async () => {
        await result.current.latest.refetch();
      });
      expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toEqual(refreshed);
    } finally {
      unmount();
      queryClient.clear();
    }
  });

  it('ensures the latest page before a submission leaves older-history mode', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const oldHistory = [message({ messageId: 'old' }), message({ messageId: 'recent' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], oldHistory);
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['recent']);
    queryClient.setQueryData([QueryKeys.messagePageState, 'convo-id'], { mode: 'older' });
    mockListMessages.mockResolvedValueOnce(page([message({ messageId: 'server-latest' })]));
    const { result, unmount } = renderHook(() => useOlderMessages('convo-id'), {
      wrapper: createWrapper(queryClient, '/c/convo-id'),
    });

    await expect(result.current.ensureLatest()).resolves.toBe(true);
    expect(queryClient.getQueryData([QueryKeys.messagePageState, 'convo-id'])).toEqual({
      mode: 'latest',
    });
    expect(
      queryClient
        .getQueryData<TMessage[]>([QueryKeys.messages, 'convo-id'])
        ?.map((item) => item.messageId),
    ).toEqual(['server-latest']);
    unmount();
    queryClient.clear();
  });

  it('rejects latest and duplicate older actions before an older request rerenders', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = [message({ messageId: 'older' }), message({ messageId: 'recent' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['recent']);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'older-cursor');
    const request = deferred<ReturnType<typeof page>>();
    mockListMessages
      .mockReturnValueOnce(request.promise)
      .mockResolvedValueOnce(page([cached[1]], 'latest-cursor'));
    const { result, unmount } = renderHook(() => useOlderMessages('convo-id'), {
      wrapper: createWrapper(queryClient, '/c/convo-id'),
    });
    act(() => {
      expect(result.current.loadOlder()).toBe(true);
      expect(result.current.loadOlder()).toBe(false);
      expect(result.current.loadLatest()).toBe(false);
    });
    await act(async () => {
      request.resolve(page([message({ messageId: 'oldest' })], 'next-older'));
      await request.promise;
    });
    await waitFor(() => expect(result.current.completedOlderRequest).toBe(1));
    expect(mockListMessages).toHaveBeenCalledTimes(1);
    expect(
      queryClient
        .getMutationCache()
        .getAll()
        .every((mutation) => mutation.state.data === true),
    ).toBe(true);
    act(() => expect(result.current.loadLatest()).toBe(true));
    await waitFor(() =>
      expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toEqual([cached[1]]),
    );
    expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toEqual([cached[1]]);
    unmount();
    queryClient.clear();
  });

  it('keeps invalidation owned by the real message query while observing its cache', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = [message({ messageId: 'recent' })];
    const fresh = [message({ messageId: 'server-latest' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['recent']);
    mockListMessages.mockResolvedValueOnce(page(fresh, 'server-cursor'));
    const { result, unmount } = renderHook(
      () => {
        const messages = useGetMessagesByConvoId('convo-id');
        useOlderMessages('convo-id');
        return messages;
      },
      { wrapper: createWrapper(queryClient, '/c/convo-id') },
    );
    await act(async () => {
      await queryClient.invalidateQueries([QueryKeys.messages, 'convo-id']);
    });
    await waitFor(() => expect(result.current.data).toEqual(fresh));
    expect(mockListMessages).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe(
      'server-cursor',
    );
    unmount();
    queryClient.clear();
  });

  it('releases evicted tool parts and prevents duplicate latest requests before a rerender', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = [message({ messageId: 'older' }), message({ messageId: 'recent' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['recent']);
    const evictedKey = [QueryKeys.toolCallPart, 'convo-id', 'older', 'tool'];
    const retainedKey = [QueryKeys.toolCallPart, 'convo-id', 'recent', 'tool'];
    const otherKey = [QueryKeys.toolCallPart, 'other-convo', 'older', 'tool'];
    for (const key of [evictedKey, retainedKey, otherKey])
      queryClient.setQueryData(key, { text: 'full part' });
    const request = deferred<ReturnType<typeof page>>();
    mockListMessages.mockReturnValueOnce(request.promise);
    const { result, unmount } = renderHook(() => useOlderMessages('convo-id'), {
      wrapper: createWrapper(queryClient, '/c/convo-id'),
    });
    act(() => {
      expect(result.current.loadLatest()).toBe(true);
      expect(result.current.loadLatest()).toBe(false);
      expect(result.current.loadOlder()).toBe(false);
    });
    await act(async () => {
      request.resolve(page([cached[1]], 'boundary'));
      await request.promise;
    });
    await waitFor(() =>
      expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toEqual([cached[1]]),
    );
    expect(mockListMessages).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryData(evictedKey)).toBeUndefined();
    expect(
      queryClient
        .getMutationCache()
        .getAll()
        .map((mutation) => ({
          variables: mutation.state.variables,
          data: mutation.state.data,
        })),
    ).toEqual([{ variables: { requestedId: 'convo-id', generation: 1 }, data: true }]);
    expect(queryClient.getQueryData(retainedKey)).toEqual({ text: 'full part' });
    expect(queryClient.getQueryData(otherKey)).toEqual({ text: 'full part' });
    unmount();
    queryClient.clear();
  });

  it.each(['unmount', 'stream', 'job', 'boundary', 'edit'] as const)(
    'does not commit a latest response after %s changes',
    async (change) => {
      let canReplace = true;
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const cached = [message({ messageId: 'older' }), message({ messageId: 'recent' })];
      queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
      queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['recent']);
      queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'original-cursor');
      const request = deferred<ReturnType<typeof page>>();
      mockListMessages.mockReturnValueOnce(request.promise);
      const { result, rerender, unmount } = renderHook(
        ({ streaming }) => useOlderMessages('convo-id', { isStreaming: streaming }),
        { initialProps: { streaming: false }, wrapper: createWrapper(queryClient, '/c/convo-id') },
      );
      act(() => expect(result.current.loadLatest(() => canReplace)).toBe(true));
      if (change === 'unmount') unmount();
      if (change === 'stream') rerender({ streaming: true });
      if (change === 'edit') canReplace = false;
      if (change === 'job')
        queryClient.setQueryData([QueryKeys.activeJobs], { activeJobIds: ['convo-id'] });
      if (change === 'boundary')
        queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['different-boundary']);
      await act(async () => {
        request.resolve(page([message({ messageId: 'stale-latest' })], 'stale-cursor'));
        await request.promise;
      });
      expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toBe(cached);
      expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe(
        'original-cursor',
      );
      if (change !== 'unmount') {
        unmount();
      }
      queryClient.clear();
    },
  );

  it('keeps messages and cursors on latest failure and permits an explicit retry', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const cached = [message({ messageId: 'older' }), message({ messageId: 'recent' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['recent']);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'original-cursor');
    mockListMessages
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(page([cached[1]], 'retry-cursor'));
    const { result, unmount } = renderHook(() => useOlderMessages('convo-id'), {
      wrapper: createWrapper(queryClient, '/c/convo-id'),
    });
    act(() => expect(result.current.loadLatest()).toBe(true));
    await waitFor(() => expect(result.current.loadLatestError).toBe(true));
    expect(result.current.acceptedLatestRequest).toBe(0);
    expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toBe(cached);
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe(
      'original-cursor',
    );
    act(() => expect(result.current.loadLatest()).toBe(true));
    await waitFor(() =>
      expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toEqual([cached[1]]),
    );
    expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toEqual([cached[1]]);
    await waitFor(() => expect(result.current.acceptedLatestRequest).toBe(1));
    unmount();
    queryClient.clear();
  });

  it('returns to the latest page and updates the boundary metadata', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = [message({ messageId: 'older' }), message({ messageId: 'recent' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['recent']);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'older-cursor');
    const latest = [message({ messageId: 'recent-updated' }), message({ messageId: 'newest' })];
    mockListMessages.mockResolvedValue(page(latest, 'next-cursor'));
    const { result, unmount } = renderHook(() => useOlderMessages('convo-id'), {
      wrapper: createWrapper(queryClient, '/c/convo-id'),
    });

    expect(result.current.hasLoadedOlder).toBe(true);
    expect(result.current.canLoadLatest).toBe(true);
    act(() => expect(result.current.loadLatest()).toBe(true));
    await waitFor(() =>
      expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toEqual(latest),
    );

    expect(mockListMessages).toHaveBeenCalledWith(
      { conversationId: 'convo-id', pageSize: 40 },
      { toolPreviews: true },
    );
    expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toEqual(latest);
    expect(queryClient.getQueryData([QueryKeys.messageRecentIds, 'convo-id'])).toEqual([
      'recent-updated',
      'newest',
    ]);
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe('next-cursor');
    expect(result.current.hasLoadedOlder).toBe(false);
    expect(result.current.canLoadLatest).toBe(false);
    expect(result.current.acceptedLatestRequest).toBe(1);
    unmount();
  });

  it('does not replace messages changed while the latest page is loading', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = [message({ messageId: 'older' }), message({ messageId: 'recent' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['recent']);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'older-cursor');
    const request = deferred<ReturnType<typeof page>>();
    mockListMessages.mockReturnValue(request.promise);
    const { result, unmount } = renderHook(() => useOlderMessages('convo-id'), {
      wrapper: createWrapper(queryClient, '/c/convo-id'),
    });

    act(() => expect(result.current.loadLatest()).toBe(true));
    const concurrentMessages = [...cached, message({ messageId: 'new-stream-message' })];
    act(() => queryClient.setQueryData([QueryKeys.messages, 'convo-id'], concurrentMessages));
    await act(async () => {
      request.resolve(page([message({ messageId: 'stale-latest' })]));
      await request.promise;
    });

    expect(
      queryClient
        .getQueryData<TMessage[]>([QueryKeys.messages, 'convo-id'])
        ?.map((item) => item.messageId),
    ).toEqual(['older', 'recent', 'new-stream-message']);
    expect(result.current.loadLatestError).toBe(false);
    expect(result.current.acceptedLatestRequest).toBe(0);
    unmount();
  });

  it('ignores a latest-page response after A-B-A navigation', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const first = [
      message({ conversationId: 'first', messageId: 'old-first' }),
      message({ conversationId: 'first', messageId: 'recent-first' }),
    ];
    const second = [
      message({ conversationId: 'second', messageId: 'old-second' }),
      message({ conversationId: 'second', messageId: 'recent-second' }),
    ];
    queryClient.setQueryData([QueryKeys.messages, 'first'], first);
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'first'], ['recent-first']);
    queryClient.setQueryData([QueryKeys.messages, 'second'], second);
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'second'], ['recent-second']);
    const oldRequest = deferred<ReturnType<typeof page>>();
    const newRequest = deferred<ReturnType<typeof page>>();
    mockListMessages
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(newRequest.promise);
    const { result, rerender, unmount } = renderHook(({ id }) => useOlderMessages(id), {
      initialProps: { id: 'first' },
      wrapper: createWrapper(queryClient, '/c/first'),
    });

    act(() => expect(result.current.loadLatest()).toBe(true));
    rerender({ id: 'second' });
    rerender({ id: 'first' });
    act(() => expect(result.current.loadLatest()).toBe(true));
    await act(async () => {
      oldRequest.resolve(page([message({ conversationId: 'first', messageId: 'stale' })]));
      await oldRequest.promise;
    });
    expect(queryClient.getQueryData([QueryKeys.messages, 'first'])).toBe(first);

    await act(async () => {
      newRequest.resolve(page([message({ conversationId: 'first', messageId: 'fresh' })]));
      await newRequest.promise;
    });
    expect(
      queryClient
        .getQueryData<TMessage[]>([QueryKeys.messages, 'first'])
        ?.map((item) => item.messageId),
    ).toEqual(['fresh']);
    unmount();
  });

  it('blocks return-to-latest while the conversation is streaming', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(
      [QueryKeys.messages, 'convo-id'],
      [message({ messageId: 'older' }), message({ messageId: 'recent' })],
    );
    queryClient.setQueryData([QueryKeys.messageRecentIds, 'convo-id'], ['recent']);
    const { result, unmount } = renderHook(
      () => useOlderMessages('convo-id', { isStreaming: true }),
      {
        wrapper: createWrapper(queryClient, '/c/convo-id'),
      },
    );

    expect(result.current.canLoadLatest).toBe(false);
    act(() => expect(result.current.loadLatest()).toBe(false));
    expect(mockListMessages).not.toHaveBeenCalled();
    unmount();
  });

  it('does not let an earlier A request finish a newer A request after A-B-A navigation', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = [message({ conversationId: 'first', messageId: 'recent' })];
    queryClient.setQueryData([QueryKeys.messages, 'first'], cached);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'first'], 'cursor-first');
    queryClient.setQueryData(
      [QueryKeys.messages, 'second'],
      [message({ conversationId: 'second', messageId: 'second-row' })],
    );
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'second'], 'cursor-second');
    const oldRequest = deferred<ReturnType<typeof page>>();
    const newRequest = deferred<ReturnType<typeof page>>();
    mockListMessages
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(newRequest.promise);
    const { result, rerender, unmount } = renderHook(({ id }) => useOlderMessages(id), {
      initialProps: { id: 'first' },
      wrapper: createWrapper(queryClient, '/c/first'),
    });

    act(() => expect(result.current.loadOlder()).toBe(true));
    rerender({ id: 'second' });
    rerender({ id: 'first' });
    act(() => expect(result.current.loadOlder()).toBe(true));
    await act(async () => {
      oldRequest.resolve(page([message({ conversationId: 'first', messageId: 'stale' })]));
      await oldRequest.promise;
    });
    expect(result.current.completedOlderRequest).toBe(0);
    expect(queryClient.getQueryData([QueryKeys.messages, 'first'])).toBe(cached);
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'first'])).toBe('cursor-first');

    await act(async () => {
      newRequest.resolve(page([message({ conversationId: 'first', messageId: 'older' })]));
      await newRequest.promise;
    });
    await waitFor(() => expect(result.current.completedOlderRequest).toBe(1));
    expect(
      queryClient
        .getQueryData<TMessage[]>([QueryKeys.messages, 'first'])
        ?.map((item) => item.messageId),
    ).toEqual(['older', 'recent']);
    unmount();
  });

  it('reports a settled duplicate page even when another cursor remains', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = [message({ messageId: 'recent' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'cursor-1');
    mockListMessages.mockResolvedValue(page([message({ messageId: 'recent' })], 'cursor-2'));
    const { result, unmount } = renderHook(() => useOlderMessages('convo-id'), {
      wrapper: createWrapper(queryClient, '/c/convo-id'),
    });

    expect(result.current.completedOlderRequest).toBe(0);
    act(() => expect(result.current.loadOlder()).toBe(true));
    await waitFor(() => expect(result.current.completedOlderRequest).toBe(1));
    expect(result.current.isLoadingOlder).toBe(false);
    expect(result.current.hasOlder).toBe(true);
    expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toEqual(cached);
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe('cursor-2');
    unmount();
  });

  it('does not carry an older-page error into another conversation', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData([QueryKeys.messages, 'first'], [message({ messageId: 'first-row' })]);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'first'], 'cursor-first');
    queryClient.setQueryData(
      [QueryKeys.messages, 'second'],
      [message({ messageId: 'second-row' })],
    );
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'second'], 'cursor-second');
    mockListMessages.mockRejectedValue(new Error('failed'));
    const { result, rerender, unmount } = renderHook(({ id }) => useOlderMessages(id), {
      initialProps: { id: 'first' },
      wrapper: createWrapper(queryClient, '/c/first'),
    });
    act(() => expect(result.current.loadOlder()).toBe(true));
    await waitFor(() => expect(result.current.loadOlderError).toBe(true));
    rerender({ id: 'second' });
    await waitFor(() => expect(result.current.loadOlderError).toBe(false));
    expect(result.current.hasOlder).toBe(true);
    unmount();
  });

  it('records a cursor when a resumed stream initializes the message cache', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const recent = [message({ messageId: 'latest' })];
    mockListMessages.mockResolvedValue(page(recent, 'cursor-1'));
    await expect(fetchRecentConversationMessages('convo-id', queryClient)).resolves.toEqual(recent);
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe('cursor-1');
    expect(queryClient.getQueryData([QueryKeys.messageRecentIds, 'convo-id'])).toEqual(['latest']);
  });

  it('does not apply a stale older page after the cursor changes', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = [message({ messageId: 'recent' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'cursor-1');
    const request = deferred<ReturnType<typeof page>>();
    mockListMessages.mockReturnValue(request.promise);
    const { result, unmount } = renderHook(() => useOlderMessages('convo-id'), {
      wrapper: createWrapper(queryClient, '/c/convo-id'),
    });

    act(() => expect(result.current.loadOlder()).toBe(true));
    act(() => queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'new-cursor'));
    await act(async () => {
      request.resolve(page([message({ messageId: 'stale' })]));
      await request.promise;
    });
    expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toBe(cached);
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe('new-cursor');
    unmount();
  });

  it('does not populate an inactive conversation after navigation', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const firstMessages = [message({ conversationId: 'first', messageId: 'first-row' })];
    queryClient.setQueryData([QueryKeys.messages, 'first'], firstMessages);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'first'], 'cursor-first');
    queryClient.setQueryData(
      [QueryKeys.messages, 'second'],
      [message({ conversationId: 'second', messageId: 'second-row' })],
    );
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'second'], 'cursor-second');
    const request = deferred<ReturnType<typeof page>>();
    mockListMessages.mockReturnValue(request.promise);
    const { result, rerender, unmount } = renderHook(({ id }) => useOlderMessages(id), {
      initialProps: { id: 'first' },
      wrapper: createWrapper(queryClient, '/c/first'),
    });

    act(() => expect(result.current.loadOlder()).toBe(true));
    rerender({ id: 'second' });
    await act(async () => {
      request.resolve(page([message({ conversationId: 'first', messageId: 'older-first' })]));
      await request.promise;
    });

    expect(queryClient.getQueryData([QueryKeys.messages, 'first'])).toBe(firstMessages);
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'first'])).toBe('cursor-first');
    expect(result.current.hasOlder).toBe(true);
    unmount();
  });

  it('does not populate a conversation after the chat view unmounts', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cached = [message({ messageId: 'recent' })];
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'cursor-1');
    const request = deferred<ReturnType<typeof page>>();
    mockListMessages.mockReturnValue(request.promise);
    const { result, unmount } = renderHook(() => useOlderMessages('convo-id'), {
      wrapper: createWrapper(queryClient, '/c/convo-id'),
    });

    act(() => expect(result.current.loadOlder()).toBe(true));
    unmount();
    await act(async () => {
      request.resolve(page([message({ messageId: 'older' })]));
      await request.promise;
    });

    expect(queryClient.getQueryData([QueryKeys.messages, 'convo-id'])).toBe(cached);
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe('cursor-1');
  });

  it('prepends an older page once and advances the cursor', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], [message({ messageId: 'recent' })]);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'cursor-1');
    mockListMessages.mockResolvedValue(
      page([message({ messageId: 'old' }), message({ messageId: 'recent' })], 'cursor-2'),
    );
    const { result, unmount } = renderHook(() => useOlderMessages('convo-id'), {
      wrapper: createWrapper(queryClient, '/c/convo-id'),
    });

    act(() => expect(result.current.loadOlder()).toBe(true));
    await waitFor(() => expect(result.current.isLoadingOlder).toBe(false));
    expect(mockListMessages).toHaveBeenCalledWith(
      { conversationId: 'convo-id', pageSize: 20, cursor: 'cursor-1' },
      { toolPreviews: true },
    );
    expect(
      queryClient
        .getQueryData<TMessage[]>([QueryKeys.messages, 'convo-id'])
        ?.map((item) => item.messageId),
    ).toEqual(['old', 'recent']);
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe('cursor-2');
    unmount();
  });

  it.each(['streaming', 'active job'] as const)(
    'loads older messages while a conversation has an active %s and preserves arriving messages',
    async (activeState) => {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const cached = [message({ messageId: 'recent' })];
      const request = deferred<ReturnType<typeof page>>();
      queryClient.setQueryData([QueryKeys.messages, 'convo-id'], cached);
      queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'cursor-1');
      if (activeState === 'active job') {
        queryClient.setQueryData([QueryKeys.activeJobs], { activeJobIds: ['convo-id'] });
      }
      mockListMessages.mockReturnValue(request.promise);

      const { result, rerender, unmount } = renderHook(
        ({ streaming }) => useOlderMessages('convo-id', { isStreaming: streaming }),
        {
          initialProps: { streaming: activeState === 'streaming' },
          wrapper: createWrapper(queryClient, '/c/convo-id'),
        },
      );

      act(() => expect(result.current.loadOlder()).toBe(true));
      await waitFor(() =>
        expect(mockListMessages).toHaveBeenCalledWith(
          { conversationId: 'convo-id', pageSize: 20, cursor: 'cursor-1' },
          { toolPreviews: true },
        ),
      );

      const liveMessage = message({ messageId: 'new-stream-message' });
      act(() => {
        if (activeState === 'streaming') rerender({ streaming: true });
        queryClient.setQueryData([QueryKeys.messages, 'convo-id'], [...cached, liveMessage]);
      });
      await act(async () => {
        request.resolve(page([message({ messageId: 'old' })], 'cursor-2'));
        await request.promise;
      });

      expect(
        queryClient
          .getQueryData<TMessage[]>([QueryKeys.messages, 'convo-id'])
          ?.map((item) => item.messageId),
      ).toEqual(['old', 'recent', 'new-stream-message']);
      expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe('cursor-2');
      unmount();
      queryClient.clear();
    },
  );

  it('keeps the cursor and shows a retry after a failed older-page read', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData([QueryKeys.messages, 'convo-id'], [message({ messageId: 'recent' })]);
    queryClient.setQueryData([QueryKeys.messagePageCursor, 'convo-id'], 'cursor-1');
    mockListMessages.mockRejectedValueOnce(new Error('unavailable'));
    mockListMessages.mockResolvedValueOnce(page([message({ messageId: 'old' })]));
    const { result, unmount } = renderHook(() => useOlderMessages('convo-id'), {
      wrapper: createWrapper(queryClient, '/c/convo-id'),
    });

    act(() => expect(result.current.loadOlder()).toBe(true));
    await waitFor(() => expect(result.current.loadOlderError).toBe(true));
    expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBe('cursor-1');
    act(() => expect(result.current.loadOlder()).toBe(true));
    await waitFor(() =>
      expect(queryClient.getQueryData([QueryKeys.messagePageCursor, 'convo-id'])).toBeNull(),
    );
    expect(result.current.loadOlderError).toBe(false);
    unmount();
  });
});
