import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  apiBaseUrl,
  DynamicQueryKeys,
  MutationKeys,
  PermissionTypes,
  Permissions,
  QueryKeys,
  request,
} from 'librechat-data-provider';
import type {
  PersonalContact,
  PersonalContactCreateInput,
  PersonalContactDuplicateInput,
  PersonalContactDuplicateMatches,
  PersonalContactSourceImage,
  PersonalContactUpdateInput,
  PersonalContactsPage,
} from 'librechat-data-provider';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';
import useHasAccess from '~/hooks/Roles/useHasAccess';

const rootKey = QueryKeys.leafPersonalContacts;
const text = (max: number, required = false) =>
  z
    .string()
    .min(required ? 1 : 0)
    .max(max)
    .refine((value) => value === value.trim() && !value.includes('\0'));
const pointSchema = z
  .object({ label: text(80, true).optional(), value: text(2048, true) })
  .strict();
const contactSchema = z
  .object({
    id: z.string().uuid(),
    displayName: text(256, true),
    organization: text(256).optional(),
    jobTitle: text(256).optional(),
    phones: z.array(pointSchema).max(20),
    emails: z.array(pointSchema).max(20),
    addresses: z.array(pointSchema).max(20),
    websites: z.array(pointSchema).max(20),
    sourceKind: z.enum(['manual', 'business_card']),
    sourceImage: z
      .object({
        mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']),
      })
      .strict()
      .optional(),
    relationshipRoles: z
      .array(text(80, true))
      .max(20)
      .refine((items) => new Set(items).size === items.length),
    createdAt: z.string().datetime(),
    updatedAt: z.string().datetime(),
  })
  .strict();
const pageSchema = z
  .object({
    items: z.array(contactSchema),
    nextCursor: text(2048, true).nullable(),
  })
  .strict();
