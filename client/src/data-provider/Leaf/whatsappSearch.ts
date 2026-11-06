import { useEffect, useMemo, useRef } from 'react';
import { z } from 'zod';
import { request } from 'librechat-data-provider';
import { useInfiniteQuery } from '@tanstack/react-query';
import type {
  WhatsAppMessage,
  WhatsAppPage,
} from '../../../../packages/data-provider/src/whatsapp';
import type { WhatsAppMessageQuery } from '../../../../packages/data-provider/src/whatsappSearch';
import { useWhatsAppOwnerScope, whatsappAccountUrl } from './whatsappConnection';
import { whatsappMessageSchema } from './whatsappGroup';

export const WHATSAPP_SEARCH_MAX_LENGTH = 256;

const pageSchema = z
  .object({
    items: z.array(whatsappMessageSchema),
    nextCursor: z.string().min(1).nullable(),
  })
  .strict();

/** Explicit, conversation-scoped history lookup; never automatically walks old pages. */
export function useWhatsAppMessageSearch(
  userId: string,
  accountId: string,
  chatId: string,
  filters: WhatsAppMessageQuery,
  enabled: boolean,
) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const { search, type, senderId, after, before } = filters;
  const queryKey = useMemo(
    () => [
      'leaf-whatsapp',
      userId,
      scope.session.generation,
      accountId,
      chatId,
      'message-search',
      search ?? '',
      type ?? 'all',
      senderId,
      after,
      before,
    ],
    [userId, scope.session.generation, accountId, chatId, search, type, senderId, after, before],
  );
  const identity = JSON.stringify(queryKey);
  const readable = scope.active && enabled && !!accountId.trim() && !!chatId.trim();
  const lifetime = useMemo(() => ({ identity, readable, retired: false }), [identity, readable]);
  const current = useRef({ identity, readable });
  current.current = { identity, readable };
  const requestedCursors = useRef({ identity, values: new Set<string>() });
  if (requestedCursors.current.identity !== identity) {
    requestedCursors.current = { identity, values: new Set<string>() };
  }
  const assertCurrent = () => {
    scope.check();
    if (lifetime.retired || current.current.identity !== identity || !current.current.readable)
      throw new Error('WHATSAPP_READ_RETIRED');
  };
  const query = useInfiniteQuery<WhatsAppPage<WhatsAppMessage>, Error>(
    queryKey,
    async ({ pageParam, signal }) => {
      const check = () => {
        assertCurrent();
        if (signal?.aborted) throw new Error('WHATSAPP_READ_RETIRED');
      };
      check();
      const cursors = requestedCursors.current;
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries({ search, type, senderId, after, before }))
        if (value !== undefined && value !== '') params.set(key, value);
      if (pageParam !== undefined) {
        if (typeof pageParam !== 'string') throw new Error('WHATSAPP_CURSOR_INVALID');
        if (cursors.values.has(pageParam)) throw new Error('WHATSAPP_SEARCH_PAGE_INVALID');
        cursors.values.add(pageParam);
        params.set('cursor', pageParam);
      }
      try {
        const result = await request.get(
          `${whatsappAccountUrl(accountId)}/chats/${encodeURIComponent(chatId)}/messages?${params}`,
          { signal },
        );
        check();
        const page = pageSchema.parse(result);
        if (
          page.items.some((item) => item.chatId !== chatId) ||
          new Set(page.items.map((item) => item.id)).size !== page.items.length ||
          (page.nextCursor !== null && cursors.values.has(page.nextCursor))
        )
          throw new Error('WHATSAPP_SEARCH_PAGE_INVALID');
        return page;
      } catch (error) {
        if (pageParam !== undefined) cursors.values.delete(pageParam);
        throw error;
      }
    },
    {
      enabled: readable,
      retry: false,
      cacheTime: 0,
      keepPreviousData: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    },
  );
  const { queryClient } = scope;
  const refetch = (...args: Parameters<typeof query.refetch>) => {
    assertCurrent();
    requestedCursors.current = { identity, values: new Set<string>() };
    return query.refetch(...args);
  };
  useEffect(() => {
    lifetime.retired = false;
    if (!readable) void queryClient.cancelQueries(queryKey, { exact: true });
    return () => {
      lifetime.retired = true;
      void queryClient.cancelQueries(queryKey, { exact: true });
    };
  }, [queryClient, queryKey, readable, lifetime]);
  return {
    ...query,
    refetch,
    active: scope.active,
    assertCurrent,
    data: readable && !query.isError ? query.data : undefined,
    fetchNextPage: () => {
      assertCurrent();
      return query.fetchNextPage();
    },
  };
}
