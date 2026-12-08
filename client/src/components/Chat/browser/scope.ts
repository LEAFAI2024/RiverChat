import { useMemo, useSyncExternalStore } from 'react';
import {
  canRefreshAuthContext,
  captureAuthAttempt,
  capturePublishedAuthIdentity,
  isAuthAttemptCurrent,
  isPublishedAuthIdentityCurrent,
  QueryKeys,
} from 'librechat-data-provider';
import type { PublishedAuthIdentity } from 'librechat-data-provider';
import type { LeafSessionLifetime } from '~/data-provider/Leaf/session';
import {
  captureActiveLeafSession,
  isLeafSessionCurrent,
  subscribeLeafSession,
} from '~/data-provider/Leaf/session';

export type BrowserIdentityScope = {
  key: string;
  userId?: string;
  provider?: string;
  authAttempt: number;
  publishedAuthIdentity: PublishedAuthIdentity | null;
  requiresLeafSession: boolean;
  leafSession?: LeafSessionLifetime;
};

type BrowserIdentityScopeInput = {
  userId?: string;
  provider?: string;
  authAttempt: number;
  publishedAuthIdentity: PublishedAuthIdentity | null;
  leafSessionSnapshot: string;
  leafSession?: LeafSessionLifetime;
};

function getLeafSessionSnapshot(): string {
  const session = captureActiveLeafSession();
  return session ? JSON.stringify([session.accountId, session.generation]) : '';
}

function getBrowserIdentitySnapshot(): string {
  return JSON.stringify([captureAuthAttempt(), getLeafSessionSnapshot()]);
}

export function createBrowserIdentityScope({
  userId,
  provider,
  authAttempt,
  publishedAuthIdentity,
  leafSessionSnapshot,
  leafSession,
}: BrowserIdentityScopeInput): BrowserIdentityScope {
  const requiresLeafSession = provider === 'leaf';
  return {
    key: JSON.stringify([
      userId ?? null,
      provider ?? null,
      authAttempt,
      publishedAuthIdentity
        ? [
            publishedAuthIdentity.attempt,
            publishedAuthIdentity.userId,
            publishedAuthIdentity.provider,
            publishedAuthIdentity.revision,
          ]
        : null,
      requiresLeafSession ? leafSessionSnapshot : null,
    ]),
    userId,
    provider,
    authAttempt,
    publishedAuthIdentity,
    requiresLeafSession,
    leafSession,
  };
}

export function isBrowserIdentityCurrent(scope: BrowserIdentityScope): boolean {
  return (
    isAuthAttemptCurrent(scope.authAttempt) &&
    canRefreshAuthContext() &&
    !!scope.userId &&
    !!scope.provider &&
    !!scope.publishedAuthIdentity &&
    scope.publishedAuthIdentity.attempt === scope.authAttempt &&
    scope.publishedAuthIdentity.userId === scope.userId &&
    scope.publishedAuthIdentity.provider === scope.provider &&
    isPublishedAuthIdentityCurrent(scope.publishedAuthIdentity) &&
    (!scope.requiresLeafSession ||
      (!!scope.leafSession &&
        scope.leafSession.accountId === scope.userId &&
        isLeafSessionCurrent(scope.leafSession)))
  );
}

export function hasTrustedBrowserIdentity(scope: BrowserIdentityScope): boolean {
  return !!scope.userId && !!scope.provider && isBrowserIdentityCurrent(scope);
}

export function useBrowserIdentityScope(userId?: string, provider?: string): BrowserIdentityScope {
  useSyncExternalStore(
    subscribeLeafSession,
    getBrowserIdentitySnapshot,
    getBrowserIdentitySnapshot,
  );
  const authAttempt = captureAuthAttempt();
  const publishedAuthIdentity = capturePublishedAuthIdentity();
  const leafSessionSnapshot = getLeafSessionSnapshot();
  const leafSession = useMemo(() => {
    if (provider !== 'leaf') return undefined;
    const session = captureActiveLeafSession();
    if (
      !session ||
      session.accountId !== userId ||
      JSON.stringify([session.accountId, session.generation]) !== leafSessionSnapshot
    )
      return undefined;
    return session;
  }, [leafSessionSnapshot, provider, userId]);
  return useMemo(
    () =>
      createBrowserIdentityScope({
        userId,
        provider,
        authAttempt,
        publishedAuthIdentity,
        leafSessionSnapshot,
        leafSession,
      }),
    [authAttempt, leafSession, leafSessionSnapshot, publishedAuthIdentity, provider, userId],
  );
}

export function createBrowserRunStatusQueryKey(
  userId: string | undefined,
  identityScopeKey: string,
  conversationId: string | undefined,
) {
  return [QueryKeys.browserRunStatus, userId, identityScopeKey, conversationId] as const;
}
