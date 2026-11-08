import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { isAxiosError } from 'axios';
import { apiBaseUrl, request, dataService, QueryKeys } from 'librechat-data-provider';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  WhatsAppAccountsResponse,
  WhatsAppCompanySetup,
  WhatsAppSyncResponse,
  WhatsAppSettings,
  WhatsAppAccount,
  WhatsAppChat,
  WhatsAppPage,
} from 'librechat-data-provider';
import type { InfiniteData } from '@tanstack/react-query';
import type {
  WhatsAppCall,
  WhatsAppMessage,
  WhatsAppTimelineItem,
} from '../../../../packages/data-provider/src/whatsapp';
import type {
  WhatsAppChatFilter,
  WhatsAppChatSort,
} from '../../../../packages/data-provider/src/whatsappGroup';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';

const rootKey = 'leaf-whatsapp';
const base = () => `${apiBaseUrl()}/api/auth/leaf/whatsapp`;
const accountUrl = (id: string) => `${base()}/accounts/${encodeURIComponent(id)}`;
export const whatsappMessagesQueryKey = (
  userId: string,
  generation: number,
  accountId: string,
  chatId: string,
) => [rootKey, userId, generation, accountId, chatId, 'messages'] as const;
export const whatsappAcknowledgedMessagesQueryKey = (
  userId: string,
  generation: number,
  accountId: string,
  chatId: string,
) => [...whatsappMessagesQueryKey(userId, generation, accountId, chatId), 'acknowledged'] as const;
export const whatsappTimelineQueryKey = (
  userId: string,
  generation: number,
  accountId: string,
  chatId: string,
) => [...whatsappMessagesQueryKey(userId, generation, accountId, chatId), 'timeline'] as const;
export type WhatsAppTimelineEntry =
  | { id: string; kind: 'message'; message: WhatsAppMessage }
  | { id: string; kind: 'call'; call: WhatsAppCall };
const cursorQuery = (cursor?: string) =>
  cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;
const validString = (value: string) => typeof value === 'string' && value.trim().length > 0;
const validDate = (value: string) => validString(value) && Number.isFinite(Date.parse(value));

function validSettings(settings: WhatsAppSettings): boolean {
  return (
    !!settings &&
    ['off', 'draft', 'auto'].includes(settings.mode) &&
    typeof settings.dailySummaryEnabled === 'boolean' &&
    typeof settings.voiceTranscriptionEnabled === 'boolean' &&
    settings.summaryTime === '22:00' &&
    validString(settings.timeZone)
  );
}

function validAccount(account: WhatsAppAccount): boolean {
  return (
    !!account &&
    validString(account.id) &&
    validString(account.label) &&
    (account.kind === 'company'
      ? Number.isSafeInteger(account.revision) &&
        account.revision >= 0 &&
        validString(account.phoneNumber) &&
        typeof account.assignedToCurrentUser === 'boolean' &&
        typeof account.receivingEnabled === 'boolean'
      : account.kind === 'personal' &&
        (account.assignedToCurrentUser === undefined || account.assignedToCurrentUser === true) &&
        Number.isSafeInteger(account.revision) &&
        account.revision > 0) &&
    validSettings(account.settings)
  );
}

function validChat(chat: WhatsAppChat): boolean {
  return (
    !!chat &&
    validString(chat.id) &&
    (chat.title === undefined || typeof chat.title === 'string') &&
    validDate(chat.lastMessageAt) &&
    (chat.mode === null || ['off', 'draft', 'auto'].includes(chat.mode))
  );
}

function validMessage(message: WhatsAppMessage, chatId: string): boolean {
  return (
    !!message &&
    validString(message.id) &&
    message.chatId === chatId &&
    validDate(message.timestamp) &&
    typeof message.fromMe === 'boolean' &&
    (message.chatTitle === undefined || typeof message.chatTitle === 'string') &&
    (message.senderId === undefined || typeof message.senderId === 'string') &&
    (message.senderName === undefined || validString(message.senderName)) &&
    (message.forwarded === undefined || typeof message.forwarded === 'boolean') &&
    (message.replyTo === undefined ||
      (!!message.replyTo &&
        validString(message.replyTo.messageId) &&
        (message.replyTo.senderId === undefined || validString(message.replyTo.senderId)))) &&
    (message.text === undefined || typeof message.text === 'string') &&
    (message.media === undefined ||
      (!!message.media &&
        validString(message.media.type) &&
        [message.media.mimeType, message.media.filename, message.media.caption].every(
          (value) => value === undefined || typeof value === 'string',
        )))
  );
}

