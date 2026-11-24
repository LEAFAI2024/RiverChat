import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { apiBaseUrl, PermissionTypes, Permissions, request } from 'librechat-data-provider';
import type { ProjectInviteePage } from '../../../../packages/data-provider/src/projectContacts';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';
import useHasAccess from '~/hooks/Roles/useHasAccess';

const rootKey = 'leaf-project-contacts';
const groupIdSchema = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const text = z.string().refine((value) => value.trim().length > 0 && !value.includes('\0'));
const inviteeSchema = z
  .object({
    userId: z.string().regex(/^[a-f\d]{24}$/i),
    displayName: text,
    email: text.optional(),
  })
  .strict();
const pageSchema = z
  .object({
    groupId: groupIdSchema,
    items: z.array(inviteeSchema).max(20),
    coverage: z.enum(['complete', 'partial']),
    hasMore: z.boolean(),
    nextCursor: text.nullable(),
  })
  .strict();

export function validateProjectInviteePage(
  response: ProjectInviteePage,
  groupId: string,
  cursor?: string,
): ProjectInviteePage {
  const page = pageSchema.parse(response);
  if (
    page.groupId !== groupId ||
    page.hasMore !== (page.nextCursor !== null) ||
    (cursor !== undefined && page.nextCursor === cursor) ||
    new Set(page.items.map((item) => item.userId)).size !== page.items.length
  )
    throw new Error('PROJECT_CONTACTS_PAGE_INVALID');
  return page;
}

export function useProjectContacts(userId: string, groupId: string, search = '', enabled = true) {
  const client = useQueryClient();
  const canUseContacts = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.USE,
  });
  const canReadContacts = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.READ,
  });
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(userId).generation,
  );
  const session = useMemo(() => ({ accountId: userId, generation }), [userId, generation]);
  const active = isLeafSessionCurrent(session);
  const queryText = search.trim();
  const readable =
    canUseContacts &&
    canReadContacts &&
    active &&
    enabled &&
    text.safeParse(userId).success &&
    groupIdSchema.safeParse(groupId).success;
  const queryKey = useMemo(
    () => [rootKey, userId, generation, groupId, queryText],
    [userId, generation, groupId, queryText],
  );
  const identity = JSON.stringify(queryKey);
  const current = useRef({ identity, readable });
  current.current = { identity, readable };
  const lifetime = useMemo(() => ({ identity, retired: false }), [identity]);
  useLayoutEffect(() => {
    lifetime.retired = false;
    return () => {
      lifetime.retired = true;
    };
  }, [lifetime]);
  useEffect(
    () => subscribeLeafSession(() => client.removeQueries([rootKey, userId])),
    [client, userId],
  );
  const assertCurrent = () => {
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
    if (
      lifetime.retired ||
      current.current.identity !== lifetime.identity ||
      !readable ||
      !current.current.readable
    )
      throw new Error('PROJECT_CONTACTS_READ_RETIRED');
  };
  const query = useInfiniteQuery<ProjectInviteePage, Error>(
    queryKey,
    async ({ pageParam, signal }) => {
      assertCurrent();
      if (signal?.aborted) throw new Error('PROJECT_CONTACTS_READ_RETIRED');
      if (pageParam !== undefined && !text.safeParse(pageParam).success)
        throw new Error('PROJECT_CONTACTS_CURSOR_INVALID');
      const params = new URLSearchParams({ search: queryText, includeSelf: 'true' });
      if (pageParam !== undefined) params.set('cursor', pageParam);
      const page = await request.get<ProjectInviteePage>(
        `${apiBaseUrl()}/api/auth/leaf/contacts/groups/${encodeURIComponent(groupId)}/invitees?${params}`,
        { signal },
      );
      assertCurrent();
      return validateProjectInviteePage(page, groupId, pageParam);
    },
    {
      enabled: readable,
      retry: false,
      staleTime: 30_000,
      cacheTime: 0,
      keepPreviousData: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      select: (data) => {
        const ids = new Set<string>();
        const cursors = new Set<string>();
        for (const page of data.pages) {
          if (page.nextCursor !== null && cursors.has(page.nextCursor))
            throw new Error('PROJECT_CONTACTS_CURSOR_INVALID');
          if (page.nextCursor !== null) cursors.add(page.nextCursor);
          for (const item of page.items) {
            if (ids.has(item.userId)) throw new Error('PROJECT_CONTACTS_PAGE_INVALID');
            ids.add(item.userId);
          }
        }
        return data;
      },
    },
  );
  return {
    ...query,
    active,
    assertCurrent,
    data: readable && !query.isError ? query.data : undefined,
    fetchNextPage: () => {
      assertCurrent();
      return query.fetchNextPage({ cancelRefetch: false });
    },
    refetch: () => {
      assertCurrent();
      return query.refetch();
    },
  };
}
