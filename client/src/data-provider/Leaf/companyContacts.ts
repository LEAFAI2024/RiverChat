import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { apiBaseUrl, request } from 'librechat-data-provider';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import type {
  WhatsAppCompanyContact,
  WhatsAppCompanyContactsPage,
} from '../../../../packages/data-provider/src/whatsappCompanyContacts';
import { isLeafSessionCurrent, subscribeLeafSession } from './session';
import { useWhatsAppSession } from './whatsapp';

const rootKey = 'leaf-whatsapp-company-contacts';
const sourceText = z
  .string()
  .max(4096)
  .refine((value) => !value.includes('\0'));
const requiredText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim() === value && !value.includes('\0'));
const routeText = requiredText(256);
const contactText = requiredText(512);
const cursorText = requiredText(4096);
const sourceTimestamp = z
  .string()
  .refine(
    (value) => /T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value) && Number.isFinite(Date.parse(value)),
  );
const companyContactSchema = z
  .object({
    chatId: routeText,
    chatTitle: sourceText.optional(),
    contactId: contactText,
    observedName: sourceText.optional(),
    firstSeenAt: sourceTimestamp,
    lastSeenAt: sourceTimestamp,
    lastSourceMessageId: contactText,
  })
  .strict();
const companyContactsPageSchema = z
  .object({
    items: z.array(companyContactSchema).max(50),
    nextCursor: cursorText.nullable(),
  })
  .strict();

export function validateWhatsAppCompanyContactsPage(
  response: unknown,
  cursor?: string,
): WhatsAppCompanyContactsPage {
  const page = companyContactsPageSchema.parse(response);
  const identities = page.items.map((item) => JSON.stringify([item.chatId, item.contactId]));
  if (
    new Set(identities).size !== identities.length ||
    (cursor !== undefined && page.nextCursor === cursor) ||
    page.items.some((item) => Date.parse(item.lastSeenAt) < Date.parse(item.firstSeenAt))
  ) {
    throw new Error('WHATSAPP_COMPANY_CONTACTS_PAGE_INVALID');
  }
  return page;
}

export function whatsappCompanyContactPath(accountId: string, chatId: string): string {
  const account = routeText.safeParse(accountId);
  const chat = routeText.safeParse(chatId);
  if (!account.success || !chat.success) {
    throw new Error('WHATSAPP_COMPANY_CONTACT_TARGET_INVALID');
  }
  const params = new URLSearchParams({ accountId, chatId });
  return `/whatsapp?${params.toString()}`;
}

/** Reads the company-account contact contract without coercing it into personal contacts. */
export function useWhatsAppCompanyContacts(
  userId: string,
  accountId: string,
  search = '',
  enabled = true,
) {
  const client = useQueryClient();
  const { session, active } = useWhatsAppSession(userId);
  const queryText = search.trim();
  const [settledSearch, setSettledSearch] = useState(queryText);
  const isSearchPending = settledSearch !== queryText;
  useEffect(() => {
    if (!isSearchPending) return;
    const timer = window.setTimeout(() => setSettledSearch(queryText), 200);
    return () => window.clearTimeout(timer);
  }, [queryText, isSearchPending]);

  const accountKey = useMemo(
    () => [rootKey, userId, session.generation, accountId],
    [userId, session.generation, accountId],
  );
  const previousAccount = useRef(accountKey);
  const queryKey = useMemo(() => [...accountKey, queryText], [accountKey, queryText]);
  const identity = JSON.stringify(queryKey);
  const readable = active && enabled && !!accountId.trim() && !isSearchPending;
  const current = useRef({ identity, readable });
  current.current = { identity, readable };
  const lifetime = useMemo(() => ({ identity, readable, retired: false }), [identity, readable]);
  useLayoutEffect(() => {
    lifetime.retired = false;
    return () => {
      lifetime.retired = true;
    };
  }, [lifetime]);

  const assertCurrent = () => {
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
    if (
      lifetime.retired ||
      current.current.identity !== lifetime.identity ||
      !lifetime.readable ||
      !current.current.readable
    ) {
      throw new Error('WHATSAPP_COMPANY_CONTACTS_READ_RETIRED');
    }
  };

  const query = useInfiniteQuery<WhatsAppCompanyContactsPage, Error>(
    queryKey,
    async ({ pageParam, signal }) => {
      await Promise.resolve();
      assertCurrent();
      if (signal?.aborted) throw new Error('WHATSAPP_COMPANY_CONTACTS_READ_RETIRED');
      if (pageParam !== undefined && !cursorText.safeParse(pageParam).success) {
        throw new Error('WHATSAPP_COMPANY_CONTACTS_CURSOR_INVALID');
      }
      const params = new URLSearchParams({ query: queryText });
      if (pageParam !== undefined) params.set('cursor', pageParam);
      const contactsPath = `/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(
        accountId,
      )}/contacts`;
      const result = await request.get<unknown>(`${apiBaseUrl()}${contactsPath}?${params}`, {
        signal,
      });
      assertCurrent();
      if (signal?.aborted) throw new Error('WHATSAPP_COMPANY_CONTACTS_READ_RETIRED');
      return validateWhatsAppCompanyContactsPage(result, pageParam);
    },
    {
      enabled: readable,
      retry: false,
      staleTime: 30_000,
      cacheTime: 300_000,
      keepPreviousData: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      select: (data) => {
        const identities = new Set<string>();
        const cursors = new Set<string>();
        for (const page of data.pages) {
          if (page.nextCursor !== null && cursors.has(page.nextCursor)) {
            throw new Error('WHATSAPP_COMPANY_CONTACTS_CURSOR_INVALID');
          }
          if (page.nextCursor !== null) cursors.add(page.nextCursor);
          for (const contact of page.items) {
            const identity = JSON.stringify([contact.chatId, contact.contactId]);
            if (identities.has(identity)) throw new Error('WHATSAPP_COMPANY_CONTACTS_PAGE_INVALID');
            identities.add(identity);
          }
        }
        return data;
      },
    },
  );

  useEffect(() => {
    const clear = () => {
      void client.cancelQueries(accountKey);
      client.removeQueries(accountKey);
    };
    const unsubscribe = subscribeLeafSession(clear);
    return () => {
      unsubscribe();
      clear();
    };
  }, [client, accountKey]);
  useEffect(() => {
    const previous = previousAccount.current;
    if (previous !== accountKey) client.removeQueries(previous);
    previousAccount.current = accountKey;
    if (!enabled) client.removeQueries(accountKey);
  }, [client, accountKey, enabled]);
  useEffect(() => {
    if (!readable) void client.cancelQueries(queryKey, { exact: true });
  }, [client, queryKey, readable]);

  return {
    ...query,
    active,
    isSearchPending,
    assertCurrent,
    data: readable && !query.isError ? query.data : undefined,
    refetch: () => {
      assertCurrent();
      return query.refetch();
    },
    fetchNextPage: () => {
      assertCurrent();
      return query.fetchNextPage({ cancelRefetch: false });
    },
  };
}

export function companyContactDisplayName(contact: WhatsAppCompanyContact): string {
  return contact.observedName?.trim() || contact.contactId;
}
