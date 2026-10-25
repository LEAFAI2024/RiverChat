import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Constants, QueryKeys, dataService } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UseQueryOptions, QueryObserverResult, QueryClient } from '@tanstack/react-query';
import type * as t from 'librechat-data-provider';
import {
  beginMessagesReplyFetch,
  completeMessagesReplyFetch,
  findConvoInAllQueries,
  isNotFoundError,
  logger,
} from '~/utils';

type StableMessagesParams = {
  pathname: string;
  result: t.TMessage[];
  isStreaming?: boolean;
  currentMessages?: t.TMessage[];
};

type ActiveJobs = {
  activeJobIds?: string[];
};

type MessagePageState = { mode: 'latest' | 'older' | 'newer' };

function isUnhydratedMessage(message: t.TMessage) {
  const messageId = message.messageId ?? '';
  return message.createdAt == null || message.updatedAt == null || messageId.endsWith('_');
}

function hasPendingAssistantTail(messages: t.TMessage[]) {
  const lastMessage = messages[messages.length - 1];
  const parentMessageId = lastMessage?.parentMessageId ?? '';
  return (
    lastMessage?.isCreatedByUser !== true &&
    parentMessageId !== '' &&
    parentMessageId !== Constants.NO_PARENT &&
    isUnhydratedMessage(lastMessage)
  );
}

function isMessagePrefix(result: t.TMessage[], currentMessages: t.TMessage[]) {
  return result.every((message, index) => message.messageId === currentMessages[index]?.messageId);
}

export function getStableMessages({
  pathname,
  result,
  isStreaming = false,
  currentMessages,
}: StableMessagesParams): t.TMessage[] {
  if (pathname.includes('/c/new') || !currentMessages?.length) {
    return result;
  }

  if (result.length >= currentMessages.length) {
    return result;
  }

  if (
    isStreaming &&
    hasPendingAssistantTail(currentMessages) &&
    isMessagePrefix(result, currentMessages)
  ) {
    return currentMessages;
  }

  return result;
}

export function shouldPreserveMessagesOnNotFound({
  pathname,
  isStreaming = false,
  currentMessages,
}: Pick<StableMessagesParams, 'pathname' | 'isStreaming' | 'currentMessages'>): boolean {
  if (!isStreaming || pathname.includes('/c/new') || !currentMessages?.length) {
    return false;
  }

  return hasPendingAssistantTail(currentMessages);
}

/**
 * Loads a conversation's messages for the shared `[messages, id]` cache, with settled tool calls
 * as bounded previews. Every writer of that cache uses this, so the cache never flips between
 * preview and full payloads; a reader that needs every byte (export) asks for a full load.
 */
export function fetchConversationMessages(conversationId: string): Promise<t.TMessage[]> {
  return dataService.getMessagesByConvoId(conversationId, { toolPreviews: true });
}

const RECENT_MESSAGE_PAGE_SIZE = 40;
const OLDER_MESSAGE_PAGE_SIZE = 20;

export async function fetchRecentConversationMessages(
  conversationId: string,
  queryClient?: QueryClient,
): Promise<t.TMessage[]> {
  const page = await dataService.listMessages(
    { conversationId, pageSize: RECENT_MESSAGE_PAGE_SIZE },
    { toolPreviews: true },
  );
  queryClient?.setQueryData([QueryKeys.messagePageCursor, conversationId], page.nextCursor);
  queryClient?.removeQueries({ queryKey: [QueryKeys.messagePageNewerCursor, conversationId] });
  queryClient?.setQueryData(
    [QueryKeys.messageRecentIds, conversationId],
    page.messages.map((message) => message.messageId),
  );
  return page.messages.reverse();
}

