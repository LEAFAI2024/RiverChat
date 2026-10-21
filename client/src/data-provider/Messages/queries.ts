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

export function useOlderMessages(conversationId: string) {
  const queryClient = useQueryClient();
  const [completedOlderRequest, setCompletedOlderRequest] = useState(0);
  const activeConversationId = useRef(conversationId);
  const latestOlderRequest = useRef(0);
  const isMounted = useRef(true);
  if (activeConversationId.current !== conversationId) {
    activeConversationId.current = conversationId;
    latestOlderRequest.current += 1;
  }
  useLayoutEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);
  const cursorKey = [QueryKeys.messagePageCursor, conversationId];
  const { data: cursor } = useQuery<string | null>(cursorKey, () => Promise.resolve(null), {
    enabled: false,
  });
  const mutation = useMutation(
    async ({
      conversationId: requestedId,
      cursor: pageCursor,
    }: {
      conversationId: string;
      cursor: string;
      requestId: number;
    }) =>
      dataService.listMessages(
        { conversationId: requestedId, pageSize: OLDER_MESSAGE_PAGE_SIZE, cursor: pageCursor },
        { toolPreviews: true },
      ),
    {
      onSuccess: (page, { conversationId: requestedId, cursor: pageCursor, requestId }) => {
        if (
          !isMounted.current ||
          activeConversationId.current !== requestedId ||
          latestOlderRequest.current !== requestId
        )
          return;
        const requestedCursorKey = [QueryKeys.messagePageCursor, requestedId];
        if (queryClient.getQueryData<string | null>(requestedCursorKey) !== pageCursor) return;
        const messageKey = [QueryKeys.messages, requestedId];
        const current = queryClient.getQueryData<t.TMessage[]>(messageKey);
        if (!current?.length) return;
        const present = new Set(current.map((message) => message.messageId));
        const older = page.messages.reverse().filter((message) => !present.has(message.messageId));
        queryClient.setQueryData<t.TMessage[]>(messageKey, [...older, ...current]);
        queryClient.setQueryData(requestedCursorKey, page.nextCursor);
      },
      onSettled: (_page, _error, { conversationId: requestedId, requestId }) => {
        if (
          isMounted.current &&
          activeConversationId.current === requestedId &&
          latestOlderRequest.current === requestId
        ) {
          setCompletedOlderRequest((completed) => completed + 1);
        }
      },
    },
  );
  const resetMutation = mutation.reset;
  useEffect(() => {
    resetMutation();
  }, [conversationId, resetMutation]);
  return {
    hasOlder: typeof cursor === 'string' && cursor.length > 0,
    isLoadingOlder: mutation.isLoading,
    completedOlderRequest,
    loadOlderError: mutation.isError,
    loadOlder: (): boolean => {
      if (typeof cursor === 'string' && cursor.length > 0 && !mutation.isLoading) {
        const requestId = ++latestOlderRequest.current;
        mutation.mutate({ conversationId, cursor, requestId });
        return true;
      }
      return false;
    },
  };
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
        queryClient.setQueryData([QueryKeys.messagePageCursor, id], nextCursor);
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
