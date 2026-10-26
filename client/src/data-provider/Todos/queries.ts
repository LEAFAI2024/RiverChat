import { useEffect, useRef } from 'react';
import { QueryKeys, MutationKeys, dataService } from 'librechat-data-provider';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { TodoInput, TodoEdit } from 'librechat-data-provider';
import { getResponseStatus } from '~/utils/errors';

export function useTodos(userId: string | undefined) {
  const owner = useRef(userId);
  owner.current = userId;
  const client = useQueryClient();
  const queryKey = [QueryKeys.todos, userId];
  useEffect(
    () => () => {
      client.removeQueries([QueryKeys.todos, userId]);
    },
    [client, userId],
  );
  const query = useInfiniteQuery(queryKey, ({ pageParam }) => dataService.getTodos(pageParam), {
    enabled: !!userId,
    getNextPageParam: (page) => page.nextCursor,
    staleTime: 30000,
    refetchInterval: (data) =>
      data?.pages.some((page) =>
        page.items.some(
          (item) => item.wake && item.status !== 'completed' && item.status !== 'cancelled',
        ),
      )
        ? 5000
        : false,
  });
  const refresh = () => client.invalidateQueries(queryKey);
  const ownedWrite = async <T>(execute: () => Promise<T>) => {
    if (!userId || owner.current !== userId) throw new Error('AUTH_REQUIRED');
    const result = await execute();
    if (owner.current !== userId) throw new Error('TODO_OWNER_CHANGED');
    return result;
  };
  const create = useMutation(
    (input: TodoInput) => ownedWrite(() => dataService.createTodo(input)),
    {
      mutationKey: [MutationKeys.createTodo, userId],
      onSuccess: refresh,
    },
  );
  const update = useMutation(
    ({ id, input }: { id: string; input: TodoEdit }) =>
      ownedWrite(() => dataService.updateTodo(id, input)),
    {
      mutationKey: [MutationKeys.updateTodo, userId],
      onSuccess: refresh,
      onError: (error) => (getResponseStatus(error) === 409 ? refresh() : undefined),
    },
  );
  return { query, create, update };
}
