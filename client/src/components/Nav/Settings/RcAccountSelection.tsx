import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  QueryKeys,
  getTokenHeader,
  rcAccountsEndpoint,
  rcSelectionEndpoint,
} from 'librechat-data-provider';
import type { RcSelection, RcSelectionState } from '~/components/Leaf/rcAccountChoice';
import type { TranslationKeys } from '~/hooks/useLocalize';
import {
  captureLeafSession,
  isLeafSessionCurrent,
  subscribeLeafSession,
} from '~/data-provider/Leaf/session';
import { parseRcAccountsResponse } from '~/components/Leaf/rcAccountChoice';
import { leafRcSelectionQueryKey } from '~/data-provider/Leaf/requestRoom';
import { RcAccountSelector } from '~/components/Leaf/RcAccountSelector';
import { requestRcPreview } from '~/components/Leaf/rcPreviewTransport';
import { useAuthContext } from '~/hooks/AuthContext';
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

function statusFromResponse(status: number): CheckStatus {
  switch (status) {
    case 400:
      return 'invalid';
    case 401:
      return 'unauthenticated';
    case 403:
      return 'forbidden';
    case 409:
      return 'conflict';
    default:
      return 'unavailable';
  }
}

function stateFromResponse(status: number): Exclude<RcSelectionState['status'], 'ready'> {
  switch (status) {
    case 400:
      return 'invalid';
    case 401:
      return 'unauthenticated';
    case 403:
      return 'forbidden';
    case 409:
      return 'conflict';
    default:
      return 'unavailable';
  }
}

function selectionStateMessage(
  status: Exclude<RcSelectionState['status'], 'ready'>,
): TranslationKeys {
  switch (status) {
    case 'loading':
      return 'com_ui_loading';
    case 'unauthenticated':
      return 'com_ui_rc_selection_signin';
    case 'forbidden':
      return 'com_ui_rc_selection_denied';
    case 'conflict':
      return 'com_ui_rc_selection_conflict';
    case 'syncRequired':
      return 'com_ui_rc_sync_required';
    case 'unavailable':
      return 'com_ui_rc_selection_unavailable';
    case 'invalid':
      return 'com_ui_rc_selection_stale';
  }
}

function selectionCheckMessage(status: Exclude<CheckStatus, 'idle'>): TranslationKeys {
  switch (status) {
    case 'checking':
      return 'com_ui_loading';
    case 'confirmed':
      return 'com_ui_rc_selection_confirmed';
    case 'invalid':
      return 'com_ui_rc_selection_stale';
    case 'unauthenticated':
      return 'com_ui_rc_selection_signin';
    case 'forbidden':
      return 'com_ui_rc_selection_denied';
    case 'conflict':
      return 'com_ui_rc_selection_conflict';
    case 'unavailable':
      return 'com_ui_rc_selection_unavailable';
  }
}

