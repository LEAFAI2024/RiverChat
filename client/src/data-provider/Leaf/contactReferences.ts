import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { z } from 'zod';
import { apiBaseUrl, request } from 'librechat-data-provider';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ContactSourceLink,
  ContactInteractionsPage,
} from '../../../../packages/data-provider/src/contacts';
import { isLeafSessionCurrent, subscribeLeafSession } from './session';
import { useWhatsAppSession } from './whatsapp';

const rootKey = 'leaf-contact-references';
const text = z.string().refine((value) => value.trim().length > 0 && !value.includes('\0'));
const jidSchema = z.string().regex(/^\d+@(s\.whatsapp\.net|lid)$/);
const linkSchema = z
  .object({
    contactId: z.string().uuid(),
    accountId: text,
    jid: jidSchema,
    source: z.literal('whatsapp'),
    scope: z.literal('personal'),
  })
  .strict();
const pageSchema = z
  .object({
    items: z.array(
      z
        .object({
          interactionId: z.string().uuid(),
          contactId: z.string().uuid(),
          accountId: text,
          chatId: jidSchema,
          messageId: text,
          timestamp: z
            .string()
            .datetime({ offset: true })
            .refine((value) => Number.isFinite(Date.parse(value))),
          source: z.literal('whatsapp'),
          scope: z.literal('personal'),
        })
        .strict(),
    ),
    nextCursor: text.nullable(),
  })
  .strict();

export function validateContactSourceLink(
  response: ContactSourceLink,
  accountId: string,
  jid: string,
): ContactSourceLink {
  const link = linkSchema.parse(response);
  if (link.accountId !== accountId || link.jid !== jid)
    throw new Error('CONTACT_REFERENCE_SCOPE_INVALID');
  return link;
}

export function validateContactInteractions(
  response: ContactInteractionsPage,
  link: ContactSourceLink,
  cursor?: string,
): ContactInteractionsPage {
  const page = pageSchema.parse(response);
  if (
    page.items.some(
      (item) =>
        item.contactId !== link.contactId ||
        item.accountId !== link.accountId ||
        item.chatId !== link.jid,
    ) ||
    (cursor !== undefined && page.nextCursor === cursor)
  )
    throw new Error('CONTACT_INTERACTIONS_SCOPE_INVALID');
  return page;
}

/** Resolve is an idempotent local source mapping; it never sends a WhatsApp message. */
export function useContactReferences(
  userId: string,
  accountId: string,
  jid: string,
  enabled = true,
) {
  const client = useQueryClient();
  const { session, active } = useWhatsAppSession(userId);
  const readable =
    active && enabled && text.safeParse(accountId).success && jidSchema.safeParse(jid).success;
  const scopeKey = useMemo(
    () => [rootKey, userId, session.generation, accountId, jid],
    [userId, session.generation, accountId, jid],
  );
  const lifetime = useMemo(
    () => ({ scopeKey, retired: false, readable, resolveRequest: 0, historyRequest: 0 }),
    [scopeKey, readable],
  );
  const current = useRef(lifetime);
  current.current = lifetime;
  const assertCurrent = () => {
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
    if (lifetime.retired || current.current !== lifetime || !lifetime.readable)
      throw new Error('CONTACT_REFERENCE_READ_RETIRED');
  };
  useLayoutEffect(() => {
    lifetime.retired = false;
    const unsubscribe = subscribeLeafSession(() => client.removeQueries([rootKey]));
    return () => {
      lifetime.retired = true;
      unsubscribe();
      client.removeQueries(scopeKey);
    };
  }, [client, scopeKey, lifetime]);
  const base = `${apiBaseUrl()}/api/auth/leaf/contacts/accounts/${encodeURIComponent(accountId)}/contacts/${encodeURIComponent(jid)}`;
  const reference = useQuery<ContactSourceLink, Error>(
    [...scopeKey, 'resolve'],
    async ({ signal }) => {
      const requestId = ++lifetime.resolveRequest;
      const check = () => {
        assertCurrent();
        if (signal?.aborted || requestId !== lifetime.resolveRequest)
          throw new Error('CONTACT_REFERENCE_READ_RETIRED');
      };
      await Promise.resolve();
      check();
      const response: ContactSourceLink = await request.post(`${base}/resolve`, {}, { signal });
      check();
      return validateContactSourceLink(response, accountId, jid);
    },
    {
      enabled: readable,
      retry: false,
      staleTime: Infinity,
      cacheTime: 0,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    },
  );
  const link = readable && reference.isSuccess ? reference.data : undefined;
  const interactions = useInfiniteQuery<ContactInteractionsPage, Error>(
    [...scopeKey, 'interactions', link?.contactId],
    async ({ pageParam, signal }) => {
      const requestId = ++lifetime.historyRequest;
      const check = () => {
        assertCurrent();
        if (signal?.aborted || requestId !== lifetime.historyRequest)
          throw new Error('CONTACT_REFERENCE_READ_RETIRED');
        if (!link) throw new Error('CONTACT_REFERENCE_REQUIRED');
      };
      await Promise.resolve();
      check();
      if (pageParam !== undefined && !text.safeParse(pageParam).success)
        throw new Error('CONTACT_INTERACTIONS_CURSOR_INVALID');
      const cursor: string | undefined = pageParam;
      const url =
        cursor === undefined
          ? `${base}/interactions`
          : `${base}/interactions?cursor=${encodeURIComponent(cursor)}`;
      const response = await request.get<ContactInteractionsPage>(url, { signal });
      check();
      if (!link) throw new Error('CONTACT_REFERENCE_REQUIRED');
      return validateContactInteractions(response, link, cursor);
    },
    {
      enabled: readable && !!link,
      retry: false,
      staleTime: Infinity,
      cacheTime: 0,
      keepPreviousData: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      getNextPageParam: (page) => (page.nextCursor === null ? undefined : page.nextCursor),
      select: (data) => {
        const ids = new Set<string>();
        const messages = new Set<string>();
        const cursors = new Set<string>();
        for (const page of data.pages) {
          if (page.nextCursor !== null) {
            if (cursors.has(page.nextCursor))
              throw new Error('CONTACT_INTERACTIONS_CURSOR_INVALID');
            cursors.add(page.nextCursor);
          }
          for (const item of page.items) {
            if (ids.has(item.interactionId) || messages.has(item.messageId))
              throw new Error('CONTACT_INTERACTIONS_DUPLICATE');
            ids.add(item.interactionId);
            messages.add(item.messageId);
          }
        }
        return data;
      },
    },
  );
  const error = reference.error ?? interactions.error;
  useEffect(() => {
    if (!readable) client.removeQueries(scopeKey);
  }, [client, scopeKey, readable]);
  return {
    active: readable,
    error,
    referenceError: reference.error,
    link: error ? undefined : link,
    data: readable && !!link && !error ? interactions.data : undefined,
    isLoading: readable && (reference.isFetching || (!!link && interactions.isLoading)),
    isFetching: reference.isFetching || interactions.isFetching,
    isFetchingNextPage: interactions.isFetchingNextPage,
    hasNextPage: readable && !error && interactions.hasNextPage,
    retry: () => {
      assertCurrent();
      if (reference.isError || !link) return reference.refetch();
      return interactions.refetch();
    },
    fetchNextPage: () => {
      assertCurrent();
      if (!link || error) throw new Error('CONTACT_REFERENCE_REQUIRED');
      return interactions.fetchNextPage({ cancelRefetch: false });
    },
  };
}