export function mergeRecentMessagePage(
  recent: t.TMessage[],
  current: t.TMessage[] | undefined,
  previousRecentIds: string[] | undefined,
): { messages: t.TMessage[]; keptOlder: boolean } {
  if (!current?.length || !recent.length || !previousRecentIds?.length) {
    return { messages: recent, keptOlder: false };
  }
  const firstRecentIndex = current.findIndex((item) => item.messageId === recent[0].messageId);
  if (firstRecentIndex <= 0) return { messages: recent, keptOlder: false };
  // Only preserve rows loaded by older-page navigation. A row from the previous recent page
  // that disappeared on the server must not be resurrected from the cache after deletion.
  const priorRecent = new Set(previousRecentIds);
  const older = current
    .slice(0, firstRecentIndex)
    .filter((item) => !priorRecent.has(item.messageId));
  return {
    messages: [...older, ...recent],
    keptOlder: older.length > 0,
  };
}

export function useOlderMessages(
  conversationId: string,
  { isStreaming = false }: { isStreaming?: boolean } = {},
) {
  const queryClient = useQueryClient();
  const [completedOlderRequest, setCompletedOlderRequest] = useState(0);
  const [completedNewerRequest, setCompletedNewerRequest] = useState(0);
  const [acceptedLatestRequest, setAcceptedLatestRequest] = useState(0);
  const conversationIdRef = useRef(conversationId);
  const requestGeneration = useRef(0);
  const pendingPageRequest = useRef<number | null>(null);
  const latestSnapshot = useRef<{
    generation: number;
    messages: t.TMessage[] | undefined;
    recentIds: string[] | undefined;
    canReplace?: () => boolean;
  } | null>(null);
  const isStreamingRef = useRef(isStreaming);
  const isMounted = useRef(true);
  if (conversationIdRef.current !== conversationId) {
    conversationIdRef.current = conversationId;
    requestGeneration.current += 1;
    pendingPageRequest.current = null;
    latestSnapshot.current = null;
  }
  isStreamingRef.current = isStreaming;
  useLayoutEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      latestSnapshot.current = null;
    };
  }, []);
  const cursorKey = [QueryKeys.messagePageCursor, conversationId];
  const { data: cursor } = useQuery<string | null>(cursorKey, () => Promise.resolve(null), {
    enabled: false,
  });
  const newerCursorKey = [QueryKeys.messagePageNewerCursor, conversationId];
  const { data: newerCursor } = useQuery<string | null>(
    newerCursorKey,
    () => Promise.resolve(null),
    {
      enabled: false,
    },
  );
  const messageKey = [QueryKeys.messages, conversationId];
  const { data: messages } = useQuery<t.TMessage[]>(messageKey, {
    enabled: false,
  });
  const recentIdsKey = [QueryKeys.messageRecentIds, conversationId];
  const { data: recentIds } = useQuery<string[]>(recentIdsKey, {
    enabled: false,
  });
  const firstRecentIndex =
    messages?.findIndex((message) => recentIds?.includes(message.messageId)) ?? -1;
  const pageStateKey = [QueryKeys.messagePageState, conversationId];
  const { data: pageState } = useQuery<MessagePageState>(pageStateKey, () => ({ mode: 'latest' }), {
    enabled: false,
  });
  const hasLoadedOlder =
    pageState?.mode === 'older' || pageState?.mode === 'newer' || firstRecentIndex > 0;
  const mutation = useMutation(
    async ({
      conversationId: requestedId,
      cursor: pageCursor,
      generation,
    }: {
      conversationId: string;
      cursor: string;
      generation: number;
      requestId: number;
    }) => {
      const page = await dataService.listMessages(
        { conversationId: requestedId, pageSize: OLDER_MESSAGE_PAGE_SIZE, cursor: pageCursor },
        { toolPreviews: true },
      );
      if (
        !isMounted.current ||
        conversationIdRef.current !== requestedId ||
        requestGeneration.current !== generation
      )
        return false;
      const requestedCursorKey = [QueryKeys.messagePageCursor, requestedId];
      if (queryClient.getQueryData<string | null>(requestedCursorKey) !== pageCursor) return false;
      const messageKey = [QueryKeys.messages, requestedId];
      const current = queryClient.getQueryData<t.TMessage[]>(messageKey);
      if (!current?.length) return false;
      const present = new Set(current.map((message) => message.messageId));
      const older = page.messages.reverse().filter((message) => !present.has(message.messageId));
      queryClient.setQueryData<MessagePageState>([QueryKeys.messagePageState, requestedId], {
        mode: 'older',
      });
      queryClient.setQueryData<t.TMessage[]>(messageKey, [...older, ...current]);
      queryClient.setQueryData(requestedCursorKey, page.nextCursor);
      queryClient.setQueryData(
        [QueryKeys.messagePageNewerCursor, requestedId],
        page.oppositeCursor,
      );
      return true;
    },
    {
      cacheTime: 0,
      onSettled: (_page, _error, { conversationId: requestedId, requestId, generation }) => {
        if (pendingPageRequest.current === generation) pendingPageRequest.current = null;
        if (
          isMounted.current &&
          conversationIdRef.current === requestedId &&
          requestGeneration.current === generation &&
          generation === requestId
        ) {
          setCompletedOlderRequest((completed) => completed + 1);
        }
      },
    },
  );
  const newerMutation = useMutation(
    async ({
      requestedId,
      cursor: pageCursor,
      generation,
    }: {
      requestedId: string;
      cursor: string;
      generation: number;
    }) => {
      const page = await dataService.listMessages(
        {
          conversationId: requestedId,
          pageSize: OLDER_MESSAGE_PAGE_SIZE,
          cursor: pageCursor,
          sortDirection: 'asc',
        },
        { toolPreviews: true },
      );
      if (
        !isMounted.current ||
        conversationIdRef.current !== requestedId ||
        requestGeneration.current !== generation
      ) {
        return false;
      }
      if (queryClient.getQueryData<string | null>(newerCursorKeyFor(requestedId)) !== pageCursor)
        return false;
      const key = messageKeyFor(requestedId);
      const current = queryClient.getQueryData<t.TMessage[]>(key);
      if (!current?.length) return false;
      const present = new Set(current.map((message) => message.messageId));
      const newer = page.messages.filter((message) => !present.has(message.messageId));
      queryClient.setQueryData<MessagePageState>([QueryKeys.messagePageState, requestedId], {
        mode: 'newer',
      });
      queryClient.setQueryData<t.TMessage[]>(key, [...current, ...newer]);
      queryClient.setQueryData(newerCursorKeyFor(requestedId), page.nextCursor);
      queryClient.setQueryData([QueryKeys.messagePageCursor, requestedId], page.oppositeCursor);
      return true;
    },
    {
      cacheTime: 0,
      onSettled: (_page, _error, { requestedId, generation }) => {
        if (pendingPageRequest.current === generation) pendingPageRequest.current = null;
        if (
          isMounted.current &&
          conversationIdRef.current === requestedId &&
          requestGeneration.current === generation
        ) {
          setCompletedNewerRequest((completed) => completed + 1);
        }
      },
    },
  );
  const resetNewerMutation = newerMutation.reset;
  const latestMutation = useMutation(
    async ({ requestedId, generation }: { requestedId: string; generation: number }) => {
      const page = await dataService.listMessages(
        { conversationId: requestedId, pageSize: RECENT_MESSAGE_PAGE_SIZE },
        { toolPreviews: true },
      );
      const snapshot = latestSnapshot.current;
      if (
        !isMounted.current ||
        conversationIdRef.current !== requestedId ||
        requestGeneration.current !== generation ||
        snapshot?.generation !== generation ||
        snapshot.canReplace?.() === false ||
        isStreamingRef.current ||
        hasActiveJob(queryClient, requestedId) ||
        queryClient.getQueryData<t.TMessage[]>(messageKeyFor(requestedId)) !== snapshot.messages ||
        queryClient.getQueryData<string[]>(recentIdsKeyFor(requestedId)) !== snapshot.recentIds
      ) {
        return false;
      }
      const recent = [...page.messages].reverse();
      queryClient.setQueryData<MessagePageState>([QueryKeys.messagePageState, requestedId], {
        mode: 'latest',
      });
      queryClient.setQueryData<t.TMessage[]>(messageKeyFor(requestedId), recent);
      const retained = new Set(recent.map((message) => message.messageId));
      const evicted = new Set(
        snapshot.messages
          ?.filter((message) => !retained.has(message.messageId))
          .map((message) => message.messageId),
      );
      queryClient.removeQueries({
        queryKey: [QueryKeys.toolCallPart, requestedId],
        predicate: (query) =>
          typeof query.queryKey[2] === 'string' && evicted.has(query.queryKey[2]),
      });
      queryClient.setQueryData([QueryKeys.messagePageCursor, requestedId], page.nextCursor);
      queryClient.removeQueries({
        queryKey: [QueryKeys.messagePageNewerCursor, requestedId],
        exact: true,
      });
      queryClient.setQueryData(
        recentIdsKeyFor(requestedId),
        recent.map((message) => message.messageId),
      );
      return true;
    },
    {
      cacheTime: 0,
      onSettled: (_page, _error, { generation }) => {
        if (pendingPageRequest.current === generation) pendingPageRequest.current = null;
        if (latestSnapshot.current?.generation === generation) latestSnapshot.current = null;
      },
      onSuccess: (accepted) => {
        if (accepted) setAcceptedLatestRequest((value) => value + 1);
      },
    },
  );
  const resetMutation = mutation.reset;
  const resetLatestMutation = latestMutation.reset;
  useEffect(() => {
    resetMutation();
    resetLatestMutation();
    resetNewerMutation();
  }, [conversationId, resetMutation, resetLatestMutation, resetNewerMutation]);
  const canLoadLatest =
    hasLoadedOlder &&
    !mutation.isLoading &&
    !latestMutation.isLoading &&
    !isStreaming &&
    !hasActiveJob(queryClient, conversationId);
  const ensureLatest = async (): Promise<boolean> => {
    if (!hasLoadedOlder) return true;
    if (!canLoadLatest || pendingPageRequest.current != null) return false;
    const generation = ++requestGeneration.current;
    pendingPageRequest.current = generation;
    latestSnapshot.current = {
      generation,
      messages: queryClient.getQueryData<t.TMessage[]>(messageKey),
      recentIds: queryClient.getQueryData<string[]>(recentIdsKey),
    };
    resetMutation();
    try {
      return await latestMutation.mutateAsync({ requestedId: conversationId, generation });
    } catch {
      return false;
    }
  };
  const canLoadNewer =
    typeof newerCursor === 'string' &&
    newerCursor.length > 0 &&
    !mutation.isLoading &&
    !newerMutation.isLoading &&
    !latestMutation.isLoading &&
    !isStreaming &&
    !hasActiveJob(queryClient, conversationId);
  return {
    hasOlder: typeof cursor === 'string' && cursor.length > 0,
    hasLoadedOlder,
    isLoadingOlder: mutation.isLoading,
    completedOlderRequest,
    completedNewerRequest,
    acceptedLatestRequest,
    loadOlderError: mutation.isError,
    hasNewer: typeof newerCursor === 'string' && newerCursor.length > 0,
    isLoadingNewer: newerMutation.isLoading,
    loadNewerError: newerMutation.isError,
    isLoadingLatest: latestMutation.isLoading,
    loadLatestError: latestMutation.isError,
    canLoadLatest,
    ensureLatest,
    loadOlder: (): boolean => {
      if (
        typeof cursor === 'string' &&
        cursor.length > 0 &&
        !mutation.isLoading &&
        !latestMutation.isLoading &&
        !isStreamingRef.current &&
        !hasActiveJob(queryClient, conversationId) &&
        pendingPageRequest.current == null
      ) {
        const generation = ++requestGeneration.current;
        pendingPageRequest.current = generation;
        mutation.mutate({ conversationId, cursor, requestId: generation, generation });
        return true;
      }
      return false;
    },
    loadNewer: (): boolean => {
      if (!canLoadNewer || pendingPageRequest.current != null) return false;
      const generation = ++requestGeneration.current;
      pendingPageRequest.current = generation;
      newerMutation.mutate({ requestedId: conversationId, cursor: newerCursor!, generation });
      return true;
    },
    loadLatest: (canReplace?: () => boolean): boolean => {
      if (
        !canLoadLatest ||
        pendingPageRequest.current != null ||
        isStreamingRef.current ||
        hasActiveJob(queryClient, conversationId) ||
        canReplace?.() === false
      )
        return false;
      const generation = ++requestGeneration.current;
      pendingPageRequest.current = generation;
      latestSnapshot.current = {
        generation,
        messages: queryClient.getQueryData<t.TMessage[]>(messageKey),
        recentIds: queryClient.getQueryData<string[]>(recentIdsKey),
        canReplace,
      };
      resetMutation();
      latestMutation.mutate({ requestedId: conversationId, generation });
      return true;
    },
  };
}

