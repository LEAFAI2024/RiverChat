import { useEffect, useMemo } from 'react';
import { z } from 'zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiBaseUrl, request } from 'librechat-data-provider';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';

const queryKey = (accountId: string) => ['leaf-available-riverchat-projects', accountId];

const projectSchema = z
  .object({
    groupId: z.string().min(1),
    name: z.string(),
  })
  .strict();

const projectsResponseSchema = z
  .object({ projects: z.array(projectSchema) })
  .strict()
  .superRefine(({ projects }, context) => {
    const ids = projects.map((project) => project.groupId);
    if (new Set(ids).size !== ids.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'duplicate project id' });
    }
  });

export type AvailableRiverChatProject = z.infer<typeof projectSchema>;

export function parseAvailableRiverChatProjects(response: unknown): AvailableRiverChatProject[] {
  return projectsResponseSchema.parse(response).projects;
}

/** Returns only the server-authorized RiverChat project roster; never derives it from memberships. */
export function useAvailableRiverChatProjects(accountId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const key = useMemo(() => queryKey(accountId), [accountId]);
  const query = useQuery<AvailableRiverChatProject[], Error>(
    key,
    async ({ signal }) => {
      const session = captureLeafSession(accountId);
      const assertSession = () => {
        if (!isLeafSessionCurrent(session)) throw new Error('LEAF_SESSION_LOCKED');
        if (signal?.aborted) throw new Error('LEAF_PROJECT_REQUEST_RETIRED');
      };
      assertSession();
      const response = await request.get(`${apiBaseUrl()}/api/auth/leaf/projects/available`, {
        signal,
      });
      assertSession();
      return parseAvailableRiverChatProjects(response);
    },
    {
      enabled: enabled && !!accountId,
      retry: false,
      staleTime: 0,
      cacheTime: 0,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      networkMode: 'always',
    },
  );

  useEffect(() => {
    const remove = () => queryClient.removeQueries(key, { exact: true });
    const unsubscribe = subscribeLeafSession(remove);
    return () => {
      unsubscribe();
      remove();
    };
  }, [key, queryClient]);

  return query;
}
