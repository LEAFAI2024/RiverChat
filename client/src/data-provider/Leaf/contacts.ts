import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { apiBaseUrl, request } from 'librechat-data-provider';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type {
  WhatsAppContact,
  WhatsAppContactsPage,
} from '../../../../packages/data-provider/src/contacts';
import { isLeafSessionCurrent, subscribeLeafSession } from './session';
import { useWhatsAppSession } from './whatsapp';

const rootKey = 'leaf-contacts';
const rawName = z.string().refine((value) => !value.includes('\0'));
const text = rawName.refine((value) => value.trim().length > 0);
const technicalName = /^\S+@(s\.whatsapp\.net|lid|g\.us|c\.us)$/i;
const timestamp = z
  .string()
  .datetime({ offset: true })
  .refine((value) => Number.isFinite(Date.parse(value)));
const nameSource = z.enum([
  'alias',
  'system_name',
  'full_name',
  'push_name',
  'business_name',
  'first_name',
]);
const contactSchema = z
  .object({
    id: z.string().regex(/^\d+@(s\.whatsapp\.net|lid)$/),
    accountId: text,
    source: z.literal('whatsapp'),
    scope: z.literal('personal'),
    names: z
      .object({
        alias: rawName.optional(),
        system_name: rawName.optional(),
        full_name: rawName.optional(),
        push_name: rawName.optional(),
        business_name: rawName.optional(),
        first_name: rawName.optional(),
      })
      .strict(),
    displayName: text.optional(),
    nameSource: nameSource.optional(),
    phone: text.optional(),
    updatedAt: timestamp,
  })
  .strict()
  .refine((contact) => {
    const expected = contactHumanName(contact);
    return (
      contact.displayName === expected.displayName && contact.nameSource === expected.nameSource
    );
  });
const pageSchema = z
  .object({
    items: z.array(contactSchema),
    nextCursor: text.nullable(),
    sourceReadAt: timestamp,
  })
  .strict();

export function contactHumanName(
  contact: WhatsAppContact,
): Pick<WhatsAppContact, 'displayName' | 'nameSource'> {
  for (const source of nameSource.options) {
    const name = contact.names[source];
    if (name !== undefined && name.trim() && !technicalName.test(name.trim())) {
      return { displayName: name, nameSource: source };
    }
  }
  return {};
}

/** The phone-number JID is the source evidence when WhatsApp has no saved phone field. */
export function contactPhoneLabel(contact: WhatsAppContact): string | undefined {
  if (contact.phone) return contact.phone;
  const match = /^(\d+)@s\.whatsapp\.net$/.exec(contact.id);
  return match ? `+${match[1]}` : undefined;
}

export function validateContactsPage(
  response: WhatsAppContactsPage,
  accountId: string,
  cursor?: string,
): WhatsAppContactsPage {
  const page = pageSchema.parse(response);
  if (
    page.items.some((contact) => contact.accountId !== accountId) ||
    new Set(page.items.map((contact) => contact.id)).size !== page.items.length ||
    (cursor !== undefined && page.nextCursor === cursor)
  )
    throw new Error('WHATSAPP_CONTACTS_PAGE_INVALID');
  return page;
}

export function whatsappContactPath(contact: WhatsAppContact, accountId: string): string {
  const validated = contactSchema.parse(contact);
  if (!accountId.trim() || validated.accountId !== accountId) {
    throw new Error('WHATSAPP_CONTACT_SCOPE_INVALID');
  }
  return `/whatsapp?accountId=${encodeURIComponent(accountId)}&chatId=${encodeURIComponent(validated.id)}`;
}

const cleanupSubscriptions = new WeakMap<QueryClient, () => void>();

/** Cached contacts must still clear on logout after their screen has unmounted. */
function retainSessionCleanup(client: QueryClient) {
  if (cleanupSubscriptions.has(client)) return;
  const unsubscribeSession = subscribeLeafSession(() => client.removeQueries([rootKey]));
  const unsubscribeCache = client.getQueryCache().subscribe((event) => {
    if (event?.type !== 'removed' || client.getQueryCache().findAll([rootKey]).length > 0) return;
    unsubscribeSession();
    unsubscribeCache();
    cleanupSubscriptions.delete(client);
  });
  cleanupSubscriptions.set(client, unsubscribeSession);
}

export function useWhatsAppContacts(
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
      throw new Error('WHATSAPP_CONTACTS_READ_RETIRED');
    }
  };
  const query = useInfiniteQuery<WhatsAppContactsPage, Error>(
    queryKey,
    async ({ pageParam, signal }) => {
      await Promise.resolve();
      assertCurrent();
      if (signal?.aborted) throw new Error('WHATSAPP_CONTACTS_READ_RETIRED');
      if (pageParam !== undefined && !text.safeParse(pageParam).success) {
        throw new Error('WHATSAPP_CONTACTS_CURSOR_INVALID');
      }
      const params = new URLSearchParams({ query: queryText });
      if (pageParam !== undefined) params.set('cursor', pageParam);
      const result = await request.get<WhatsAppContactsPage>(
        `${apiBaseUrl()}/api/auth/leaf/whatsapp/accounts/${encodeURIComponent(accountId)}/contacts?${params}`,
        { signal },
      );
      assertCurrent();
      if (signal?.aborted) throw new Error('WHATSAPP_CONTACTS_READ_RETIRED');
      return validateContactsPage(result, accountId, pageParam);
    },
    {
      enabled: readable,
      retry: false,
      staleTime: 30_000,
      cacheTime: 300_000,
      keepPreviousData: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      getNextPageParam: (page) => {
        if (page.nextCursor === null) return undefined;
        return page.nextCursor;
      },
      select: (data) => {
        const ids = new Set<string>();
        const cursors = new Set<string>();
        for (const page of data.pages) {
          if (page.nextCursor !== null && cursors.has(page.nextCursor)) {
            throw new Error('WHATSAPP_CONTACTS_CURSOR_INVALID');
          }
          if (page.nextCursor !== null) cursors.add(page.nextCursor);
          for (const contact of page.items) {
            if (ids.has(contact.id)) throw new Error('WHATSAPP_CONTACTS_PAGE_INVALID');
            ids.add(contact.id);
          }
        }
        return data;
      },
    },
  );
  useEffect(() => {
    retainSessionCleanup(client);
  }, [client, session.generation, accountKey, enabled]);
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
