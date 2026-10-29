import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { getTokenHeader, rcSelectionEndpoint, requestRcAccount } from 'librechat-data-provider';
import { captureLeafSession, isLeafSessionCurrent, subscribeLeafSession } from './session';
import { leafRcSelectionQueryKey } from './requestRoom';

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

    void requestRcAccount(rcSelectionEndpoint(), getTokenHeader(), controller.signal)
      .then(({ status, body }) => {
        if (controller.signal.aborted || !isLeafSessionCurrent(session)) return;
        const response = body as {
          ok?: unknown;
          value?: {
            state?: unknown;
            selection?: { id?: unknown; version?: unknown };
          };
        } | null;
        const saved = response?.value?.selection;
        if (
          status === 200 &&
          response?.ok === true &&
          (response.value?.state === 'auto' || response.value?.state === 'selected') &&
          typeof saved?.id === 'string' &&
          saved.id.length > 0 &&
          typeof saved.version === 'number' &&
          Number.isSafeInteger(saved.version) &&
          saved.version >= 0
        ) {
          queryClient.setQueryData(key, {
            id: saved.id,
            version: saved.version,
            accountId: session.accountId,
            sessionGeneration: session.generation,
          });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted && isLeafSessionCurrent(session)) {
          queryClient.removeQueries(key);
        }
      });

    return () => controller.abort();
  }, [accountId, generation, queryClient]);

  return null;
}
