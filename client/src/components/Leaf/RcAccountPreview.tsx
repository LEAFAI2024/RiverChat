import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@librechat/client';
import { useQueryClient } from '@tanstack/react-query';
import { QueryKeys, apiBaseUrl, getTokenHeader, rcAccountsEndpoint } from 'librechat-data-provider';
import type { RcSelection, RcSelectionState, RcSession } from './rcAccountChoice';
import {
  captureLeafSession,
  isLeafSessionCurrent,
  subscribeLeafSession,
} from '~/data-provider/Leaf/session';
import { rcSelectionContextPath, verifyRcSelectionContext } from './rcSelectionContext';
import { leafRcSelectionQueryKey } from '~/data-provider/Leaf/requestRoom';
import { parseRcAccountsResponse } from './rcAccountChoice';
import { RcAccountSelector } from './RcAccountSelector';
import { requestRcPreview } from './rcPreviewTransport';
import useLocalize from '~/hooks/useLocalize';

type CheckStatus =
  | 'idle'
  | 'checking'
  | 'confirmed'
  | 'invalid'
  | 'unauthenticated'
  | 'forbidden'
  | 'conflict'
  | 'unavailable';

/** Preview only: this does not switch the chat, session, or grant resource access. */
export default function RcAccountPreview({ accountId }: { accountId: string }) {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(accountId).generation,
  );
  const session = { accountId, generation };
  const currentSession = isLeafSessionCurrent(session) ? session : null;
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<RcSelectionState>({ status: 'loading' });
  const [selection, setSelection] = useState<RcSelection | null>(null);
  const [status, setStatus] = useState<CheckStatus>('idle');
  const epoch = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);
  const stateRef = useRef<RcSelectionState>(state);
  const selectedRef = useRef<RcSelection | null>(null);
  const publishState = (next: RcSelectionState) => {
    stateRef.current = next;
    setState(next);
  };
  const retire = useCallback(() => {
    epoch.current += 1;
    activeRequest.current?.abort();
    activeRequest.current = null;
    selectedRef.current = null;
    setSelection(null);
    setStatus('idle');
  }, []);
  const clearConfirmedSelection = useCallback(() => {
    queryClient.removeQueries(leafRcSelectionQueryKey(accountId));
  }, [accountId, queryClient]);
  useLayoutEffect(() => {
    retire();
    setOpen(false);
    stateRef.current = { status: 'loading' };
    setState({ status: 'loading' });
    return () => {
      epoch.current += 1;
      activeRequest.current?.abort();
    };
  }, [accountId, generation, retire, clearConfirmedSelection]);
  const load = async () => {
    retire();
    const captured = captureLeafSession(accountId);
    if (!isLeafSessionCurrent(captured)) {
      publishState({ status: 'unauthenticated' });
      return;
    }
    const requestId = epoch.current;
    const controller = new AbortController();
    activeRequest.current = controller;
    publishState({ status: 'loading' });
    try {
      const key = [QueryKeys.leafRcAccounts, captured.accountId, captured.generation];
      await queryClient.invalidateQueries(key);
      if (
        controller.signal.aborted ||
        epoch.current !== requestId ||
        !isLeafSessionCurrent(captured)
      )
        return;
      const response = await queryClient.fetchQuery(
        key,
        () => requestRcPreview(rcAccountsEndpoint(), getTokenHeader(), controller.signal),
        { staleTime: 0, cacheTime: 0, retry: false },
      );
      if (
        controller.signal.aborted ||
        epoch.current !== requestId ||
        !isLeafSessionCurrent(captured)
      )
        return;
      const nextState = parseRcAccountsResponse(response.status, response.body, captured);
      publishState(nextState);
      const confirmed = queryClient.getQueryData<{
        id: string;
        version: number;
        accountId: string;
        sessionGeneration: number;
      }>(leafRcSelectionQueryKey(accountId));
      if (
        confirmed &&
        (nextState.status !== 'ready' ||
          nextState.session.generation !== confirmed.sessionGeneration ||
          !nextState.accounts.some(
            (account) => account.id === confirmed.id && account.version === confirmed.version,
          ))
      ) {
        clearConfirmedSelection();
        selectedRef.current = null;
        setSelection(null);
      } else if (confirmed && nextState.status === 'ready') {
        const restored: RcSelection = {
          rcId: confirmed.id,
          assignmentVersion: confirmed.version,
          session: captured,
        };
        selectedRef.current = restored;
        setSelection(restored);
        setStatus('confirmed');
      }
    } catch {
      if (
        !controller.signal.aborted &&
        epoch.current === requestId &&
        isLeafSessionCurrent(captured)
      ) {
        clearConfirmedSelection();
        publishState({ status: 'unavailable' });
      }
    }
  };
  const choose = async (next: RcSelection) => {
    retire();
    clearConfirmedSelection();
    const captured = captureLeafSession(accountId);
    const requestId = epoch.current;
    const controller = new AbortController();
    activeRequest.current = controller;
    selectedRef.current = next;
    setSelection(next);
    setStatus('checking');
    const result = await verifyRcSelectionContext({
      state: stateRef.current,
      selection: next,
      currentSession: captured,
      signal: controller.signal,
      getCurrentState: () => stateRef.current,
      isCurrent: (lifetime, choice) =>
        epoch.current === requestId &&
        isLeafSessionCurrent(lifetime) &&
        selectedRef.current?.rcId === choice.rcId &&
        selectedRef.current?.assignmentVersion === choice.assignmentVersion,
      request: async (id, version, signal) => {
        const path = rcSelectionContextPath(apiBaseUrl(), id, version);
        if (!path) return { status: 400, body: null };
        return requestRcPreview(path, getTokenHeader(), signal);
      },
    });
    if (
      result.status === 'retired' ||
      controller.signal.aborted ||
      epoch.current !== requestId ||
      !isLeafSessionCurrent(captured)
    )
      return;
    if (
      result.status === 'conflict' ||
      result.status === 'unauthenticated' ||
      result.status === 'forbidden'
    ) {
      selectedRef.current = null;
      setSelection(null);
      clearConfirmedSelection();
      publishState({ status: result.status });
      setStatus('idle');
      return;
    }
    setStatus(result.status);
    if (result.status === 'confirmed') {
      queryClient.setQueryData(leafRcSelectionQueryKey(accountId), {
        id: result.context.id,
        version: result.context.version,
        accountId: captured.accountId,
        sessionGeneration: captured.generation,
      });
    } else {
      clearConfirmedSelection();
    }
  };
  return (
    <div className="px-3 py-1 text-sm">
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            retire();
            setOpen(false);
          } else {
            setOpen(true);
            void load();
          }
        }}
      >
        {localize('com_ui_rc_preview_title')}
      </Button>
      {open && (
        <div className="border-border-medium mt-2 rounded-lg border p-3">
          <p className="text-text-secondary mb-2">{localize('com_ui_rc_preview_note')}</p>
          <RcAccountSelector
            state={state}
            selection={selection}
            currentSession={currentSession}
            onSelect={(next) => void choose(next)}
            onRetry={() => void load()}
            onSelectionValidityChange={() => {}}
            labels={{
              title: localize('com_ui_rc_preview_title'),
              placeholder: localize('com_ui_rc_preview_choice'),
              empty: localize('com_ui_rc_preview_empty'),
              retry: localize('com_ui_leaf_retry'),
              loading: localize('com_ui_loading'),
              unauthenticated: localize('com_ui_rc_preview_signin'),
              forbidden: localize('com_ui_rc_preview_denied'),
              unavailable: localize('com_ui_rc_preview_unavailable'),
              syncRequired: localize('com_ui_rc_sync_required'),
              conflict: localize('com_ui_rc_preview_conflict'),
              selectionUnavailable: localize('com_ui_rc_preview_selection_unavailable'),
            }}
          />
          {status !== 'idle' && (
            <p role={status === 'confirmed' || status === 'checking' ? 'status' : 'alert'}>
              {localize(
                status === 'confirmed'
                  ? 'com_ui_rc_preview_checked'
                  : status === 'checking'
                    ? 'com_ui_loading'
                    : status === 'unauthenticated'
                      ? 'com_ui_rc_preview_signin'
                      : status === 'forbidden'
                        ? 'com_ui_rc_preview_denied'
                        : status === 'conflict'
                          ? 'com_ui_rc_preview_conflict'
                          : 'com_ui_rc_preview_unavailable',
              )}
            </p>
          )}
          {(state.status === 'unauthenticated' || state.status === 'forbidden') && (
            <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
              {localize('com_ui_leaf_retry')}
            </Button>
          )}
          {(status === 'unavailable' || status === 'invalid') && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => selection && void choose(selection)}
            >
              {localize('com_ui_leaf_retry')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
