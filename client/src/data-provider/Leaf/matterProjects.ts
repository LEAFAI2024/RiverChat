import { z } from 'zod';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QueryKeys, leafAvailableProjects, request } from 'librechat-data-provider';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';

/** A selection hint only. The gateway must verify membership and Matter access per operation. */
export type MatterScopeHint = { kind: 'personal' } | { kind: 'project'; groupId: string };

const projectsSchema = z.object({
  projects: z
    .array(z.object({ groupId: z.string().min(1), name: z.string() }))
    .refine((items) => new Set(items.map((item) => item.groupId)).size === items.length),
});
export type MatterProject = z.infer<typeof projectsSchema>['projects'][number];

export function isAvailableMatterScope(scope: MatterScopeHint, projects: MatterProject[]): boolean {
  return scope.kind === 'personal' || projects.some((project) => project.groupId === scope.groupId);
}

/**
 * Server-verified available projects are a non-exhaustive selector, not a grant.
 * A failed refresh must not leave prior project names visible for a later session.
 */
export function useMatterProjects(accountId: string) {
  const client = useQueryClient();
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(accountId).generation,
  );
  const [selection, setSelection] = useState<{ accountId: string; scope: MatterScopeHint }>({
    accountId,
    scope: { kind: 'personal' },
  });
  const setScope = (scope: MatterScopeHint) => setSelection({ accountId, scope });
  useEffect(() => {
    const lock = () => {
      setSelection({ accountId, scope: { kind: 'personal' } });
      client.removeQueries([QueryKeys.leafMatterProjects, accountId]);
    };
    const unsubscribe = subscribeLeafSession(lock);
    return () => {
      unsubscribe();
      client.removeQueries([QueryKeys.leafMatterProjects, accountId]);
    };
  }, [accountId, client]);
  const query = useQuery(
    [QueryKeys.leafMatterProjects, accountId, generation],
    async ({ signal }) => {
      const session = captureLeafSession(accountId);
      if (!isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      const response = await request.get<unknown>(leafAvailableProjects(), { signal });
      if (signal?.aborted || !isLeafSessionCurrent(session)) throw new Error('LEAF_CACHE_LOCKED');
      return projectsSchema.parse(response).projects;
    },
    {
      enabled: !!accountId && isLeafSessionCurrent(captureLeafSession(accountId)),
      retry: false,
      cacheTime: 0,
      staleTime: 0,
      keepPreviousData: false,
    },
  );
  const projects = query.isSuccess && !query.isFetching ? query.data : undefined;
  const scope = selection.accountId === accountId ? selection.scope : null;
  const selectedScope =
    isLeafSessionCurrent(captureLeafSession(accountId)) &&
    scope &&
    (scope.kind === 'personal' || (projects && isAvailableMatterScope(scope, projects)))
      ? scope
      : null;
  return {
    projects,
    selectedScope,
    setScope,
    isLoading: query.isLoading || query.isFetching,
    isError: query.isError,
    refetch: query.refetch,
    coverage: projects ? ('available_only' as const) : undefined,
  };
}
