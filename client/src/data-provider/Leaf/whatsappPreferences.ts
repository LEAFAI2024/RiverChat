import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { isAxiosError } from 'axios';
import { request } from 'librechat-data-provider';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import type {
  WhatsAppPreferredChat,
  WhatsAppChatPreferences,
  WhatsAppPage,
  WhatsAppPreferenceInput,
  WhatsAppReadPosition,
} from '../../../../packages/data-provider/src/whatsapp';
import type {
  WhatsAppChatFilter,
  WhatsAppChatSort,
} from '../../../../packages/data-provider/src/whatsappGroup';
import { useWhatsAppOwnerScope, whatsappAccountUrl } from './whatsappConnection';

const id = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => !!value.trim() && !value.includes('\0'));
const pageCursor = z
  .string()
  .min(1)
  .max(4096)
  .refine((value) => !!value.trim() && !value.includes('\0'));
const position = z
  .object({
    messageId: id,
    timestamp: z
      .string()
      .datetime({ offset: true })
      .refine(
        (value) =>
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
          Number.isFinite(Date.parse(value)),
      ),
  })
  .strict();
export const whatsappPreferencesSchema: z.ZodType<WhatsAppChatPreferences> = z
  .object({
    chatId: id,
    pinned: z.boolean(),
    dailySummaryEnabled: z.boolean(),
    readPosition: position.nullable(),
    unreadCount: z.number().int().nonnegative().safe().nullable(),
    unreadScope: z.literal('captured_history'),
  })
  .strict();
const inputSchema: z.ZodType<WhatsAppPreferenceInput> = z.union([
  z.object({ pinned: z.boolean() }).strict(),
  z.object({ dailySummaryEnabled: z.boolean() }).strict(),
  z.object({ readPosition: position }).strict(),
]);
const chatSchema = z
  .object({
    id,
    title: z.string().optional(),
    lastMessageAt: z.string().datetime({ offset: true }),
    mode: z.enum(['off', 'draft', 'auto']).nullable(),
    preferences: whatsappPreferencesSchema,
  })
  .strict()
  .refine((chat) => chat.id === chat.preferences.chatId);
const pageSchema = z
  .object({ items: z.array(chatSchema), nextCursor: pageCursor.nullable() })
  .strict();

/** Compare source positions at microsecond precision with PostgreSQL C-order ID ties. */
export function compareReadPositions(
  left: WhatsAppReadPosition,
  right: WhatsAppReadPosition,
): number {
  const utc = (timestamp: string) =>
    new Date(timestamp)
      .toISOString()
      .replace(/\.\d{3}Z$/, `.${(timestamp.match(/\.(\d+)/)?.[1] ?? '').padEnd(6, '0')}Z`);
  const a = utc(left.timestamp);
  const b = utc(right.timestamp);
  if (a !== b) return a < b ? -1 : 1;
  const leftId = Array.from(left.messageId);
  const rightId = Array.from(right.messageId);
  for (let i = 0; i < Math.min(leftId.length, rightId.length); i++) {
    const leftCode = leftId[i].codePointAt(0);
    const rightCode = rightId[i].codePointAt(0);
    if (leftCode === undefined || rightCode === undefined)
      throw new Error('WHATSAPP_PREFERENCES_INVALID');
    if (leftCode !== rightCode) return leftCode - rightCode;
  }
  return leftId.length - rightId.length;
}

/** Pass only a rendered, explicitly viewed message's original ID/timestamp to markRead. */
export function useWhatsAppPreferences(userId: string, accountId: string, chatId: string) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const identity = JSON.stringify([userId, scope.session.generation, accountId, chatId]);
  const active = scope.active && !!accountId.trim() && !!chatId.trim();
  const current = useRef({ identity, active });
  current.current = { identity, active };
  useEffect(() => {
    current.current = { identity, active };
    return () => {
      current.current.active = false;
    };
  }, [identity, active]);
  const mutation = useMutation<
    { result: WhatsAppChatPreferences; identity: string },
    Error,
    { input: WhatsAppPreferenceInput; identity: string }
  >(
    async ({ input, identity: startedIdentity }) => {
      const check = () => {
        scope.check();
        if (
          !current.current.active ||
          current.current.identity !== startedIdentity ||
          identity !== startedIdentity
        )
          throw new Error('WHATSAPP_PREFERENCE_RETIRED');
      };
      check();
      const parsed = inputSchema.parse(input);
      const result = whatsappPreferencesSchema.parse(
        await request.patch(
          `${whatsappAccountUrl(accountId)}/chats/${encodeURIComponent(chatId)}/preferences`,
          parsed,
        ),
      );
      check();
      if (
        result.chatId !== chatId ||
        ('pinned' in parsed && result.pinned !== parsed.pinned) ||
        ('dailySummaryEnabled' in parsed &&
          result.dailySummaryEnabled !== parsed.dailySummaryEnabled)
      )
        throw new Error('WHATSAPP_PREFERENCES_INVALID');
      if (
        'readPosition' in parsed &&
        (result.readPosition === null ||
          compareReadPositions(result.readPosition, parsed.readPosition) < 0)
      )
        throw new Error('WHATSAPP_PREFERENCES_INVALID');
      await scope.queryClient.invalidateQueries({
        predicate: (query) =>
          query.queryKey[0] === 'leaf-whatsapp' &&
          query.queryKey[1] === userId &&
          query.queryKey[2] === scope.session.generation &&
          query.queryKey[3] === accountId &&
          (query.queryKey.includes('chats') || query.queryKey.includes('preferences')),
      });
      check();
      return { result, identity: startedIdentity };
    },
    { retry: false },
  );
  const { reset, mutate: send, mutateAsync: sendAsync } = mutation;
  useEffect(() => reset(), [reset, identity]);
  const mutate = useCallback(
    (input: WhatsAppPreferenceInput) => send({ input, identity }),
    [send, identity],
  );
  const mutateAsync = useCallback(
    async (input: WhatsAppPreferenceInput) => {
      const response = await sendAsync({ input, identity });
      return response.result;
    },
    [sendAsync, identity],
  );
  const setPinned = useCallback((pinned: boolean) => mutate({ pinned }), [mutate]);
  const markRead = useCallback(
    (readPosition: WhatsAppReadPosition) => mutate({ readPosition }),
    [mutate],
  );
  const markReadAsync = useCallback(
    (readPosition: WhatsAppReadPosition) => mutateAsync({ readPosition }),
    [mutateAsync],
  );
  const currentMutation = active && mutation.variables?.identity === identity;
  return {
    ...mutation,
    status: currentMutation ? mutation.status : 'idle',
    variables: currentMutation ? mutation.variables?.input : undefined,
    data:
      currentMutation && !mutation.isError && mutation.data?.identity === identity
        ? mutation.data.result
        : undefined,
    isSuccess: currentMutation && mutation.isSuccess,
    isError: currentMutation && mutation.isError,
    isIdle: !currentMutation || mutation.isIdle,
    error: currentMutation ? mutation.error : null,
    isLoading: currentMutation && mutation.isLoading,
    mutate,
    mutateAsync,
    setPinned,
    markRead,
    markReadAsync,
  };
}