/** A verified tab-local RC choice used as context for new chat requests. */
export default function RcAccountSelection() {
  const localize = useLocalize();
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  const accountId = user?.id ?? '';
  const generation = useSyncExternalStore(
    subscribeLeafSession,
    () => captureLeafSession(accountId).generation,
  );
  const session = { accountId, generation };
  const currentSession = isLeafSessionCurrent(session) ? session : null;
  const [state, setState] = useState<RcSelectionState>({ status: 'loading' });
  const [selection, setSelection] = useState<RcSelection | null>(null);
  const [activeProjectName, setActiveProjectName] = useState<string | null>(null);
  const [status, setStatus] = useState<CheckStatus>('idle');
  const epoch = useRef(0);
  const activeRequest = useRef<AbortController | null>(null);
  const chooseRef = useRef<(next: RcSelection) => Promise<void>>(async () => {});
  const previousSession = useRef({ accountId, generation });
  const publishState = (next: RcSelectionState) => {
    setState(next);
  };
  const retire = useCallback(() => {
    epoch.current += 1;
    activeRequest.current?.abort();
    activeRequest.current = null;
    setSelection(null);
    setActiveProjectName(null);
    setStatus('idle');
  }, []);
  const clearConfirmedSelection = useCallback(() => {
    queryClient.removeQueries(leafRcSelectionQueryKey(accountId));
  }, [accountId, queryClient]);
  useLayoutEffect(() => {
    retire();
    const previous = previousSession.current;
    if (
      previous.accountId &&
      (previous.accountId !== accountId || previous.generation !== generation)
    ) {
      queryClient.removeQueries(leafRcSelectionQueryKey(previous.accountId));
      clearConfirmedSelection();
    }
    previousSession.current = { accountId, generation };
    setState({ status: 'loading' });
    return () => {
      epoch.current += 1;
      activeRequest.current?.abort();
    };
  }, [accountId, generation, retire, clearConfirmedSelection, queryClient]);
  const load = useCallback(async () => {
    if (!accountId) return;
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
      const preference = await requestRcPreview(
        rcSelectionEndpoint(),
        getTokenHeader(),
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        epoch.current !== requestId ||
        !isLeafSessionCurrent(captured)
      )
        return;
      const body = preference.body as {
        ok?: unknown;
        value?: {
          state?: unknown;
          selection?: { id?: unknown; version?: unknown; projectName?: unknown };
        };
      } | null;
      if (preference.status !== 200 || body?.ok !== true || !body.value) {
        clearConfirmedSelection();
        setSelection(null);
        publishState({ status: stateFromResponse(preference.status) });
        return;
      }
      const { state: preferenceState, selection: saved } = body.value;
      const validSaved =
        saved !== undefined &&
        typeof saved.id === 'string' &&
        saved.id.length > 0 &&
        typeof saved.version === 'number' &&
        Number.isSafeInteger(saved.version) &&
        saved.version >= 0;
      if (preferenceState === 'none') {
        clearConfirmedSelection();
        setActiveProjectName(null);
        publishState({ status: 'ready', accounts: [], session: captured });
        return;
      }
      if ((preferenceState === 'auto' || preferenceState === 'selected') && validSaved) {
        const savedId = saved.id as string;
        const savedVersion = saved.version as number;
        const restored: RcSelection = {
          rcId: savedId,
          assignmentVersion: savedVersion,
          session: captured,
        };
        setSelection(restored);
        const savedProjectName = saved?.projectName;
        setActiveProjectName(
          typeof savedProjectName === 'string' && savedProjectName.trim()
            ? savedProjectName.trim()
            : null,
        );
        setStatus('confirmed');
        queryClient.setQueryData(leafRcSelectionQueryKey(accountId), {
          id: savedId,
          version: savedVersion,
          accountId: captured.accountId,
          sessionGeneration: captured.generation,
        });
      } else if (preferenceState !== 'required') {
        clearConfirmedSelection();
        publishState({ status: 'unavailable' });
        return;
      }
      if (preferenceState === 'auto') {
        publishState({ status: 'ready', accounts: [], session: captured });
        return;
      }
      const key = [QueryKeys.leafRcAccounts, captured.accountId, captured.generation];
      const accounts = await queryClient.fetchQuery(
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
      const nextState = parseRcAccountsResponse(accounts.status, accounts.body, captured);
      publishState(nextState);
      if (nextState.status === 'ready' && validSaved) {
        const current = nextState.accounts.find(
          (account) => account.id === saved?.id && account.version === saved?.version,
        );
        setActiveProjectName(current?.projectName?.trim() || null);
      }
      if (
        nextState.status !== 'ready' ||
        (validSaved &&
          !nextState.accounts.some(
            (account) => account.id === saved?.id && account.version === saved?.version,
          ))
      ) {
        clearConfirmedSelection();
        setSelection(null);
        setStatus(nextState.status === 'ready' ? 'invalid' : 'idle');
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
  }, [accountId, clearConfirmedSelection, queryClient, retire]);
  useEffect(() => {
    void load();
    return () => {
      epoch.current += 1;
      activeRequest.current?.abort();
    };
  }, [load]);
  const choose = async (next: RcSelection) => {
    retire();
    clearConfirmedSelection();
    const captured = captureLeafSession(accountId);
    const requestId = epoch.current;
    const controller = new AbortController();
    activeRequest.current = controller;
    setSelection(next);
    setStatus('checking');
    const result = await requestRcPreview(
      rcSelectionEndpoint(),
      getTokenHeader(),
      controller.signal,
      undefined,
      'PUT',
      { id: next.rcId, version: next.assignmentVersion },
    );
    if (controller.signal.aborted || epoch.current !== requestId || !isLeafSessionCurrent(captured))
      return;
    if (result.status !== 200) {
      setSelection(null);
      clearConfirmedSelection();
      const responseStatus = statusFromResponse(result.status);
      if (responseStatus === 'invalid') {
        setStatus(responseStatus);
        publishState({ status: 'invalid' });
        return;
      }
      if (responseStatus === 'conflict') publishState({ status: 'conflict' });
      else if (responseStatus === 'unauthenticated') publishState({ status: 'unauthenticated' });
      else if (responseStatus === 'forbidden') publishState({ status: 'forbidden' });
      else publishState({ status: 'unavailable' });
      setStatus('idle');
      return;
    }
    const body = result.body as {
      ok?: unknown;
      value?: { id?: unknown; version?: unknown };
    } | null;
    if (
      body?.ok !== true ||
      !body.value ||
      body.value.id !== next.rcId ||
      body.value.version !== next.assignmentVersion
    ) {
      clearConfirmedSelection();
      setSelection(null);
      setStatus('idle');
      publishState({ status: 'unavailable' });
      return;
    }
    setStatus('confirmed');
    queryClient.setQueryData(leafRcSelectionQueryKey(accountId), {
      id: next.rcId,
      version: next.assignmentVersion,
      accountId: captured.accountId,
      sessionGeneration: captured.generation,
    });
  };
  chooseRef.current = choose;
  if (state.status === 'ready' && state.accounts.length === 0 && !selection) return null;
  return (
    <section className="flex flex-col gap-3 text-sm" aria-labelledby="leaf-rc-selection-title">
      <div>
        <h3 id="leaf-rc-selection-title" className="text-text-primary font-medium">
          {localize('com_ui_rc_selection_title')}
        </h3>
        <p className="text-text-secondary">{localize('com_ui_rc_selection_description')}</p>
      </div>
      {state.status === 'ready' && state.accounts.length > 1 && (
        <RcAccountSelector
          state={state}
          selection={selection}
          currentSession={currentSession}
          onSelect={(next) => void chooseRef.current(next)}
          onRetry={() => void load()}
          onSelectionValidityChange={() => {}}
          labels={{
            title: localize('com_ui_rc_selection_choice'),
            placeholder: localize('com_ui_rc_selection_choice'),
            empty: localize('com_ui_rc_selection_empty'),
            retry: localize('com_ui_leaf_retry'),
            loading: localize('com_ui_loading'),
            unauthenticated: localize('com_ui_rc_selection_signin'),
            forbidden: localize('com_ui_rc_selection_denied'),
            unavailable: localize('com_ui_rc_selection_unavailable'),
            syncRequired: localize('com_ui_rc_sync_required'),
            conflict: localize('com_ui_rc_selection_conflict'),
            selectionUnavailable: localize('com_ui_rc_selection_stale'),
            ambiguous: localize('com_ui_rc_selection_label_unavailable'),
            unlabeled: localize('com_ui_rc_selection_name_unavailable'),
          }}
        />
      )}
      {state.status === 'ready' &&
        state.accounts.length <= 1 &&
        selection &&
        (activeProjectName ? (
          <p role="status">
            {localize('com_ui_rc_active_selection', { project: activeProjectName })}
          </p>
        ) : (
          <p role="status">{localize('com_ui_rc_active_selection_unlabeled')}</p>
        ))}
      {state.status !== 'ready' && (
        <div role={state.status === 'loading' ? 'status' : 'alert'}>
          {localize(selectionStateMessage(state.status))}
          {state.status !== 'loading' && (
            <button
              type="button"
              className="text-text-primary ml-2 underline"
              onClick={() => void load()}
            >
              {localize('com_ui_leaf_retry')}
            </button>
          )}
        </div>
      )}
      {state.status === 'ready' && state.accounts.length > 1 && status !== 'idle' && (
        <p role={status === 'confirmed' || status === 'checking' ? 'status' : 'alert'}>
          {localize(selectionCheckMessage(status))}
        </p>
      )}
      {state.status === 'ready' && state.accounts.length > 1 && status === 'idle' && !selection && (
        <p className="text-text-secondary" role="status">
          {localize('com_ui_rc_selection_required')}
        </p>
      )}
      {state.status === 'ready' && state.accounts.length > 1 && status === 'invalid' && (
        <button type="button" className="text-text-primary underline" onClick={() => void load()}>
          {localize('com_ui_leaf_retry')}
        </button>
      )}
    </section>
  );
}
