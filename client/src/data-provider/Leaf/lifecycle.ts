import type { LeafRefreshReason, LeafRefreshResponse } from 'librechat-data-provider';

const active = new Map<string, Promise<LeafRefreshResponse>>();
const attempts = new Map<string, number>();
const successes = new Map<string, number>();
const AUTOMATIC_REFRESH_COOLDOWN_MS = 12 * 60 * 60 * 1000;
// Ordinary completed checks with independently verified Groups also schedule
// the next daily check; this is not aggregate successful verification.
const completedGroupChecks = new Map<string, number>();
const generations = new Map<string, number>();

export class RefreshFailure extends Error {
  constructor(public readonly result: LeafRefreshResponse) {
    super('LEAF_REFRESH_FAILED');
  }
}

/** Automatic lifecycle checks share a twelve-hour cooldown; manual and action checks stay immediate. */
export function refreshAccount(
  accountId: string,
  reason: LeafRefreshReason,
  send: (request: { reason: LeafRefreshReason; requestId: string }) => Promise<LeafRefreshResponse>,
  now = Date.now(),
): Promise<LeafRefreshResponse> {
  const independent = reason === 'high-risk';
  const running = independent ? undefined : active.get(accountId);
  if (running) return running;
  const recent = attempts.get(accountId);
  if (
    !independent &&
    reason !== 'manual' &&
    recent !== undefined &&
    now - recent < AUTOMATIC_REFRESH_COOLDOWN_MS
  ) {
    return Promise.reject(new Error('LEAF_REFRESH_COOLDOWN'));
  }
  if (!independent) attempts.set(accountId, now);
  const generation = generations.get(accountId);
  const requestId = crypto.randomUUID();
  const promise = send({ reason, requestId })
    .then((result) => {
      if (generations.get(accountId) !== generation) throw new Error('LEAF_CACHE_LOCKED');
      if (independent && (result.reason !== reason || result.requestId !== requestId))
        throw new Error('LEAF_REFRESH_RESPONSE_MISMATCH');
      if (!result.success) {
        if (!independent && result.groups.some((group) => group.success && group.version))
          completedGroupChecks.set(accountId, now);
        throw new RefreshFailure(result);
      }
      successes.set(accountId, now);
      return result;
    })
    .finally(() => {
      if (active.get(accountId) === promise) active.delete(accountId);
    });
  if (!independent) active.set(accountId, promise);
  return promise;
}

export function dailyDue(accountId: string, now = Date.now()): boolean {
  const verified = successes.get(accountId);
  const completed = completedGroupChecks.get(accountId);
  const checked = Math.max(verified ?? -Infinity, completed ?? -Infinity);
  return !Number.isFinite(checked) || now - checked >= 12 * 60 * 60 * 1000;
}

export function lockRefresh(accountId: string): void {
  generations.set(accountId, (generations.get(accountId) ?? 0) + 1);
  active.delete(accountId);
  attempts.delete(accountId);
  successes.delete(accountId);
  completedGroupChecks.delete(accountId);
}