const duplicatesSchema = z
  .object({
    matches: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            displayName: text(256, true),
            organization: text(256).optional(),
            matchedFields: z
              .array(z.enum(['phone', 'email']))
              .min(1)
              .max(2),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();

function validatePage(value: unknown, cursor?: string): PersonalContactsPage {
  const page = pageSchema.parse(value);
  if (
    new Set(page.items.map((item) => item.id)).size !== page.items.length ||
    (cursor !== undefined && page.nextCursor === cursor)
  )
    throw new Error('PERSONAL_CONTACTS_PAGE_INVALID');
  return page;
}

function usePersonalContactLifetime(userId: string) {
  const client = useQueryClient();
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(userId).generation,
  );
  const session = useMemo(() => ({ accountId: userId, generation }), [userId, generation]);
  const active = isLeafSessionCurrent(session);
  const key = useMemo(() => [rootKey, userId, generation] as const, [userId, generation]);
  const lifetime = useMemo(
    () => ({ key, session, retired: false, controller: null as AbortController | null }),
    [key, session],
  );
  const current = useRef(lifetime);
  current.current = lifetime;
  const assertCurrent = () => {
    if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
    if (lifetime.retired || current.current !== lifetime || !userId.trim())
      throw new Error('PERSONAL_CONTACTS_RETIRED');
  };
  useLayoutEffect(() => {
    lifetime.retired = false;
    const clear = () => {
      lifetime.controller?.abort();
      client.removeQueries(key);
      client.removeQueries([QueryKeys.leafPersonalContact, ...key.slice(1)]);
      client.removeQueries([QueryKeys.leafPersonalContactSourceImage, ...key.slice(1)]);
      for (const mutation of client.getMutationCache().findAll({ mutationKey: key }))
        client.getMutationCache().remove(mutation);
    };
    const unsubscribe = subscribeLeafSession(clear);
    return () => {
      lifetime.retired = true;
      clear();
      unsubscribe();
    };
  }, [client, key, lifetime]);
  return { client, generation, session, active, key, lifetime, assertCurrent };
}

export function usePersonalContacts(userId: string, search: string) {
  const { client, generation, active, key, lifetime, assertCurrent } =
    usePersonalContactLifetime(userId);
  const canUse = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.USE,
  });
  const canRead = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.READ,
  });
  const normalizedSearch = search.trim();
  const readable = active && canUse && canRead && text(256, true).safeParse(userId).success;
  const queryKey = useMemo(
    () => DynamicQueryKeys.leafPersonalContacts(userId, generation, normalizedSearch),
    [userId, generation, normalizedSearch],
  );
  const query = useInfiniteQuery<PersonalContactsPage, Error>(
    queryKey,
    async ({ pageParam, signal }) => {
      assertCurrent();
      if (signal?.aborted) throw new Error('PERSONAL_CONTACTS_RETIRED');
      const params = new URLSearchParams();
      if (normalizedSearch) params.set('search', normalizedSearch);
      params.set('limit', '50');
      if (typeof pageParam === 'string') params.set('cursor', pageParam);
      const url = `${apiBaseUrl()}/api/auth/leaf/contacts/personal?${params.toString()}`;
      const result = await request.get<unknown>(url, { signal });
      assertCurrent();
      if (signal?.aborted) throw new Error('PERSONAL_CONTACTS_RETIRED');
      return validatePage(result, typeof pageParam === 'string' ? pageParam : undefined);
    },
    {
      enabled: readable,
      retry: false,
      staleTime: 0,
      cacheTime: 300_000,
      keepPreviousData: false,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      select: (data) => {
        const ids = new Set<string>();
        const cursors = new Set<string>();
        for (const page of data.pages) {
          if (page.nextCursor !== null) {
            if (cursors.has(page.nextCursor)) throw new Error('PERSONAL_CONTACTS_CURSOR_INVALID');
            cursors.add(page.nextCursor);
          }
          for (const item of page.items) {
            if (ids.has(item.id)) throw new Error('PERSONAL_CONTACTS_DUPLICATE_ID');
            ids.add(item.id);
          }
        }
        return data;
      },
    },
  );
  useEffect(() => {
    if (!readable) client.removeQueries(queryKey, { exact: true });
  }, [client, queryKey, readable]);
  return {
    active: readable,
    generation,
    assertCurrent,
    data: readable ? query.data : undefined,
    items: readable ? query.data?.pages.flatMap((page) => page.items) : undefined,
    error: readable ? query.error : null,
    isLoading: readable && query.isLoading && query.isFetching,
    isFetching: readable && query.isFetching,
    hasNextPage: readable && query.hasNextPage,
    isFetchingNextPage: readable && query.isFetchingNextPage,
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

export function usePersonalContact(userId: string, contactId: string) {
  const { client, generation, active, assertCurrent } = usePersonalContactLifetime(userId);
  const canUse = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.USE,
  });
  const canRead = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.READ,
  });
  const readable = active && canUse && canRead && z.string().uuid().safeParse(contactId).success;
  const key = useMemo(
    () => DynamicQueryKeys.leafPersonalContact(userId, generation, contactId),
    [userId, generation, contactId],
  );
  const query = useQuery<PersonalContact, Error>(
    key,
    async ({ signal }) => {
      assertCurrent();
      if (signal?.aborted) throw new Error('PERSONAL_CONTACT_RETIRED');
      const response = await request.get<unknown>(
        `${apiBaseUrl()}/api/auth/leaf/contacts/personal/${encodeURIComponent(contactId)}`,
        { signal },
      );
      assertCurrent();
      const contact = contactSchema.parse(response);
      if (contact.id !== contactId) throw new Error('PERSONAL_CONTACT_SCOPE_INVALID');
      return contact;
    },
    { enabled: readable, retry: false, staleTime: 0, cacheTime: 300_000, keepPreviousData: false },
  );
  useEffect(() => {
    if (!readable) client.removeQueries(key, { exact: true });
  }, [client, key, readable]);
  return {
    active: readable,
    generation,
    assertCurrent,
    data: readable ? query.data : undefined,
    error: readable ? query.error : null,
    isLoading: readable && query.isLoading && query.isFetching,
    refetch: () => {
      assertCurrent();
      return query.refetch();
    },
  };
}