function validatePage<T>(
  page: WhatsAppPage<T>,
  validate: (item: T) => boolean,
  cursor?: string,
): WhatsAppPage<T> {
  if (
    !page ||
    !Array.isArray(page.items) ||
    !page.items.every(validate) ||
    !(page.nextCursor === null || validString(page.nextCursor)) ||
    (cursor !== undefined && page.nextCursor === cursor)
  )
    throw new Error('WHATSAPP_PAGE_INVALID');
  return page;
}

export function useWhatsAppSession(userId: string) {
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(userId).generation,
  );
  const session = { accountId: userId, generation };
  return { session, active: !!userId && isLeafSessionCurrent(session) };
}

function useScope(userId: string, accountId?: string, chatId?: string) {
  const queryClient = useQueryClient();
  const { session, active } = useWhatsAppSession(userId);
  useEffect(() => {
    const unsubscribe = subscribeLeafSession(() => queryClient.removeQueries([rootKey, userId]));
    return unsubscribe;
  }, [queryClient, userId]);
  const key = [rootKey, userId, session.generation, accountId, chatId];
  const check = () => {
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
  };
  return { queryClient, session, active, key, check };
}

const queryOptions = {
  retry: false,
  cacheTime: 0,
  refetchOnWindowFocus: false,
  keepPreviousData: false,
};

export function useWhatsAppCompanySetup(userId: string) {
  const scope = useScope(userId);
  const query = useQuery<WhatsAppCompanySetup, Error>(
    [...scope.key, QueryKeys.whatsappCompanySetup],
    async () => {
      scope.check();
      const result = await dataService.getWhatsAppCompanySetup();
      scope.check();
      return result;
    },
    {
      ...queryOptions,
      enabled: scope.active,
      refetchOnWindowFocus: true,
      refetchInterval: 5000,
      refetchIntervalInBackground: false,
    },
  );
  return { ...query, data: scope.active ? query.data : undefined, active: scope.active };
}

export function useWhatsAppAccounts(userId: string) {
  const scope = useScope(userId);
  const query = useQuery<WhatsAppAccountsResponse, Error>(
    [...scope.key, 'accounts'],
    async () => {
      scope.check();
      const result = await request.get<WhatsAppAccountsResponse>(`${base()}/accounts`);
      scope.check();
      if (
        !result ||
        !Array.isArray(result.accounts) ||
        !result.accounts.every(validAccount) ||
        new Set(result.accounts.map((account) => account.id)).size !== result.accounts.length ||
        (result.preferredAccountId !== undefined &&
          !result.accounts.some((account) => account.id === result.preferredAccountId)) ||
        !result.capabilities ||
        result.capabilities.autoReply !== false ||
        typeof result.capabilities.dailySummary !== 'boolean' ||
        typeof result.capabilities.mediaRetrieval !== 'boolean' ||
        typeof result.capabilities.manualSend !== 'boolean'
      )
        throw new Error('WHATSAPP_ACCOUNTS_INVALID');
      return result;
    },
    { ...queryOptions, enabled: scope.active },
  );
  return { ...query, data: scope.active ? query.data : undefined, active: scope.active };
}

const subscribeVisibility = (listener: () => void) => {
  document.addEventListener('visibilitychange', listener);
  return () => document.removeEventListener('visibilitychange', listener);
};
const pageVisible = () => document.visibilityState === 'visible';

function completedPages<T>(data: InfiniteData<WhatsAppPage<T>>) {
  const end = data.pages.findIndex((page) => page.nextCursor === null);
  if (end < 0 || end === data.pages.length - 1) return data;
  return { pages: data.pages.slice(0, end + 1), pageParams: data.pageParams.slice(0, end + 1) };
}

function uniquePages<T extends { id: string }>(data: InfiniteData<WhatsAppPage<T>>) {
  const seen = new Set<string>();
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      items: page.items.filter((item) => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      }),
    })),
  };
}

