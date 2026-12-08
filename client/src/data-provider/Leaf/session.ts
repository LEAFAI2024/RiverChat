import {
  beginAuthAttempt as beginSharedAuthAttempt,
  isAuthAttemptCurrent,
} from 'librechat-data-provider';
import { lockRefresh } from './lifecycle';
import { leafCache } from './cache';
export {
  captureAuthAttempt,
  capturePublishedAuthIdentity,
  isAuthAttemptCurrent,
  isPublishedAuthIdentityCurrent,
  canRefreshAuthContext,
  finishAuthAttempt,
  publishAuthIdentity,
  publishAuthToken,
  retirePublishedAuthIdentity,
} from 'librechat-data-provider';
export type { PublishedAuthIdentity } from 'librechat-data-provider';

export type LeafSessionLifetime = { accountId: string; generation: number };

export const LEAF_LOCK_STORAGE_KEY = 'leaf:session:restriction:v1';
export type LeafSessionState = 'uninitialized' | 'active' | 'locked';
type Restriction = { version: 1; accountId: string | null; generation: number; nonce: string };
function readRestriction(): Restriction | null {
  const raw = localStorage.getItem(LEAF_LOCK_STORAGE_KEY);
  if (raw === null) return null;
  const value: unknown = JSON.parse(raw);
  if (
    !value ||
    typeof value !== 'object' ||
    !('version' in value) ||
    value.version !== 1 ||
    !('accountId' in value) ||
    !(
      value.accountId === null ||
      (typeof value.accountId === 'string' && value.accountId.trim())
    ) ||
    !('generation' in value) ||
    typeof value.generation !== 'number' ||
    !Number.isSafeInteger(value.generation) ||
    value.generation < 0 ||
    !('nonce' in value) ||
    typeof value.nonce !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.nonce)
  )
    throw new Error('LEAF_LOCK_METADATA_INVALID');
  return value as Restriction;
}

let accountId: string | null = null;
let generation = 0;
let state: LeafSessionState = 'uninitialized';
try {
  if (typeof window !== 'undefined') {
    const marker = readRestriction();
    if (marker) {
      state = 'locked';
      accountId = marker.accountId;
      generation = marker.generation;
    }
  }
} catch {
  // Unreadable restriction metadata cannot authorize reload restoration.
  state = 'locked';
}
const listeners = new Set<() => void>();
export const getLeafSessionState = (): LeafSessionState => state;
export function canRecheckRemoteLeafLogin(): boolean {
  if (state !== 'locked') return false;
  try {
    return readRestriction() === null;
  } catch {
    return false;
  }
}
export const captureLeafInitialization = (): number => generation;
export const canInitializeLeafSession = (captured: number): boolean => {
  if (state !== 'uninitialized' || generation !== captured) return false;
  try {
    if (readRestriction() === null) return true;
  } catch {
    // A storage failure that starts during verification retires that startup too.
  }
  lockActiveLeafSession();
  return false;
};
export function beginAuthAttempt(intent: 'login' | 'logout'): number {
  const attempt = beginSharedAuthAttempt(intent);
  lockActiveLeafSession();
  return attempt;
}

export const captureLeafSession = (id: string): LeafSessionLifetime => ({
  accountId: id,
  generation,
});

export function captureActiveLeafSession(): LeafSessionLifetime | undefined {
  if (state !== 'active' || !accountId) return undefined;
  return captureLeafSession(accountId);
}

export const isLeafSessionCurrent = (session: LeafSessionLifetime): boolean =>
  state === 'active' && session.accountId === accountId && session.generation === generation;

export function subscribeLeafSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function retainLock(event?: Event) {
  generation += 1;
  state = 'locked';
  if (accountId) lockRefresh(accountId);
  if (!(event instanceof CustomEvent && event.detail?.remote === true)) {
    try {
      const previous = readRestriction();
      generation = Math.max(generation, (previous?.generation ?? 0) + 1);
      localStorage.setItem(
        LEAF_LOCK_STORAGE_KEY,
        JSON.stringify({ version: 1, accountId, generation, nonce: crypto.randomUUID() }),
      );
    } catch {
      // The in-memory lock remains authoritative even when persistence fails.
      state = 'locked';
    }
  }
  listeners.forEach((listener) => listener());
}

export function lockActiveLeafSession(): void {
  // The cache's event listener also broadcasts its existing cross-tab lock.
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('leaf:lock'));
  else {
    leafCache.lock();
    retainLock();
  }
}

// Production callers must verify a complete fresh LEAF login before calling this.
export function beginLeafSession(id: string, attempt?: number): void {
  if (!id.trim()) throw new Error('LEAF_ACCOUNT_MISSING');
  if (attempt !== undefined && !isAuthAttemptCurrent(attempt)) throw new Error('LEAF_AUTH_RETIRED');
  lockActiveLeafSession();
  if (attempt !== undefined && !isAuthAttemptCurrent(attempt)) throw new Error('LEAF_AUTH_RETIRED');
  try {
    localStorage.removeItem(LEAF_LOCK_STORAGE_KEY);
  } catch {
    throw new Error('LEAF_LOCK_STORAGE_UNAVAILABLE');
  }
  accountId = id;
  generation += 1;
  state = 'active';
  listeners.forEach((listener) => listener());
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('leaf:ready'));
}

/** Called only after both native authentication and bridge verification, never to clear a lock. */
export function activateInitializedLeafSession(
  id: string,
  captured: number,
  attempt: number,
): void {
  if (!id.trim() || !isAuthAttemptCurrent(attempt) || !canInitializeLeafSession(captured))
    throw new Error('LEAF_STARTUP_RETIRED');
  accountId = id;
  generation += 1;
  state = 'active';
  listeners.forEach((listener) => listener());
}

if (typeof window !== 'undefined') {
  window.addEventListener('leaf:lock', retainLock);
  window.addEventListener('storage', (event) => {
    if ((event.key === LEAF_LOCK_STORAGE_KEY || event.key === null) && event.newValue !== null)
      window.dispatchEvent(new CustomEvent('leaf:lock', { detail: { remote: true } }));
    else if (event.key === LEAF_LOCK_STORAGE_KEY && event.oldValue !== null)
      window.dispatchEvent(new Event('leaf:remote-ready'));
  });
}