function messageKeyFor(conversationId: string) {
  return [QueryKeys.messages, conversationId];
}

function recentIdsKeyFor(conversationId: string) {
  return [QueryKeys.messageRecentIds, conversationId];
}

function newerCursorKeyFor(conversationId: string) {
  return [QueryKeys.messagePageNewerCursor, conversationId];
}

/**
 * The stored content of one tool-call part, for a preview the reader opened. Kept under its own
 * key and never merged into `[messages, id]`, so a refetch of the conversation cannot drop it and
 * the conversation cache keeps only previews. `revision` (see `getToolCallPreviewRevision`) is
 * part of the key, so a stored call that changes after it was fetched is fetched again.
 */
export const useToolCallPartQuery = (
  params: t.ToolCallPartParams,
  config?: UseQueryOptions<t.ToolCallPartResponse>,
  revision = '',
): QueryObserverResult<t.ToolCallPartResponse> => {
  /** The index only rides along in the request; the server locates the call by identity, so the
   *  cache does too, and a shifted index cannot fetch the same part twice. */
  const { conversationId, messageId, toolCallId, stepId, agentId } = params;
  return useQuery<t.ToolCallPartResponse>(
    [
      QueryKeys.toolCallPart,
      conversationId,
      messageId,
      toolCallId ?? '',
      stepId ?? '',
      agentId ?? '',
      revision,
    ],
    () => dataService.getToolCallPart(params),
    {
      staleTime: Infinity,
      retry: 1,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
      ...config,
    },
  );
};