function useWhatsAppPages<T extends { id: string }>(
  userId: string,
  accountId: string,
  kind: 'chats' | 'messages' | 'timeline',
  validate: (item: T) => boolean,
  live?: boolean,
  chatId?: string,
  search = '',
  ready = true,
  filter: WhatsAppChatFilter = 'all',
  sort: WhatsAppChatSort = 'newest',
  adapt?: (value: unknown) => T,
) {
  const scope = useScope(userId, accountId, chatId);
  const generation = scope.session.generation;
  const queryKey = useMemo(
    () =>
      (kind === 'messages' || kind === 'timeline') && chatId !== undefined
        ? [
            ...whatsappMessagesQueryKey(userId, generation, accountId, chatId),
            ...(kind === 'timeline' ? ['timeline'] : []),
          ]
        : [
            rootKey,
            userId,
            generation,
            accountId,
            chatId,
            kind,
            ...(kind === 'chats' ? [search] : []),
            ...(kind === 'chats' && filter !== 'all' ? [filter] : []),
            ...(kind === 'chats' && sort !== 'newest' ? ['sort', sort] : []),
          ],
    [userId, generation, accountId, chatId, kind, search, filter, sort],
  );
  const identity = JSON.stringify(queryKey);
  const readable =
    scope.active &&
    ready &&
    validString(accountId) &&
    (kind === 'chats' || (chatId !== undefined && validString(chatId)));
  const current = useRef({ identity, readable, live });
  current.current = { identity, readable, live };
  const visible = useSyncExternalStore(subscribeVisibility, pageVisible);
  let url: string | undefined;
  if (kind === 'chats') url = `${accountUrl(accountId)}/chats`;
  else if (chatId !== undefined)
    url = `${accountUrl(accountId)}/chats/${encodeURIComponent(chatId)}/${kind === 'timeline' ? 'timeline' : 'messages'}`;
  const query = useInfiniteQuery<WhatsAppPage<T>, Error>(
    queryKey,
    async ({ pageParam, signal }) => {
      const check = () => {
        scope.check();
        if (signal?.aborted || current.current.identity !== identity || !current.current.readable)
          throw new Error('WHATSAPP_READ_RETIRED');
      };
      const read = async (cursor?: string) => {
        check();
        if (url === undefined) throw new Error('WHATSAPP_CHAT_REQUIRED');
        const cursorParams = cursorQuery(cursor);
        const searchParams = search
          ? `${cursorParams ? '&' : '?'}search=${encodeURIComponent(search)}`
          : '';
        const filterParams =
          kind === 'chats' && filter !== 'all'
            ? `${cursorParams || searchParams ? '&' : '?'}kind=${encodeURIComponent(filter)}`
            : '';
        const sortParams =
          kind === 'chats' && sort !== 'newest'
            ? `${cursorParams || searchParams || filterParams ? '&' : '?'}sort=${encodeURIComponent(sort)}`
            : '';
        const page = await request.get<WhatsAppPage<T>>(
          `${url}${cursorParams}${searchParams}${filterParams}${sortParams}`,
          {
            signal,
          },
        );
        check();
        if (
          kind === 'timeline' &&
          page.callHistoryAvailable !== undefined &&
          page.callHistoryAvailable !== null &&
          typeof page.callHistoryAvailable !== 'boolean'
        )
          throw new Error('WHATSAPP_PAGE_INVALID');
        return validatePage(
          adapt ? { ...page, items: page.items.map(adapt) } : page,
          validate,
          cursor,
        );
      };
      const page = await read(pageParam);
      // Chat positions can move in either direction after capture/reconciliation.
      // Keep server time order; do not append rows from a retired cached head.
      if (kind === 'chats') return page;
      if (pageParam !== undefined || page.nextCursor === null) return page;
      const previous =
        scope.queryClient.getQueryData<InfiniteData<WhatsAppPage<T>>>(queryKey)?.pages[0];
      if (!previous?.items.length) return page;
      const anchorIds = new Set(previous.items.map((item) => item.id));
      const fresh = new Map(page.items.map((item) => [item.id, item]));
      const cursors = new Set<string>();
      let next: string | null = page.nextCursor;
      let overlaps = page.items.some((item) => anchorIds.has(item.id));
      // Walk to the cached head before merging so a burst larger than one page cannot leave a gap.
      while (!overlaps && next !== null) {
        if (cursors.has(next)) throw new Error('WHATSAPP_PAGE_INVALID');
        cursors.add(next);
        const older = await read(next);
        for (const item of older.items) {
          if (!fresh.has(item.id)) fresh.set(item.id, item);
          if (anchorIds.has(item.id)) overlaps = true;
        }
        next = older.nextCursor;
      }
      if (next === null) return { ...page, items: [...fresh.values()], nextCursor: null };
      return { ...page, items: [...fresh.values()], nextCursor: next };
    },
    {
      ...queryOptions,
      enabled: readable,
      refetchOnReconnect: false,
      retryOnMount: false,
      getNextPageParam: (page) => (page.nextCursor === null ? undefined : page.nextCursor),
      structuralSharing: (_previous, data) => completedPages(data),
      select: uniquePages<T>,
    },
  );
  const { queryClient } = scope;
  const previousLive = useRef(live);
  useEffect(() => {
    if (!readable || (previousLive.current === true && live !== true))
      void queryClient.cancelQueries(queryKey, { exact: true });
    previousLive.current = live;
    // React Query owns signal cancellation on unmount/key changes. A connection
    // becoming live must not cancel the same captured-history request. Losing
    // a verified live connection must still abort an outstanding live poll.
  }, [queryClient, queryKey, readable, live]);
  const { refetch, fetchNextPage, isError } = query;
  useEffect(() => {
    if (live !== true || !readable || !visible || isError) return;
    const timer = window.setInterval(() => {
      if (!pageVisible() || !current.current.readable || current.current.identity !== identity)
        return;
      if (queryClient.getQueryState(queryKey)?.fetchStatus === 'fetching') return;
      const previous = queryClient.getQueryData<InfiniteData<WhatsAppPage<T>>>(queryKey);
      const lastItem = previous?.pages.at(-1)?.items.at(-1);
      void refetch({ cancelRefetch: false }).then((result) => {
        const lastPage = result.data?.pages.at(-1);
        if (kind === 'chats' || !lastItem || result.isError || !lastPage?.nextCursor) return;
        if (
          !pageVisible() ||
          !current.current.readable ||
          current.current.live !== true ||
          current.current.identity !== identity
        )
          return;
        if (result.data?.pages.some((page) => page.items.some((item) => item.id === lastItem.id)))
          return;
        void fetchNextPage({ cancelRefetch: false });
      });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [
    live,
    readable,
    visible,
    isError,
    refetch,
    fetchNextPage,
    identity,
    queryClient,
    queryKey,
    kind,
  ]);
  return { ...query, data: readable ? query.data : undefined };
}

/** true permits polling for a caller-verified connection; false/undefined retain captured history. */
export function useWhatsAppChats(
  userId: string,
  accountId: string,
  live?: boolean,
  search = '',
  filter: WhatsAppChatFilter = 'all',
  sort: WhatsAppChatSort = 'newest',
) {
  const trimmedSearch = search.trim();
  const [settledSearch, setSettledSearch] = useState(trimmedSearch);
  const isSearchPending = settledSearch !== trimmedSearch;
  useEffect(() => {
    if (settledSearch === trimmedSearch) return;
    const timer = window.setTimeout(() => setSettledSearch(trimmedSearch), 250);
    return () => window.clearTimeout(timer);
  }, [trimmedSearch, settledSearch]);
  const query = useWhatsAppPages(
    userId,
    accountId,
    'chats',
    validChat,
    live,
    undefined,
    trimmedSearch,
    !isSearchPending,
    filter,
    sort,
  );
  return { ...query, isSearchPending };
}

/** false/undefined retain captured-history reads; only true permits caller-verified live polling. */
export function useWhatsAppMessages(
  userId: string,
  accountId: string,
  chatId: string,
  live?: boolean,
) {
  return useWhatsAppPages<WhatsAppMessage>(
    userId,
    accountId,
    'messages',
    (message) => validMessage(message, chatId),
    live,
    chatId,
  );
}

export function useWhatsAppTimeline(
  userId: string,
  accountId: string,
  chatId: string,
  live?: boolean,
) {
  return useWhatsAppPages<WhatsAppTimelineEntry>(
    userId,
    accountId,
    'timeline',
    (entry) => {
      if (entry.kind === 'message') return validMessage(entry.message, chatId);
      const call = entry.call;
      return (
        entry.kind === 'call' &&
        !!call &&
        call.chatId === chatId &&
        validString(call.callId) &&
        validString(call.eventType) &&
        Number.isSafeInteger(call.timestamp) &&
        call.timestamp >= 0 &&
        Number.isFinite(new Date(call.timestamp * 1000).getTime()) &&
        [call.direction, call.media, call.outcome].every(
          (value) => value === undefined || typeof value === 'string',
        ) &&
        (call.durationSeconds === undefined ||
          (Number.isSafeInteger(call.durationSeconds) && call.durationSeconds > 0))
      );
    },
    live,
    chatId,
    '',
    true,
    'all',
    'newest',
    (value) => {
      if (!value || typeof value !== 'object' || !('kind' in value))
        throw new Error('WHATSAPP_PAGE_INVALID');
      const item = value as WhatsAppTimelineItem;
      if (item.kind === 'message' && item.message)
        return { id: `message:${item.message.id}`, kind: 'message', message: item.message };
      if (item.kind === 'call' && item.call)
        return { id: `call:${item.call.callId}`, kind: 'call', call: item.call };
      throw new Error('WHATSAPP_PAGE_INVALID');
    },
  );
}

/** Provider-acknowledged sends stay visible until captured history includes their exact IDs. */
export function useWhatsAppAcknowledgedMessages(userId: string, accountId: string, chatId: string) {
  const scope = useScope(userId, accountId, chatId);
  const query = useQuery<WhatsAppMessage[], Error>(
    whatsappAcknowledgedMessagesQueryKey(userId, scope.session.generation, accountId, chatId),
    async () => [],
    { ...queryOptions, enabled: false, cacheTime: 5 * 60 * 1000 },
  );
  return { ...query, data: scope.active ? (query.data ?? []) : [] };
}

export function useWhatsAppSync(userId: string, accountId: string) {
  const scope = useScope(userId, accountId);
  const generation = scope.session.generation;
  const lifetime = useMemo(
    () => ({ session: { accountId: userId, generation }, accountId, mounted: true }),
    [userId, generation, accountId],
  );
  const current = useRef(lifetime);
  current.current = lifetime;
  useEffect(() => {
    lifetime.mounted = true;
    return () => {
      lifetime.mounted = false;
    };
  }, [lifetime]);
  const resetLifetime = useRef(lifetime);
  const mutation = useMutation<
    { result: WhatsAppSyncResponse; lifetime: typeof lifetime },
    Error,
    typeof lifetime
  >(
    async (attempt) => {
      const check = () => {
        if (!attempt || !isLeafSessionCurrent(attempt.session))
          throw new Error('LEAF_CACHE_LOCKED');
        if (!attempt.mounted || current.current !== attempt)
          throw new Error('WHATSAPP_SYNC_RETIRED');
      };
      check();
      if (!attempt || !validString(attempt.accountId)) throw new Error('WHATSAPP_ACCOUNT_REQUIRED');
      const result: WhatsAppSyncResponse = await request.post(
        `${accountUrl(attempt.accountId)}/sync`,
        {},
      );
      check();
      if (
        !result ||
        result.source !== 'local_wacli_store' ||
        ![result.captured, result.reconciled, result.sourceCursor].every(
          (value) => Number.isSafeInteger(value) && value >= 0,
        )
      )
        throw new Error('WHATSAPP_SYNC_INVALID');
      await scope.queryClient.invalidateQueries([
        rootKey,
        attempt.session.accountId,
        attempt.session.generation,
      ]);
      check();
      return { result, lifetime: attempt };
    },
    {
      retry: (failureCount, error) => {
        if (
          !lifetime.mounted ||
          current.current !== lifetime ||
          !isLeafSessionCurrent(lifetime.session) ||
          !isAxiosError<{ error_code?: string }>(error)
        )
          return false;
        if (
          failureCount < 4 &&
          error.response?.status === 409 &&
          error.response.data?.error_code === 'WHATSAPP_SYNC_RUNNING'
        )
          return true;
        return failureCount === 0 && (error.response === undefined || error.response.status >= 500);
      },
      retryDelay: (failureCount) => Math.min(500 * 2 ** failureCount, 4000),
    },
  );
  const { reset, mutate, mutateAsync } = mutation;
  // Variables retain the dispatch scope when React Query updates a pending mutation's options.
  const capture = useCallback(() => mutate(lifetime), [mutate, lifetime]);
  const captureAsync = useCallback(() => mutateAsync(lifetime), [mutateAsync, lifetime]);
  useEffect(() => {
    // Reset only on an actual owner/session/account transition, not StrictMode
    // mount replay during automatic capture.
    if (resetLifetime.current === lifetime) return;
    resetLifetime.current = lifetime;
    reset();
  }, [reset, lifetime]);
  const currentResult =
    mutation.data?.lifetime === lifetime &&
    lifetime.mounted &&
    isLeafSessionCurrent(lifetime.session);
  return {
    ...mutation,
    mutate: capture,
    mutateAsync: captureAsync,
    isSuccess: mutation.isSuccess && currentResult,
    data: currentResult ? mutation.data?.result : undefined,
  };
}