/** Server owns pin ordering and unread filtering before pagination. */
export function useWhatsAppPreferredChats(
  userId: string,
  accountId: string,
  live = false,
  search = '',
  kind: WhatsAppChatFilter = 'all',
  sort: WhatsAppChatSort = 'newest',
  unread = false,
) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const term = search.trim();
  const [settled, setSettled] = useState(term);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(term), 250);
    return () => window.clearTimeout(timer);
  }, [term]);
  const isSearchPending = settled !== term;
  const queryKey = useMemo(
    () => [
      'leaf-whatsapp',
      userId,
      scope.session.generation,
      accountId,
      'chats',
      'preferences',
      term,
      kind,
      sort,
      unread,
    ],
    [userId, scope.session.generation, accountId, term, kind, sort, unread],
  );
  const identity = JSON.stringify(queryKey);
  const readable = scope.active && !!accountId.trim() && !isSearchPending;
  const current = useRef({ identity, readable });
  current.current = { identity, readable };
  const query = useInfiniteQuery<WhatsAppPage<WhatsAppPreferredChat>, Error>(
    queryKey,
    async ({ pageParam, signal }) => {
      const check = () => {
        scope.check();
        if (signal?.aborted || current.current.identity !== identity || !current.current.readable)
          throw new Error('WHATSAPP_READ_RETIRED');
      };
      check();
      const params = new URLSearchParams();
      if (pageParam !== undefined) params.set('cursor', pageCursor.parse(pageParam));
      if (term) params.set('search', term);
      if (kind !== 'all') params.set('kind', kind);
      if (sort !== 'newest') params.set('sort', sort);
      if (unread) params.set('unread', 'true');
      const suffix = params.size ? `?${params.toString()}` : '';
      const result = pageSchema.parse(
        await request.get(`${whatsappAccountUrl(accountId)}/chats/preferred${suffix}`, { signal }),
      );
      check();
      if (pageParam !== undefined && result.nextCursor === pageParam)
        throw new Error('WHATSAPP_PAGE_INVALID');
      return result;
    },
    {
      enabled: readable,
      retry: false,
      cacheTime: 0,
      keepPreviousData: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      getNextPageParam: (page) => (page.nextCursor === null ? undefined : page.nextCursor),
      structuralSharing: (_old, data) => {
        const end = data.pages.findIndex((page) => page.nextCursor === null);
        return end < 0
          ? data
          : { pages: data.pages.slice(0, end + 1), pageParams: data.pageParams.slice(0, end + 1) };
      },
      select: (data) => {
        const seen = new Set<string>();
        return {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            items: page.items.filter((chat) => {
              if (seen.has(chat.id)) return false;
              seen.add(chat.id);
              return true;
            }),
          })),
        };
      },
    },
  );
  const { queryClient } = scope;
  useEffect(() => {
    if (!readable) void queryClient.cancelQueries(queryKey, { exact: true });
    return () => {
      void queryClient.cancelQueries(queryKey, { exact: true });
    };
  }, [queryClient, queryKey, readable]);
  const { refetch, error } = query;
  const transientError = isAxiosError(error) && (!error.response || error.response.status >= 500);
  useEffect(() => {
    if (!live || !readable || (error && !transientError)) return;
    const timer = window.setInterval(() => {
      if (
        document.visibilityState !== 'visible' ||
        current.current.identity !== identity ||
        !current.current.readable ||
        queryClient.getQueryState(queryKey)?.fetchStatus === 'fetching'
      )
        return;
      void refetch({ cancelRefetch: false });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [live, readable, error, transientError, identity, queryClient, queryKey, refetch]);
  return {
    ...query,
    isSearchPending,
    data: readable && (!error || transientError) ? query.data : undefined,
  };
}
