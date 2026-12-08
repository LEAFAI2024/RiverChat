import { AxiosError, AxiosHeaders } from 'axios';
import {
  isTransientAuthError,
  beginAuthAttempt,
  canRefreshAuthContext,
  captureAuthAttempt,
  finishAuthAttempt,
  isAuthAttemptCurrent,
  capturePublishedAuthIdentity,
  isPublishedAuthIdentityCurrent,
  publishAuthIdentity,
  publishAuthToken,
  retirePublishedAuthIdentity,
} from '../src/auth-lifetime';

beforeEach(() => {
  const attempt = beginAuthAttempt('logout');
  finishAuthAttempt(attempt);
});

describe('shared browser-app auth attempt ownership', () => {
  test.each([408, 429, 500, 502, 503, 504, 401, 403])(
    'classifies HTTP %s without granting access',
    (status) => {
      const config = { headers: new AxiosHeaders() };
      const failure = new AxiosError('Synthetic HTTP error', undefined, config, undefined, {
        status,
        statusText: 'Synthetic error',
        headers: {},
        config,
        data: {},
      });
      expect(isTransientAuthError(failure)).toBe(status === 408 || status === 429 || status >= 500);
    },
  );
  test('recognizes the observed transport failure even on a legacy 400 response', () => {
    const config = { headers: new AxiosHeaders() };
    expect(
      isTransientAuthError(
        new AxiosError('Synthetic transport failure', undefined, config, undefined, {
          status: 400,
          statusText: 'Bad Request',
          headers: {},
          config,
          data: { error_code: 'LOGIN_TRANSPORT_FAILED' },
        }),
      ),
    ).toBe(true);
    expect(isTransientAuthError(new Error('Unclassified failure'))).toBe(false);
    expect(isTransientAuthError(new AxiosError('Cancelled', 'ERR_CANCELED'))).toBe(false);
  });
  test('forwards the original current attempt to the token producer', () => {
    const attempt = beginAuthAttempt('login');
    finishAuthAttempt(attempt);
    const publish = jest.fn();
    expect(publishAuthToken('synthetic-current-token', attempt, publish)).toBe(true);
    expect(publish).toHaveBeenCalledWith('synthetic-current-token', attempt);
  });
  test('finish marks intent idle without minting a published identity', () => {
    const attempt = beginAuthAttempt('login');
    finishAuthAttempt(attempt);

    expect(capturePublishedAuthIdentity()).toBeNull();
    const identity = publishAuthIdentity(attempt, 'synthetic-user', 'local');
    expect(identity).toMatchObject({ attempt, userId: 'synthetic-user', provider: 'local' });
    expect(identity?.revision).toEqual(expect.any(Number));
    expect(identity).toBe(capturePublishedAuthIdentity());
    expect(Object.isFrozen(identity)).toBe(true);
    expect(isPublishedAuthIdentityCurrent(identity)).toBe(true);
  });
  test('a stale clear cannot retire the identity published by a newer same-account login', () => {
    const oldAttempt = beginAuthAttempt('login');
    finishAuthAttempt(oldAttempt);
    publishAuthIdentity(oldAttempt, 'synthetic-user', 'local');

    const currentAttempt = beginAuthAttempt('login');
    finishAuthAttempt(currentAttempt);
    const currentIdentity = publishAuthIdentity(currentAttempt, 'synthetic-user', 'local');

    expect(retirePublishedAuthIdentity(oldAttempt)).toBe(false);
    expect(capturePublishedAuthIdentity()).toBe(currentIdentity);
    expect(isPublishedAuthIdentityCurrent(currentIdentity)).toBe(true);
  });
  test('a normal refresh keeps the same published identity for the current attempt', () => {
    const attempt = beginAuthAttempt('login');
    finishAuthAttempt(attempt);
    const identity = publishAuthIdentity(attempt, 'synthetic-user', 'local');

    expect(publishAuthIdentity(attempt, 'synthetic-user', 'local')).toBe(identity);
    expect(isPublishedAuthIdentityCurrent(identity)).toBe(true);
  });
  test('republishing after retirement does not revive an older same-attempt identity snapshot', () => {
    const attempt = beginAuthAttempt('login');
    finishAuthAttempt(attempt);
    const retiredIdentity = publishAuthIdentity(attempt, 'synthetic-user', 'local');

    expect(retirePublishedAuthIdentity(attempt)).toBe(true);
    expect(isPublishedAuthIdentityCurrent(retiredIdentity)).toBe(false);

    const republishedIdentity = publishAuthIdentity(attempt, 'synthetic-user', 'local');
    expect(republishedIdentity).not.toBe(retiredIdentity);
    expect(republishedIdentity).not.toBeNull();
    expect(retiredIdentity).not.toBeNull();
    expect(republishedIdentity!.revision).toBeGreaterThan(retiredIdentity!.revision);
    expect(isPublishedAuthIdentityCurrent(retiredIdentity)).toBe(false);
    expect(isPublishedAuthIdentityCurrent(republishedIdentity)).toBe(true);
  });
  test('a different identity in the same attempt receives a new revision', () => {
    const attempt = beginAuthAttempt('login');
    finishAuthAttempt(attempt);
    const first = publishAuthIdentity(attempt, 'synthetic-user', 'local');
    const second = publishAuthIdentity(attempt, 'other-user', 'local');

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(second!.revision).toBeGreaterThan(first!.revision);
    expect(isPublishedAuthIdentityCurrent(first)).toBe(false);
    expect(isPublishedAuthIdentityCurrent(second)).toBe(true);
  });
  test('does not trust a published identity from an older lifetime shape without a revision counter', () => {
    const owner = globalThis as typeof globalThis & {
      __librechatAuthLifetime?: {
        generation: number;
        intent: 'idle' | 'login' | 'logout';
        publishedIdentity?: { attempt: number; userId: string; provider: string };
        publicationRevision?: number;
      };
    };
    const previous = owner.__librechatAuthLifetime;
    try {
      owner.__librechatAuthLifetime = {
        generation: 7,
        intent: 'idle',
        publishedIdentity: { attempt: 7, userId: 'synthetic-user', provider: 'local' },
      };

      expect(capturePublishedAuthIdentity()).toBeNull();
      const attempt = beginAuthAttempt('login');
      finishAuthAttempt(attempt);
      const identity = publishAuthIdentity(attempt, 'synthetic-user', 'local');
      expect(identity?.revision).toBe(1);
      expect(isPublishedAuthIdentityCurrent(identity)).toBe(true);
    } finally {
      owner.__librechatAuthLifetime = previous;
    }
  });
  test('rejects blank or pending publications and retires only the current attempt', () => {
    const attempt = beginAuthAttempt('login');
    expect(publishAuthIdentity(attempt, 'synthetic-user', 'local')).toBeNull();
    finishAuthAttempt(attempt);
    expect(publishAuthIdentity(attempt, ' ', 'local')).toBeNull();
    expect(publishAuthIdentity(attempt, 'synthetic-user', ' ')).toBeNull();
    const identity = publishAuthIdentity(attempt, 'synthetic-user', 'local');
    expect(retirePublishedAuthIdentity(attempt)).toBe(true);
    expect(capturePublishedAuthIdentity()).toBeNull();
    expect(isPublishedAuthIdentityCurrent(identity)).toBe(false);
  });
  test('does not publish a retired attempt or publish while logout is pending', () => {
    const old = captureAuthAttempt();
    const logout = beginAuthAttempt('logout');
    const publish = jest.fn();
    expect(publishAuthToken('synthetic-old-token', old, publish)).toBe(false);
    expect(publishAuthToken('synthetic-logout-token', logout, publish)).toBe(false);
    finishAuthAttempt(beginAuthAttempt('login'));
    expect(publishAuthToken('synthetic-old-token', old, publish)).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });
  test('old completion cannot enable ordinary refresh after newer logout', () => {
    const old = beginAuthAttempt('login');
    const logout = beginAuthAttempt('logout');
    finishAuthAttempt(old);
    expect(isAuthAttemptCurrent(old)).toBe(false);
    expect(captureAuthAttempt()).toBe(logout);
    expect(canRefreshAuthContext()).toBe(false);
    const fresh = beginAuthAttempt('login');
    finishAuthAttempt(fresh);
    expect(isAuthAttemptCurrent(fresh)).toBe(true);
    expect(canRefreshAuthContext()).toBe(true);
  });
  test('separately loaded module consumers share the same app owner', () => {
    const current = beginAuthAttempt('login');
    jest.isolateModules(() => {
      const other =
        jest.requireActual<typeof import('../src/auth-lifetime')>('../src/auth-lifetime');
      expect(other.captureAuthAttempt()).toBe(current);
      other.beginAuthAttempt('logout');
    });
    expect(isAuthAttemptCurrent(current)).toBe(false);
    expect(canRefreshAuthContext()).toBe(false);
    finishAuthAttempt(beginAuthAttempt('login'));
  });
});
