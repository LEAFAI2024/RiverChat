import { useEffect, useRef } from 'react';
import type { RcSelection, RcSelectionState, RcSession } from './rcAccountChoice';
import {
  hasDuplicateRcAccountLabels,
  isRcSelectionValid,
  rcAccountLabel,
  resolveRcChoice,
} from './rcAccountChoice';

type Labels = {
  title: string;
  placeholder: string;
  empty: string;
  retry: string;
  loading: string;
  unauthenticated: string;
  forbidden: string;
  unavailable: string;
  syncRequired?: string;
  conflict: string;
  selectionUnavailable: string;
  ambiguous: string;
  unlabeled: string;
};

/**
 * Controlled UI only; selection does not switch RC or grant authority.
 * The host must supply a currently verified session or null and must recheck
 * server authorization before operations. The host owns drafts and operations.
 */
export function RcAccountSelector({
  state,
  selection,
  currentSession,
  labels,
  onSelect,
  onRetry,
  onSelectionValidityChange,
}: {
  state: RcSelectionState;
  selection: RcSelection | null;
  currentSession: RcSession | null;
  labels: Labels;
  onSelect: (selection: RcSelection) => void;
  onRetry: () => void;
  /** Notification only. The host must synchronously recheck selection and server authorization before operations. */
  onSelectionValidityChange: (valid: boolean) => void;
}) {
  const statusRef = useRef<HTMLDivElement>(null);
  const selectRef = useRef<HTMLSelectElement>(null);
  const retryFocus = useRef(false);
  const retryStatus = useRef<HTMLDivElement | null>(null);
  const listCurrent =
    state.status === 'ready' &&
    currentSession !== null &&
    state.session.accountId === currentSession.accountId &&
    state.session.generation === currentSession.generation;
  const valid = isRcSelectionValid(state, selection, currentSession);
  useEffect(() => {
    onSelectionValidityChange(valid);
  }, [onSelectionValidityChange, valid]);
  useEffect(() => {
    if (!retryFocus.current) return;
    if (
      document.activeElement !== document.body &&
      document.activeElement !== statusRef.current &&
      document.activeElement !== retryStatus.current
    ) {
      retryFocus.current = false;
      retryStatus.current = null;
      return;
    }
    if (state.status === 'ready') {
      (selectRef.current ?? statusRef.current)?.focus();
      retryFocus.current = false;
      retryStatus.current = null;
    } else {
      statusRef.current?.focus();
      retryStatus.current = statusRef.current;
      if (state.status !== 'loading') retryFocus.current = false;
    }
  }, [state.status]);
  if (state.status !== 'ready') {
    return (
      <div ref={statusRef} tabIndex={-1} role={state.status === 'loading' ? 'status' : 'alert'}>
        <span>{labels[state.status] ?? labels.unavailable}</span>
        {(state.status === 'unavailable' ||
          state.status === 'conflict' ||
          state.status === 'syncRequired') && (
          <button
            type="button"
            onClick={() => {
              retryFocus.current = true;
              onRetry();
            }}
          >
            {labels.retry}
          </button>
        )}
      </div>
    );
  }
  if (!listCurrent) {
    return (
      <div ref={statusRef} tabIndex={-1} role="alert">
        {labels.selectionUnavailable}
      </div>
    );
  }
  if (state.accounts.length === 0)
    return (
      <div ref={statusRef} tabIndex={-1} role="status">
        {labels.empty}
        {selection && ` ${labels.selectionUnavailable}`}
      </div>
    );
  const selected = valid ? selection?.rcId : '';
  const accountLabels = state.accounts.map((account) => rcAccountLabel(account));
  const labelCounts = new Map<string, number>();
  for (const label of accountLabels) {
    const visibleLabel = label ?? labels.unlabeled;
    labelCounts.set(visibleLabel, (labelCounts.get(visibleLabel) ?? 0) + 1);
  }
  return (
    <div>
      <label>
        <span>{labels.title}</span>
        <select
          disabled={!listCurrent}
          ref={selectRef}
          value={selected ?? ''}
          onChange={(event) => {
            const account = resolveRcChoice(state, event.target.value);
            if (account && currentSession && listCurrent)
              onSelect({
                rcId: account.id,
                assignmentVersion: account.version,
                session: { ...currentSession },
              });
          }}
        >
          <option value="" disabled>
            {labels.placeholder}
          </option>
          {state.accounts.map((account) => {
            const label = rcAccountLabel(account) ?? labels.unlabeled;
            return (
              <option
                key={account.id}
                value={account.id}
                disabled={(labelCounts.get(label) ?? 0) > 1}
              >
                {label}
              </option>
            );
          })}
        </select>
      </label>
      {hasDuplicateRcAccountLabels(state.accounts) && (
        <p role="alert" className="text-text-secondary">
          {labels.ambiguous}
        </p>
      )}
      {selection && !valid && <span role="alert">{labels.selectionUnavailable}</span>}
    </div>
  );
}