function hasActiveJob(queryClient: QueryClient, id: string) {
  if (!id) {
    return false;
  }
  const activeJobs = queryClient.getQueryData<ActiveJobs>([QueryKeys.activeJobs]);
  return activeJobs?.activeJobIds?.includes(id) === true;
}

export const useGetMessagesByConvoId = <TData = t.TMessage[]>(
  id: string,
  config?: UseQueryOptions<t.TMessage[], unknown, TData>,
  options?: { isStreaming?: boolean },
): QueryObserverResult<TData> => {
  const location = useLocation();
  const queryClient = useQueryClient();
  const isStreaming = options?.isStreaming === true;
  const isStreamingRef = useRef(isStreaming);

  // Keep the page boundary alive for as long as the message cache has an active reader.
  // Otherwise React Query collects this unobserved metadata while the chat stays open.
  useQuery<string[]>([QueryKeys.messageRecentIds, id], () => Promise.resolve([]), {
    enabled: false,
  });

  useLayoutEffect(() => {
    isStreamingRef.current = isStreaming;
  }, [isStreaming]);

  return useQuery<t.TMessage[], unknown, TData>(
    [QueryKeys.messages, id],
    async () => {
      const queryKey = [QueryKeys.messages, id];
      const messagesAtRequestStart = queryClient.getQueryData<t.TMessage[]>(queryKey);

      if (id === Constants.NEW_CONVO) {
        return messagesAtRequestStart ?? [];
      }

      const request = beginMessagesReplyFetch(
        queryClient,
        id,
        findConvoInAllQueries(queryClient, id)?.lastResponseAt,
      );
      let result: t.TMessage[];
      let nextCursor: string | null;
      try {
        const page = await dataService.listMessages(
          { conversationId: id, pageSize: RECENT_MESSAGE_PAGE_SIZE },
          { toolPreviews: true },
        );
        result = page.messages.reverse();
        nextCursor = page.nextCursor;
      } catch (error) {
        const currentMessages = queryClient.getQueryData<t.TMessage[]>(queryKey);
        if (
          messagesAtRequestStart != null &&
          currentMessages != null &&
          currentMessages !== messagesAtRequestStart
        ) {
          completeMessagesReplyFetch(queryClient, id, request, false);
          return currentMessages;
        }

        const hasLiveStream = isStreamingRef.current || hasActiveJob(queryClient, id);
        if (
          currentMessages &&
          isNotFoundError(error) &&
          shouldPreserveMessagesOnNotFound({
            pathname: location.pathname,
            currentMessages,
            isStreaming: hasLiveStream,
          })
        ) {
          logger.warn(
            'messages',
            `Messages query for convo ${id} returned 404 while cache has a pending assistant tail; path: "${location.pathname}"`,
            currentMessages,
          );
          completeMessagesReplyFetch(queryClient, id, request, false);
          return currentMessages;
        }

        completeMessagesReplyFetch(queryClient, id, request, false);
        throw error;
      }

      const currentMessages = queryClient.getQueryData<t.TMessage[]>(queryKey);
      if (
        messagesAtRequestStart != null &&
        currentMessages != null &&
        currentMessages !== messagesAtRequestStart
      ) {
        completeMessagesReplyFetch(queryClient, id, request, false);
        return currentMessages;
      }

      if (
        currentMessages?.length &&
        queryClient.getQueryData<MessagePageState>([QueryKeys.messagePageState, id])?.mode ===
          'older'
      ) {
        completeMessagesReplyFetch(queryClient, id, request, false);
        return currentMessages;
      }

      const mergedPage = mergeRecentMessagePage(
        result,
        currentMessages,
        queryClient.getQueryData<string[]>([QueryKeys.messageRecentIds, id]),
      );
      const stableMessages = getStableMessages({
        pathname: location.pathname,
        result: mergedPage.messages,
        currentMessages,
        isStreaming: isStreamingRef.current || hasActiveJob(queryClient, id),
      });

      if (stableMessages === currentMessages) {
        logger.warn(
          'messages',
          `Messages query for convo ${id} returned fewer than cache; path: "${location.pathname}"`,
          result,
          currentMessages,
        );
      }

      const acceptedServerResult = stableMessages === mergedPage.messages;
      completeMessagesReplyFetch(queryClient, id, request, acceptedServerResult);
      if (acceptedServerResult && !mergedPage.keptOlder) {
        queryClient.setQueryData<MessagePageState>([QueryKeys.messagePageState, id], {
          mode: 'latest',
        });
        queryClient.setQueryData([QueryKeys.messagePageCursor, id], nextCursor);
        queryClient.removeQueries({
          queryKey: [QueryKeys.messagePageNewerCursor, id],
          exact: true,
        });
      }
      if (acceptedServerResult) {
        queryClient.setQueryData(
          [QueryKeys.messageRecentIds, id],
          result.map((message) => message.messageId),
        );
      }
      return stableMessages;
    },
    {
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      refetchOnMount: false,
      ...config,
    },
  );
};
