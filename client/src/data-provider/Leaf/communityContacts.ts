import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { isAxiosError } from 'axios';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiBaseUrl, PermissionTypes, Permissions, request } from 'librechat-data-provider';
import type {
  CommunityContactsSnapshot,
  ContactProfileDocument,
} from '../../../../packages/data-provider/src/communitycontacts';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';
import useHasAccess from '~/hooks/Roles/useHasAccess';

const rootKey = 'leaf-community-contacts';
const profileRootKey = 'leaf-community-contact-profile';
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

const profileSchema = z
  .object({
    reference: z
      .object({
        source: z.literal('wiki'),
        scope: z.literal('community'),
        groupId: sourceId,
        leafUserId: sourceId,
        path: text,
        sourceReadAt: timestamp,
        sha1: z.string().regex(/^[a-f0-9]{40}$/),
        byteLength: z.number().int().positive().safe(),
      })
      .strict(),
    markdown: z.string().refine((value) => !value.includes('\0')),
  })
  .strict();

export function validateCommunityContactProfile(
  response: ContactProfileDocument,
  groupId: string,
  leafUserId: string,
): ContactProfileDocument {
  const profile = profileSchema.parse(response);
  if (
    profile.reference.groupId !== groupId ||
    profile.reference.leafUserId !== leafUserId ||
    profile.reference.path !== `User_Profile/user-${leafUserId}.md` ||
    new TextEncoder().encode(profile.markdown).byteLength !== profile.reference.byteLength
  ) {
    throw new Error('WIKI_PROFILE_RESPONSE_INVALID');
  }
  return profile;
}

export function useCommunityContactProfile(
  userId: string,
  groupId: string,
  leafUserId: string,
  requested: boolean,
) {
  const client = useQueryClient();
  const canUseContacts = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.USE,
  });
  const canReadContacts = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.READ,
  });
  const canUseWiki = useHasAccess({
    permissionType: PermissionTypes.LEAF_WIKI,
    permission: Permissions.USE,
  });
  const canReadWiki = useHasAccess({
    permissionType: PermissionTypes.LEAF_WIKI,
    permission: Permissions.READ,
  });
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(userId).generation,
  );
  const session = useMemo(() => ({ accountId: userId, generation }), [userId, generation]);
  const active = isLeafSessionCurrent(session);
  const readable =
    canUseContacts &&
    canReadContacts &&
    canUseWiki &&
    canReadWiki &&
    active &&
    text.safeParse(userId).success &&
    sourceId.safeParse(groupId).success &&
    sourceId.safeParse(leafUserId).success;
  const queryKey = useMemo(
    () => [profileRootKey, userId, generation, groupId, leafUserId],
    [userId, generation, groupId, leafUserId],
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
    if (lifetime.retired || current.current !== lifetime || !lifetime.readable)
      throw new Error('COMMUNITY_CONTACTS_RETIRED');
  };
  useLayoutEffect(() => {
    lifetime.retired = false;
    const removeCache = () => {
      lifetime.controller?.abort();
      client.removeQueries(queryKey, { exact: true });
    };
    const unsubscribe = subscribeLeafSession(() => {
      lifetime.controller?.abort();
      client.removeQueries([profileRootKey, userId]);
    });
    return () => {
      lifetime.retired = true;
      removeCache();
      unsubscribe();
    };
  }, [client, queryKey, lifetime, userId]);
  const base = `${apiBaseUrl()}/api/auth/leaf/contacts/groups/${encodeURIComponent(groupId)}`;
  const query = useQuery<ContactProfileDocument, Error>(
    queryKey,
    async ({ signal }) => {
      const check = () => {
        assertCurrent();
        if (signal?.aborted) throw new Error('COMMUNITY_CONTACTS_RETIRED');
      };
      check();
      const result = await request.get<ContactProfileDocument>(
        `${base}/profiles/${encodeURIComponent(leafUserId)}`,
        { signal },
      );
      check();
      return validateCommunityContactProfile(result, groupId, leafUserId);
    },
    {
      enabled: readable && requested,
      retry: false,
      staleTime: 0,
      cacheTime: 0,
      keepPreviousData: false,
    },
  );
  const accessDenied =
    query.isError &&
    isAxiosError(query.error) &&
    [401, 403].includes(query.error.response?.status ?? 0);
  const missing =
    query.isError &&
    isAxiosError(query.error) &&
    query.error.response?.status === 404 &&
    query.error.response?.data?.error_code === 'WIKI_PROFILE_NOT_FOUND';
  useEffect(() => {
    if (!active) client.removeQueries([profileRootKey, userId]);
    else if (!readable) client.removeQueries(queryKey, { exact: true });
  }, [client, userId, queryKey, active, readable]);
  return {
    readable,
    requested,
    data: readable && requested && !accessDenied ? query.data : undefined,
    error: readable && requested ? query.error : null,
    missing,
    isLoading: readable && requested && query.isLoading && query.isFetching,
    isFetching: readable && requested && query.isFetching,
    retry: () => {
      assertCurrent();
      return query.refetch();
    },
    clear: () => {
      assertCurrent();
      client.removeQueries(queryKey, { exact: true });
    },
  };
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
