import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { isAxiosError } from 'axios';
import { apiBaseUrl, PermissionTypes, Permissions, request } from 'librechat-data-provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CommunityContactsSnapshot } from '../../../../packages/data-provider/src/communitycontacts';
import useHasAccess from '~/hooks/Roles/useHasAccess';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';

const rootKey = 'leaf-community-contacts';
const text = z.string().refine((value) => value.trim().length > 0 && !value.includes('\0'));
const sourceId = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const timestamp = z
  .string()
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value,
  );
const roleSchema = z.object({ roleId: sourceId, name: text }).strict();
const snapshotSchema = z
  .object({
    sourceTool: z.literal('get_users_by_group'),
    groupId: sourceId,
    sourceReadAt: timestamp,
    sourceLimit: z.number().int().positive().safe().max(200),
    coverage: z.literal('bounded_source_response'),
    items: z
      .array(
        z
          .object({
            source: z.literal('pms'),
            scope: z.literal('community'),
            groupId: sourceId,
            leafUserId: sourceId,
            legalName: text.optional(),
            email: text.optional(),
            phone: text.optional(),
            roles: z.array(roleSchema),
          })
          .strict(),
      )
      .max(200),
  })
  .strict();

export function validateCommunityContactsSnapshot(
  response: CommunityContactsSnapshot,
  groupId: string,
): CommunityContactsSnapshot {
  const snapshot = snapshotSchema.parse(response);
  if (
    snapshot.groupId !== groupId ||
    snapshot.items.length > snapshot.sourceLimit ||
    new Set(snapshot.items.map((item) => item.leafUserId)).size !== snapshot.items.length ||
    snapshot.items.some(
      (item) =>
        item.groupId !== groupId ||
        new Set(item.roles.map((role) => role.roleId)).size !== item.roles.length,
    )
  ) {
    throw new Error('COMMUNITY_CONTACTS_SNAPSHOT_INVALID');
  }
  return snapshot;
}

export function useCommunityContacts(userId: string, groupId: string) {
  const client = useQueryClient();
  const canUse = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.USE,
  });
  const canRead = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.READ,
  });
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(userId).generation,
  );
  const session = useMemo(() => ({ accountId: userId, generation }), [userId, generation]);
  const active = isLeafSessionCurrent(session);
  const readable =
    canUse &&
    canRead &&
    active &&
    text.safeParse(userId).success &&
    sourceId.safeParse(groupId).success;
  const queryKey = useMemo(
    () => [rootKey, userId, generation, groupId],
    [userId, generation, groupId],
  );
  const lifetime = useMemo(
    () => ({
      queryKey,
      session,
      readable,
      retired: false,
      controller: null as AbortController | null,
    }),
    [queryKey, session, readable],
  );
  const current = useRef(lifetime);
  current.current = lifetime;
  const assertCurrent = () => {
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
    if (lifetime.retired || current.current !== lifetime || !lifetime.readable) {
      throw new Error('COMMUNITY_CONTACTS_RETIRED');
    }
  };
  useLayoutEffect(() => {
    lifetime.retired = false;
    const removeCache = () => {
      client.removeQueries(queryKey, { exact: true });
      for (const mutation of client
        .getMutationCache()
        .findAll({ mutationKey: queryKey, exact: true })) {
        client.getMutationCache().remove(mutation);
      }
    };
    const unsubscribe = subscribeLeafSession(() => {
      lifetime.controller?.abort();
      removeCache();
    });
    return () => {
      lifetime.retired = true;
      lifetime.controller?.abort();
      unsubscribe();
      removeCache();
    };
  }, [client, queryKey, lifetime]);
  const base = `${apiBaseUrl()}/api/auth/leaf/contacts/groups/${encodeURIComponent(groupId)}`;
  const query = useQuery<CommunityContactsSnapshot, Error>(
    queryKey,
    async ({ signal }) => {
      const check = () => {
        assertCurrent();
        if (signal?.aborted) throw new Error('COMMUNITY_CONTACTS_RETIRED');
      };
      check();
      const result = await request.get<CommunityContactsSnapshot>(base, { signal });
      check();
      return validateCommunityContactsSnapshot(result, groupId);
    },
    {
      enabled: readable,
      retry: false,
      staleTime: 0,
      cacheTime: 300_000,
      keepPreviousData: false,
      refetchInterval: 60_000,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    },
  );
  const mutation = useMutation<CommunityContactsSnapshot, Error, typeof lifetime>(
    async (attempt) => {
      assertCurrent();
      if (attempt !== lifetime || attempt.controller) throw new Error('COMMUNITY_CONTACTS_RETIRED');
      const controller = new AbortController();
      attempt.controller = controller;
      const check = () => {
        assertCurrent();
        if (controller.signal.aborted) throw new Error('COMMUNITY_CONTACTS_RETIRED');
      };
      try {
        await client.cancelQueries(queryKey, { exact: true });
        check();
        const result: CommunityContactsSnapshot = await request.post(
          `${base}/sync`,
          {},
          {
            signal: controller.signal,
          },
        );
        check();
        return validateCommunityContactsSnapshot(result, groupId);
      } finally {
        attempt.controller = null;
      }
    },
    {
      mutationKey: queryKey,
      retry: false,
      onSuccess: (snapshot, attempt) => {
        assertCurrent();
        if (attempt !== lifetime || attempt.retired) throw new Error('COMMUNITY_CONTACTS_RETIRED');
        client.setQueryData(queryKey, snapshot);
      },
    },
  );
  const mutationCurrent = mutation.variables === lifetime;
  const missing =
    readable &&
    query.isError &&
    isAxiosError(query.error) &&
    query.error.response?.status === 404 &&
    query.error.response?.data?.error_code === 'CONTACTS_COMMUNITY_NOT_FOUND';
  const accessDenied =
    query.isError &&
    isAxiosError(query.error) &&
    [401, 403].includes(query.error.response?.status ?? 0);
  useEffect(() => {
    if (!active) client.removeQueries([rootKey, userId]);
    else if (!readable) client.removeQueries(queryKey, { exact: true });
  }, [client, userId, queryKey, active, readable]);
  return {
    active,
    generation,
    readable,
    assertCurrent,
    data: readable && !accessDenied && !missing ? query.data : undefined,
    error: readable ? query.error : null,
    missing,
    isLoading: readable && query.isLoading && query.isFetching,
    isRechecking: readable && query.isFetching && query.data !== undefined,
    isFetching: readable && query.isFetching,
    isSyncing: readable && mutationCurrent && mutation.isLoading,
    syncError: readable && mutationCurrent ? mutation.error : null,
    syncSucceeded: readable && mutationCurrent && mutation.isSuccess,
    retry: () => {
      assertCurrent();
      return query.refetch();
    },
    startSync: () => {
      assertCurrent();
      mutation.mutate(lifetime);
    },
    sync: () => {
      assertCurrent();
      return mutation.mutateAsync(lifetime);
    },
  };
}
