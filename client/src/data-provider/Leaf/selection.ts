import { getTokenHeader, rcSelectionEndpoint, requestRcAccount } from 'librechat-data-provider';
import type { QueryClient } from '@tanstack/react-query';
import { captureLeafSession, isLeafSessionCurrent } from './session';
import type { LeafSessionLifetime } from './session';
import { leafRcSelectionQueryKey } from './requestRoom';

const requestRevision = new Map<string, number>();

/** Refreshes only a server-verified selection; an older in-flight read cannot overwrite it. */
export async function refreshLeafRcSelection(
  queryClient: Pick<QueryClient, 'setQueryData' | 'removeQueries'>,
  session: LeafSessionLifetime,
  signal: AbortSignal,
): Promise<void> {
  const revision = (requestRevision.get(session.accountId) ?? 0) + 1;
  requestRevision.set(session.accountId, revision);
  const isCurrent = () =>
    !signal.aborted &&
    isLeafSessionCurrent(session) &&
    requestRevision.get(session.accountId) === revision;
  const { status, body } = await requestRcAccount(
    rcSelectionEndpoint(),
    getTokenHeader(),
    signal,
  );
  if (!isCurrent()) return;
  const response = body as {
    ok?: unknown;
    value?: {
      state?: unknown;
      selection?: { id?: unknown; version?: unknown };
    };
  } | null;
  const saved = response?.value?.selection;
  const key = leafRcSelectionQueryKey(session.accountId);
  if (
    status === 200 &&
    response?.ok === true &&
    (response.value?.state === 'none' || response.value?.state === 'required')
  ) {
    queryClient.removeQueries(key);
    return;
  }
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
}

/** Starts a guarded refresh for the current LEAF login. */
export function refreshCurrentLeafRcSelection(
  queryClient: Pick<QueryClient, 'setQueryData' | 'removeQueries'>,
  accountId: string,
  signal: AbortSignal,
): Promise<void> {
  return refreshLeafRcSelection(queryClient, captureLeafSession(accountId), signal);
}
