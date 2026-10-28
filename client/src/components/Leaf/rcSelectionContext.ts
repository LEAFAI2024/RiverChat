import { isRcSelectionValid, resolveRcChoice } from './rcAccountChoice';
import type { RcSelection, RcSelectionState, RcSession } from './rcAccountChoice';

type ContextResponse = { status: number; body: unknown };
type Verification =
  | { status: 'confirmed'; context: { id: string; projectId: string; version: number } }
  | {
      status: 'retired' | 'unauthenticated' | 'forbidden' | 'conflict' | 'invalid' | 'unavailable';
    };

/** Relative path for the CORE point-in-time context route, never a resource authorization. */
export function rcSelectionContextPath(
  baseUrl: string,
  id: string,
  version: number,
): string | null {
  if (
    !id ||
    id === '.' ||
    id === '..' ||
    id.length > 256 ||
    id.trim() !== id ||
    !Number.isSafeInteger(version) ||
    version < 0
  )
    return null;
  try {
    const base = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
    return `${base}/api/auth/leaf/rc/accounts/${encodeURIComponent(id)}/context?version=${version}`;
  } catch {
    return null;
  }
}

/** Confirms point-in-time metadata only; this neither changes session scope nor authorizes a resource. */
export async function verifyRcSelectionContext({
  state,
  selection,
  currentSession,
  isCurrent,
  getCurrentState,
  request,
  signal,
}: {
  state: RcSelectionState;
  selection: RcSelection;
  currentSession: RcSession;
  /** Must recheck session lifetime, selected RC and request identity using live state. */
  isCurrent: (session: RcSession, selection: RcSelection) => boolean;
  /** Returns the current list, never the list captured at request start. */
  getCurrentState: () => RcSelectionState;
  request: (id: string, version: number, signal: AbortSignal) => Promise<ContextResponse>;
  signal: AbortSignal;
}): Promise<Verification> {
  const capturedSession = { ...currentSession };
  const capturedSelection = { ...selection, session: { ...selection.session } };
  const active = () =>
    !signal.aborted &&
    isCurrent(capturedSession, capturedSelection) &&
    isRcSelectionValid(getCurrentState(), capturedSelection, capturedSession);
  if (!active() || !isRcSelectionValid(state, capturedSelection, capturedSession)) {
    return { status: 'retired' };
  }
  const account = resolveRcChoice(state, capturedSelection.rcId);
  if (!account) return { status: 'retired' };
  const expected = { id: account.id, projectId: account.projectId, version: account.version };
  let response: ContextResponse;
  try {
    response = await request(expected.id, expected.version, signal);
  } catch {
    return { status: active() ? 'unavailable' : 'retired' };
  }
  if (!active()) return { status: 'retired' };
  const latest = resolveRcChoice(getCurrentState(), capturedSelection.rcId);
  if (!latest || latest.projectId !== expected.projectId) return { status: 'retired' };
  if (response.status === 400) return { status: 'invalid' };
  if (response.status === 401) return { status: 'unauthenticated' };
  if (response.status === 403) return { status: 'forbidden' };
  if (response.status === 409) return { status: 'conflict' };
  if (response.status !== 200 || !response.body || typeof response.body !== 'object') {
    return { status: 'unavailable' };
  }
  const body = response.body as { ok?: unknown; value?: unknown };
  if (body.ok !== true || !body.value || typeof body.value !== 'object') {
    return { status: 'unavailable' };
  }
  const value = body.value as Record<string, unknown>;
  if (
    value.id !== expected.id ||
    value.projectId !== expected.projectId ||
    value.version !== expected.version
  ) {
    return { status: 'conflict' };
  }
  return { status: 'confirmed', context: expected };
}
