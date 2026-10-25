import { useEffect } from 'react';
import { QueryKeys, dataService } from 'librechat-data-provider';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import type { ActionLogPage } from 'librechat-data-provider';

export function useActionLog(userId: string | undefined, enabled = true) {
  const client = useQueryClient();
  useEffect(
    () => () => {
      void client.cancelQueries([QueryKeys.actionLog, userId]);
      client.removeQueries([QueryKeys.actionLog, userId]);
    },
    [client, userId],
  );
  return useInfiniteQuery<ActionLogPage, Error>(
    [QueryKeys.actionLog, userId],
    ({ pageParam, signal }) => dataService.getActionLog(pageParam, signal),
    { enabled: enabled && !!userId, getNextPageParam: (page) => page.nextCursor, retry: false },
  );
}