export function usePersonalContactSourceImage(
  userId: string,
  contactId: string,
  mimeType?: PersonalContactSourceImage['mimeType'],
) {
  const { client, generation, active, assertCurrent } = usePersonalContactLifetime(userId);
  const canUse = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.USE,
  });
  const canRead = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.READ,
  });
  const readable =
    active &&
    canUse &&
    canRead &&
    mimeType !== undefined &&
    z.string().uuid().safeParse(contactId).success;
  const key = useMemo(
    () => DynamicQueryKeys.leafPersonalContactSourceImage(userId, generation, contactId),
    [userId, generation, contactId],
  );
  const query = useQuery<Blob, Error>(
    key,
    async ({ signal }) => {
      assertCurrent();
      if (signal?.aborted) throw new Error('PERSONAL_CONTACT_IMAGE_RETIRED');
      const response = await request.authenticatedFetch(
        `${apiBaseUrl()}/api/auth/leaf/contacts/personal/${encodeURIComponent(contactId)}/source-image`,
        { signal },
      );
      assertCurrent();
      if (!response.ok || response.headers.get('content-type') !== mimeType)
        throw new Error('PERSONAL_CONTACT_IMAGE_LOAD_FAILED');
      const source = await response.blob();
      if (source.size === 0) throw new Error('PERSONAL_CONTACT_IMAGE_INVALID');
      return new Blob([source], { type: mimeType });
    },
    { enabled: readable, retry: false, staleTime: 0, cacheTime: 0, keepPreviousData: false },
  );
  useEffect(() => {
    if (!readable) client.removeQueries(key, { exact: true });
  }, [client, key, readable]);
  return {
    active: readable,
    data: readable ? query.data : undefined,
    error: readable ? query.error : null,
    isLoading: readable && query.isLoading && query.isFetching,
    refetch: () => {
      assertCurrent();
      return query.refetch();
    },
  };
}

export function useCreatePersonalContact(userId: string) {
  const { client, generation, active, key, lifetime, assertCurrent } =
    usePersonalContactLifetime(userId);
  const canUse = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.USE,
  });
  const canCreate = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.CREATE,
  });
  const mutationKey = useMemo(() => [...key, MutationKeys.leafPersonalContactCreate], [key]);
  const mutation = useMutation<PersonalContact, Error, PersonalContactCreateInput>(
    async (input) => {
      assertCurrent();
      if (!active || !canUse || !canCreate || lifetime.controller)
        throw new Error('PERSONAL_CONTACT_WRITE_DENIED');
      const controller = new AbortController();
      lifetime.controller = controller;
      try {
        const result: unknown = await request.post(
          `${apiBaseUrl()}/api/auth/leaf/contacts/personal`,
          input,
          { signal: controller.signal },
        );
        assertCurrent();
        return contactSchema.parse(result);
      } finally {
        lifetime.controller = null;
      }
    },
    {
      mutationKey,
      retry: false,
      onSuccess: (contact) => {
        assertCurrent();
        client.setQueryData(
          DynamicQueryKeys.leafPersonalContact(userId, generation, contact.id),
          contact,
        );
        return client.invalidateQueries([rootKey, userId, generation]);
      },
    },
  );
  return { ...mutation, canCreate, active, assertCurrent };
}

