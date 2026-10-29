import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';
import { leafRcSelectionQueryKey } from './requestRoom';
import { refreshLeafRcSelection } from './selection';

/** Loads a server-verified selection into the tab request context; this renders no UI. */
export default function RcSelectionBootstrap({ accountId }: { accountId: string }) {
  const queryClient = useQueryClient();
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(accountId).generation,
  );

  useEffect(() => {
    const session = captureLeafSession(accountId);
    const key = leafRcSelectionQueryKey(accountId);
    queryClient.removeQueries(key);
    if (!isLeafSessionCurrent(session)) return;
    const controller = new AbortController();

    void refreshLeafRcSelection(queryClient, session, controller.signal).catch(() => {
      // The key was cleared above; leave failures empty without erasing a newer refresh.
    });

    return () => controller.abort();
  }, [accountId, generation, queryClient]);

  return null;
}
