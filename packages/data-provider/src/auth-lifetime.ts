import { isAxiosError } from 'axios';

/** A transport failure is not evidence that an authenticated identity was revoked. */
export function isTransientAuthError(error: unknown): boolean {
  if (!isAxiosError<{ error_code?: string }>(error)) return false;
  if (!error.response) return error.code !== 'ERR_CANCELED';
  const status = error.response.status;
  return (
    status === 408 ||
    status === 429 ||
    status >= 500 ||
    ['LOGIN_TRANSPORT_FAILED', 'LOGIN_HTTP_FAILED'].includes(error.response.data?.error_code ?? '')
  );
}

type AuthLifetime = { generation: number; intent: 'idle' | 'login' | 'logout' };
type AuthLifetimeGlobal = typeof globalThis & { __librechatAuthLifetime?: AuthLifetime };

// One browser-app owner, including separately bundled consumers. Not persisted on reload.
function lifetime(): AuthLifetime {
  const owner = globalThis as AuthLifetimeGlobal;
  owner.__librechatAuthLifetime ??= { generation: 0, intent: 'idle' };
  return owner.__librechatAuthLifetime;
}

export const captureAuthAttempt = (): number => lifetime().generation;
export const isAuthAttemptCurrent = (attempt: number): boolean => attempt === lifetime().generation;
export const canRefreshAuthContext = (): boolean => lifetime().intent === 'idle';

export function publishAuthToken(
  token: string,
  attempt: number,
  publish: (token: string, attempt: number) => void,
): boolean {
  if (!isAuthAttemptCurrent(attempt) || !canRefreshAuthContext()) return false;
  publish(token, attempt);
  return true;
}

export function beginAuthAttempt(intent: 'login' | 'logout'): number {
  const owner = lifetime();
  owner.generation += 1;
  owner.intent = intent;
  return owner.generation;
}

export function finishAuthAttempt(attempt: number): void {
  if (isAuthAttemptCurrent(attempt)) lifetime().intent = 'idle';
}