export function useUpdatePersonalContact(userId: string) {
  const { client, generation, active, key, lifetime, assertCurrent } =
    usePersonalContactLifetime(userId);
  const canUse = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.USE,
  });
  const canUpdate = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.UPDATE,
  });
  const mutationKey = useMemo(() => [...key, MutationKeys.leafPersonalContactUpdate], [key]);
  const mutation = useMutation<
    PersonalContact,
    Error,
    { contactId: string; patch: PersonalContactUpdateInput }
  >(
    async ({ contactId, patch }) => {
      assertCurrent();
      if (
        !active ||
        !canUse ||
        !canUpdate ||
        lifetime.controller ||
        !z.string().uuid().safeParse(contactId).success
      )
        throw new Error('PERSONAL_CONTACT_WRITE_DENIED');
      const controller = new AbortController();
      lifetime.controller = controller;
      try {
        const response = await request.authenticatedFetch(
          `${apiBaseUrl()}/api/auth/leaf/contacts/personal/${encodeURIComponent(contactId)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
            signal: controller.signal,
          },
        );
        if (!response.ok) throw new Error('PERSONAL_CONTACT_UPDATE_FAILED');
        const result: unknown = await response.json();
        assertCurrent();
        const contact = contactSchema.parse(result);
        if (contact.id !== contactId) throw new Error('PERSONAL_CONTACT_SCOPE_INVALID');
        return contact;
      } finally {
        lifetime.controller = null;
      }
    },
    {
      mutationKey,
      retry: false,
      onSuccess: (contact) => {
        assertCurrent();
        client.setQueryData(
          DynamicQueryKeys.leafPersonalContact(userId, generation, contact.id),
          contact,
        );
        return client.invalidateQueries([rootKey, userId, generation]);
      },
    },
  );
  return { ...mutation, canUpdate, active, assertCurrent };
}

export function useDeletePersonalContact(userId: string) {
  const { client, generation, active, key, lifetime, assertCurrent } =
    usePersonalContactLifetime(userId);
  const canUse = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.USE,
  });
  const canDelete = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.DELETE,
  });
  const mutationKey = useMemo(() => [...key, MutationKeys.leafPersonalContactDelete], [key]);
  const mutation = useMutation<void, Error, string>(
    async (contactId) => {
      assertCurrent();
      if (
        !active ||
        !canUse ||
        !canDelete ||
        lifetime.controller ||
        !z.string().uuid().safeParse(contactId).success
      )
        throw new Error('PERSONAL_CONTACT_WRITE_DENIED');
      const controller = new AbortController();
      lifetime.controller = controller;
      try {
        await request.deleteWithOptions(
          `${apiBaseUrl()}/api/auth/leaf/contacts/personal/${encodeURIComponent(contactId)}`,
          { signal: controller.signal },
        );
        assertCurrent();
      } finally {
        lifetime.controller = null;
      }
    },
    {
      mutationKey,
      retry: false,
      onSuccess: (_result, contactId) => {
        assertCurrent();
        client.removeQueries(DynamicQueryKeys.leafPersonalContact(userId, generation, contactId), {
          exact: true,
        });
        return client.invalidateQueries([rootKey, userId, generation]);
      },
    },
  );
  return { ...mutation, canDelete, active, assertCurrent };
}

export function useCheckPersonalContactDuplicates(userId: string) {
  const { active, key, lifetime, assertCurrent } = usePersonalContactLifetime(userId);
  const canUse = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.USE,
  });
  const canRead = useHasAccess({
    permissionType: PermissionTypes.LEAF_CONTACTS,
    permission: Permissions.READ,
  });
  const mutationKey = useMemo(
    () => [...key, MutationKeys.leafPersonalContactDuplicateCheck],
    [key],
  );
  const mutation = useMutation<
    PersonalContactDuplicateMatches,
    Error,
    PersonalContactDuplicateInput
  >(
    async (input) => {
      assertCurrent();
      if (!active || !canUse || !canRead || lifetime.controller)
        throw new Error('PERSONAL_CONTACT_READ_DENIED');
      const controller = new AbortController();
      lifetime.controller = controller;
      try {
        const result: unknown = await request.post(
          `${apiBaseUrl()}/api/auth/leaf/contacts/personal/duplicate-check`,
          input,
          { signal: controller.signal },
        );
        assertCurrent();
        return duplicatesSchema.parse(result);
      } finally {
        lifetime.controller = null;
      }
    },
    { mutationKey, retry: false },
  );
  return { ...mutation, active, assertCurrent };
}
