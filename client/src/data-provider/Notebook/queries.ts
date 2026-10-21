import { useEffect, useRef } from 'react';
import { QueryKeys, MutationKeys, dataService } from 'librechat-data-provider';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  NotebookItem,
  NotebookInput,
  NotebookEdit,
  NotebookPage,
  NotebookDailyInput,
  NotebookFilters,
} from 'librechat-data-provider';
import useDebounce from '~/hooks/Input/useDebounce';

export function useNotebook(
  userId: string | undefined,
  kind: NotebookItem['kind'],
  q: string,
  filters?: NotebookFilters,
) {
  const owner = useRef(userId);
  const dailyOwner = useRef(userId);
  owner.current = userId;
  const client = useQueryClient();
  const search = useDebounce(q.trim(), 250);
  const queryKey = [QueryKeys.notebook, userId, kind, search, filters];
  useEffect(
    () => () => {
      client.removeQueries([QueryKeys.notebook, userId]);
    },
    [client, userId],
  );
  const query = useInfiniteQuery<NotebookPage, Error>(
    queryKey,
    ({ pageParam, signal }) => dataService.getNotebook(kind, search, pageParam, signal, filters),
    {
      enabled: !!userId,
      getNextPageParam: (page) => page.nextCursor,
      staleTime: kind === 'daily_log' ? 0 : 30000,
    },
  );
  const categories = useQuery(
    [QueryKeys.notebook, userId, 'categories'],
    ({ signal }) => dataService.getNotebookCategories(signal),
    { enabled: !!userId && kind === 'note', staleTime: 30000 },
  );
  const refresh = (ownerId: string | undefined) => {
    if (ownerId) return client.invalidateQueries([QueryKeys.notebook, ownerId]);
  };
  const ownedWrite = async <T>(execute: () => Promise<T>) => {
    if (!userId || owner.current !== userId) throw new Error('AUTH_REQUIRED');
    const result = await execute();
    if (owner.current !== userId) throw new Error('NOTEBOOK_OWNER_CHANGED');
    return result;
  };
  const create = useMutation(
    (input: NotebookInput) => ownedWrite(() => dataService.createNotebook(input)),
    {
      mutationKey: [MutationKeys.createNotebook, userId],
      onMutate: () => ({ ownerId: userId }),
      onSettled: (_data, _error, _variables, context) => refresh(context?.ownerId),
    },
  );
  const update = useMutation(
    ({ id, input }: { id: string; input: NotebookEdit }) =>
      ownedWrite(() => dataService.updateNotebook(id, input)),
    {
      mutationKey: [MutationKeys.updateNotebook, userId],
      onMutate: () => ({ ownerId: userId }),
      onSettled: (_data, _error, _variables, context) => refresh(context?.ownerId),
    },
  );
  const remove = useMutation(
    ({ id, revision }: { id: string; revision: number }) =>
      ownedWrite(() => dataService.deleteNotebook(id, revision)),
    {
      mutationKey: [MutationKeys.deleteNotebook, userId],
      onMutate: () => ({ ownerId: userId }),
      onSettled: (_data, _error, _variables, context) => refresh(context?.ownerId),
    },
  );
  const daily = useMutation(
    async (input: NotebookDailyInput) => {
      if (!userId || owner.current !== userId) throw new Error('AUTH_REQUIRED');
      dailyOwner.current = userId;
      const result = await dataService.generateNotebookDaily(input);
      if (owner.current !== userId) throw new Error('NOTEBOOK_OWNER_CHANGED');
      return result;
    },
    {
      mutationKey: [MutationKeys.generateNotebookDaily, userId],
      retry: false,
      onMutate: () => ({ ownerId: userId }),
      onSettled: (_data, _error, _variables, context) => {
        if (context?.ownerId)
          return client.invalidateQueries([QueryKeys.notebook, context.ownerId, 'daily_log']);
      },
    },
  );
  const resetDaily = daily.reset;
  useEffect(() => resetDaily(), [userId, resetDaily]);
  return {
    query,
    create,
    update,
    remove,
    categories,
    daily: {
      ...daily,
      data: dailyOwner.current === userId ? daily.data : undefined,
      isError: dailyOwner.current === userId && daily.isError,
    },
  };
}
