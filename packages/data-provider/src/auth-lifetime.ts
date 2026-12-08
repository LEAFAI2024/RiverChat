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

export type PublishedAuthIdentity = Readonly<{
  attempt: number;
  userId: string;
  provider: string;
  revision: number;
}>;

type AuthLifetime = {
  generation: number;
  intent: 'idle' | 'login' | 'logout';
  publicationRevision: number;
  publishedIdentity?: PublishedAuthIdentity;
};
type AuthLifetimeGlobal = typeof globalThis & { __librechatAuthLifetime?: AuthLifetime };

// One browser-app owner, including separately bundled consumers. Not persisted on reload.
function lifetime(): AuthLifetime {
  const owner = globalThis as AuthLifetimeGlobal;
  if (!owner.__librechatAuthLifetime) {
    owner.__librechatAuthLifetime = {
      generation: 0,
      intent: 'idle',
      publicationRevision: 0,
    };
  } else {
    const current = owner.__librechatAuthLifetime;
    const revision = current.publicationRevision;
    if (!Number.isSafeInteger(revision) || (revision ?? -1) < 0) {
      // Older bundles do not carry the publication counter, so their identity is untrusted.
      current.publishedIdentity = undefined;
      current.publicationRevision = 0;
    }
  }
  return owner.__librechatAuthLifetime;
}

export const captureAuthAttempt = (): number => lifetime().generation;
export const isAuthAttemptCurrent = (attempt: number): boolean => attempt === lifetime().generation;
export const canRefreshAuthContext = (): boolean => lifetime().intent === 'idle';

export function capturePublishedAuthIdentity(): PublishedAuthIdentity | null {
  const owner = lifetime();
  const identity = owner.publishedIdentity;
  return owner.intent === 'idle' &&
    identity?.attempt === owner.generation &&
    identity.revision === owner.publicationRevision
    ? identity
    : null;
}

export function isPublishedAuthIdentityCurrent(
  identity: PublishedAuthIdentity | null | undefined,
): boolean {
  if (!identity) return false;
  const current = capturePublishedAuthIdentity();
  return (
    current === identity &&
    current.revision === identity.revision &&
    current.attempt === identity.attempt &&
    current.userId === identity.userId &&
    current.provider === identity.provider
  );
}

export function publishAuthIdentity(
  attempt: number,
  userId: string,
  provider: string,
): PublishedAuthIdentity | null {
  const owner = lifetime();
  if (
    attempt !== owner.generation ||
    owner.intent !== 'idle' ||
    typeof userId !== 'string' ||
    !userId.trim() ||
    typeof provider !== 'string' ||
    !provider.trim()
  )
    return null;
  const existing = owner.publishedIdentity;
  if (
    existing?.attempt === attempt &&
    existing.userId === userId &&
    existing.provider === provider &&
    existing.revision === owner.publicationRevision
  )
    return existing;
  const revision = owner.publicationRevision + 1;
  if (!Number.isSafeInteger(revision)) return null;
  owner.publicationRevision = revision;
  const identity = Object.freeze({ attempt, userId, provider, revision });
  owner.publishedIdentity = identity;
  return identity;
}

export function retirePublishedAuthIdentity(attempt: number): boolean {
  const owner = lifetime();
  if (attempt !== owner.generation) return false;
  owner.publishedIdentity = undefined;
  return true;
}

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
  owner.publishedIdentity = undefined;
  return owner.generation;
}

export function finishAuthAttempt(attempt: number): void {
  if (isAuthAttemptCurrent(attempt)) lifetime().intent = 'idle';
}
