import type { LeafRefreshReason, LeafRefreshResponse } from 'librechat-data-provider';

const active = new Map<string, Promise<LeafRefreshResponse>>();
const attempts = new Map<string, number>();
const successes = new Map<string, number>();
const AUTOMATIC_REFRESH_COOLDOWN_MS = 12 * 60 * 60 * 1000;
const FAILED_REFRESH_RETRY_COOLDOWN_MS = 5 * 60 * 1000;
const retryAfter = new Map<string, number>();
// Ordinary completed checks with independently verified Groups also schedule
// the next daily check; this is not aggregate successful verification.
const completedGroupChecks = new Map<string, number>();
const generations = new Map<string, number>();

export class RefreshFailure extends Error {
  constructor(public readonly result: LeafRefreshResponse) {
    super('LEAF_REFRESH_FAILED');
  }
}

/** Successful automatic checks cool down for twelve hours; failed checks retry after five minutes. */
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
  const retryDeadline = retryAfter.get(accountId);
  if (
    !independent &&
    reason !== 'manual' &&
    recent !== undefined &&
    (retryDeadline === undefined
      ? now - recent < AUTOMATIC_REFRESH_COOLDOWN_MS
      : now < retryDeadline)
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
        const verifiedGroup = result.groups.some((group) => group.success && group.version);
        if (!independent && verifiedGroup) {
          completedGroupChecks.set(accountId, now);
          retryAfter.delete(accountId);
        } else if (!independent) {
          retryAfter.set(accountId, now + FAILED_REFRESH_RETRY_COOLDOWN_MS);
        }
        throw new RefreshFailure(result);
      }
      successes.set(accountId, now);
      retryAfter.delete(accountId);
      return result;
    })
    .catch((error: unknown) => {
      if (
        !independent &&
        generations.get(accountId) === generation &&
        !(error instanceof RefreshFailure)
      )
        retryAfter.set(accountId, now + FAILED_REFRESH_RETRY_COOLDOWN_MS);
      throw error;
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
  retryAfter.delete(accountId);
}
