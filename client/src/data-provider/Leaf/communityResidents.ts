import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { apiBaseUrl, request } from 'librechat-data-provider';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CommunityResidentLookup } from '../../../../packages/data-provider/src/communitycontacts';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';

const sourceId = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((value) => Number.isSafeInteger(Number(value)));
const nonempty = z.string().refine((value) => value.trim().length > 0);
const schema = z
  .object({
    groupId: sourceId,
    houseId: sourceId,
    unitId: nonempty,
    sourceReadAt: z.string().datetime(),
    sourceLimit: z.literal(50),
    coverage: z.literal('bounded_source_response'),
    items: z
      .array(
        z
          .object({
            memberId: sourceId,
            houseId: sourceId,
            name: nonempty.optional(),
            phone: nonempty.optional(),
            isOwner: z.boolean(),
            isTenant: z.boolean(),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();

export function validateCommunityResidentLookup(
  value: unknown,
  groupId: string,
  unitId: string,
): CommunityResidentLookup {
  const data = schema.parse(value);
  if (
    data.groupId !== groupId ||
    data.unitId !== unitId ||
    data.items.some((item) => item.houseId !== data.houseId) ||
    new Set(data.items.map((item) => item.memberId)).size !== data.items.length
  )
    throw new Error('COMMUNITY_RESIDENT_SCOPE_INVALID');
  return data;
}

export function useCommunityResidents(userId: string, groupId: string) {
  const client = useQueryClient();
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(userId).generation,
  );
  const session = useMemo(() => ({ accountId: userId, generation }), [userId, generation]);
  const key = useMemo(
    () => ['leaf-community-residents', userId, generation, groupId],
    [userId, generation, groupId],
  );
  const lifetime = useMemo(
    () => ({ key, session, controller: null as AbortController | null, retired: false }),
    [key, session],
  );
  const current = useRef(lifetime);
  current.current = lifetime;
  const assertCurrent = () => {
    if (
      !isLeafSessionCurrent(session) ||
      lifetime.retired ||
      current.current !== lifetime ||
      !sourceId.safeParse(groupId).success
    )
      throw new Error('COMMUNITY_RESIDENT_SESSION_INVALID');
  };
  type SearchAttempt = { lifetime: typeof lifetime; unitId: string };
  useEffect(() => {
    lifetime.retired = false;
    const retire = () => {
      lifetime.retired = true;
      lifetime.controller?.abort();
      for (const entry of client.getMutationCache().findAll({ mutationKey: key, exact: true }))
        client.getMutationCache().remove(entry);
    };
    const unsubscribe = subscribeLeafSession(retire);
    return () => {
      retire();
      unsubscribe();
    };
  }, [client, key, lifetime]);
  const mutation = useMutation<CommunityResidentLookup, Error, SearchAttempt>(
    async ({ lifetime: attemptLifetime, unitId }) => {
      assertCurrent();
      if (attemptLifetime !== lifetime) throw new Error('COMMUNITY_RESIDENT_SESSION_INVALID');
      const exactUnit = unitId.trim();
      if (!exactUnit || exactUnit.length > 100 || lifetime.controller)
        throw new Error('CONTACTS_UNIT_INVALID');
      const controller = new AbortController();
      lifetime.controller = controller;
      try {
        const result = await request.get<CommunityResidentLookup>(
          `${apiBaseUrl()}/api/auth/leaf/contacts/residents/groups/${encodeURIComponent(groupId)}?unitId=${encodeURIComponent(exactUnit)}`,
          { signal: controller.signal },
        );
        assertCurrent();
        return validateCommunityResidentLookup(result, groupId, exactUnit);
      } finally {
        lifetime.controller = null;
      }
    },
    { mutationKey: key, retry: false },
  );
  const resetMutation = mutation.reset;
  useEffect(() => {
    const clear = () => {
      lifetime.controller?.abort();
      resetMutation();
    };
    window.addEventListener('focus', clear);
    window.addEventListener('online', clear);
    const timer = window.setInterval(clear, 60_000);
    return () => {
      window.removeEventListener('focus', clear);
      window.removeEventListener('online', clear);
      window.clearInterval(timer);
    };
  }, [lifetime, resetMutation]);
  const mutationCurrent =
    mutation.variables?.lifetime === lifetime &&
    current.current === lifetime &&
    isLeafSessionCurrent(session);
  return {
    search: (unitId: string) => mutation.mutate({ lifetime, unitId }),
    isSearching: mutationCurrent && mutation.isLoading,
    data: mutationCurrent && !mutation.isLoading && !mutation.isError ? mutation.data : undefined,
    error: mutationCurrent ? mutation.error : null,
  };
}
