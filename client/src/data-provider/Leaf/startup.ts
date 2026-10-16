import { AxiosError } from 'axios';
import { apiBaseUrl, request, isTransientAuthError } from 'librechat-data-provider';
import type { LeafContext } from 'librechat-data-provider';
import { leafCache } from './cache';
import {
  canInitializeLeafSession,
  activateInitializedLeafSession,
  isAuthAttemptCurrent,
  lockActiveLeafSession,
} from './session';

export async function restoreLeafStartup(
  id: string,
  token: string,
  captured: number,
  attempt: number,
) {
  const assertCurrent = () => {
    if (
      typeof id !== 'string' ||
      !id.trim() ||
      typeof token !== 'string' ||
      !token.trim() ||
      !isAuthAttemptCurrent(attempt) ||
      !canInitializeLeafSession(captured)
    )
      throw new Error('LEAF_STARTUP_RETIRED');
  };
  assertCurrent();
  try {
    const controller = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const expired = () => new AxiosError('LEAF initial context request timed out', 'ECONNABORTED');
    const context = await Promise.race([
      request.get<LeafContext>(`${apiBaseUrl()}/api/auth/leaf/context`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
        timeout: 10_000,
      }),
      new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(() => {
          controller.abort();
          reject(expired());
        }, 10_000);
      }),
    ])
      .catch((error: unknown) => {
        if (controller.signal.aborted) throw expired();
        throw error;
      })
      .finally(() => {
        if (deadline !== undefined) clearTimeout(deadline);
      });
    assertCurrent();
    if (context.accountId !== id) throw new Error('LEAF_ACCOUNT_MISMATCH');
    const expires = Date.parse(context.sessionExpiresAt);
    if (!Number.isFinite(expires) || expires <= Date.now()) throw new Error('LEAF_SESSION_EXPIRED');
    const snapshot = await leafCache.saveContext(context);
    assertCurrent();
    activateInitializedLeafSession(id, captured, attempt);
    return snapshot;
  } catch (error) {
    // Retired startup must not lock or publish over a genuinely newer account.
    if (
      !isTransientAuthError(error) &&
      isAuthAttemptCurrent(attempt) &&
      canInitializeLeafSession(captured)
    )
      lockActiveLeafSession();
    throw error;
  }
}
