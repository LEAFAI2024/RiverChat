import { act, cleanup, renderHook } from '@testing-library/react';
import {
  captureAuthAttempt,
  finishAuthAttempt,
  publishAuthIdentity,
  publishAuthToken,
  retirePublishedAuthIdentity,
} from 'librechat-data-provider';
import {
  createBrowserIdentityScope,
  hasTrustedBrowserIdentity,
  isBrowserIdentityCurrent,
  useBrowserIdentityScope,
} from './scope';
import {
  beginAuthAttempt,
  beginLeafSession,
  lockActiveLeafSession,
} from '~/data-provider/Leaf/session';

beforeEach(() => {
  const attempt = beginAuthAttempt('logout');
  finishAuthAttempt(attempt);
  finishAuthAttempt(captureAuthAttempt());
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('Browser identity scope', () => {
  it('keeps the same key across a normal token refresh', () => {
    const attempt = beginAuthAttempt('login');
    finishAuthAttempt(attempt);
    const identity = publishAuthIdentity(attempt, 'user-1', 'local');
    const publish = jest.fn();
    const { result, rerender } = renderHook(() => useBrowserIdentityScope('user-1', 'local'));
    const originalKey = result.current.key;

    expect(publishAuthToken('refreshed-token', captureAuthAttempt(), publish)).toBe(true);
    rerender();

    expect(publish).toHaveBeenCalledWith('refreshed-token', captureAuthAttempt());
    expect(result.current.key).toBe(originalKey);
    expect(result.current.publishedAuthIdentity).toBe(identity);
  });

  it('retires a captured identity as soon as a login or logout intent begins', () => {
    const current = beginAuthAttempt('login');
    finishAuthAttempt(current);
    publishAuthIdentity(current, 'user-1', 'local');
    const { result } = renderHook(() => useBrowserIdentityScope('user-1', 'local'));
    const previousScope = result.current;
    let attempt = 0;

    act(() => {
      attempt = beginAuthAttempt('logout');
      expect(isBrowserIdentityCurrent(previousScope)).toBe(false);
    });

    expect(isBrowserIdentityCurrent(previousScope)).toBe(false);
    expect(result.current.authAttempt).toBe(attempt);
    expect(result.current.key).not.toBe(previousScope.key);
    finishAuthAttempt(attempt);
  });

  it('fails closed after finish until the exact identity is published', () => {
    const oldAttempt = beginAuthAttempt('login');
    finishAuthAttempt(oldAttempt);
    publishAuthIdentity(oldAttempt, 'old-user', 'local');
    const oldScope = createBrowserIdentityScope({
      userId: 'old-user',
      provider: 'local',
      authAttempt: captureAuthAttempt(),
      publishedAuthIdentity: publishAuthIdentity(oldAttempt, 'old-user', 'local'),
      leafSessionSnapshot: '',
    });
    const attempt = beginAuthAttempt('login');
    expect(hasTrustedBrowserIdentity(oldScope)).toBe(false);

    finishAuthAttempt(attempt);

    const oldUserRerender = createBrowserIdentityScope({
      userId: 'old-user',
      provider: 'local',
      authAttempt: captureAuthAttempt(),
      publishedAuthIdentity: null,
      leafSessionSnapshot: '',
    });
    expect(hasTrustedBrowserIdentity(oldUserRerender)).toBe(false);
    expect(isBrowserIdentityCurrent(oldScope)).toBe(false);
  });

  it('rejects an old render after a new same-account session publishes before React commits', () => {
    const previousAttempt = beginAuthAttempt('login');
    finishAuthAttempt(previousAttempt);
    const previousIdentity = publishAuthIdentity(previousAttempt, 'same-user', 'local');
    const oldRender = createBrowserIdentityScope({
      userId: 'same-user',
      provider: 'local',
      authAttempt: previousAttempt,
      publishedAuthIdentity: previousIdentity,
      leafSessionSnapshot: '',
    });

    const nextAttempt = beginAuthAttempt('login');
    finishAuthAttempt(nextAttempt);
    publishAuthIdentity(nextAttempt, 'same-user', 'local');

    expect(isBrowserIdentityCurrent(oldRender)).toBe(false);
    const staleRenderedIdentity = createBrowserIdentityScope({
      userId: 'same-user',
      provider: 'local',
      authAttempt: nextAttempt,
      publishedAuthIdentity: null,
      leafSessionSnapshot: '',
    });
    expect(hasTrustedBrowserIdentity(staleRenderedIdentity)).toBe(false);
  });

  it('changes the scope key when the same attempt republishes an identity after retirement', () => {
    const attempt = beginAuthAttempt('login');
    finishAuthAttempt(attempt);
    const previousIdentity = publishAuthIdentity(attempt, 'same-user', 'local');
    const previousScope = createBrowserIdentityScope({
      userId: 'same-user',
      provider: 'local',
      authAttempt: attempt,
      publishedAuthIdentity: previousIdentity,
      leafSessionSnapshot: '',
    });

    expect(retirePublishedAuthIdentity(attempt)).toBe(true);
    const nextIdentity = publishAuthIdentity(attempt, 'same-user', 'local');
    const nextScope = createBrowserIdentityScope({
      userId: 'same-user',
      provider: 'local',
      authAttempt: attempt,
      publishedAuthIdentity: nextIdentity,
      leafSessionSnapshot: '',
    });

    expect(previousIdentity).not.toBeNull();
    expect(nextIdentity).not.toBeNull();
    expect(nextIdentity!.revision).toBeGreaterThan(previousIdentity!.revision);
    expect(nextScope.key).not.toBe(previousScope.key);
    expect(isBrowserIdentityCurrent(previousScope)).toBe(false);
    expect(isBrowserIdentityCurrent(nextScope)).toBe(true);
  });

  it('changes the key and retires the previous scope when the active Leaf lifetime ends', () => {
    const attempt = beginAuthAttempt('login');
    beginLeafSession('user-1', attempt);
    finishAuthAttempt(attempt);
    publishAuthIdentity(attempt, 'user-1', 'leaf');
    const { result } = renderHook(() => useBrowserIdentityScope('user-1', 'leaf'));
    const previousScope = result.current;

    expect(isBrowserIdentityCurrent(previousScope)).toBe(true);
    act(() => lockActiveLeafSession());

    expect(result.current.key).not.toBe(previousScope.key);
    expect(isBrowserIdentityCurrent(previousScope)).toBe(false);
    expect(isBrowserIdentityCurrent(result.current)).toBe(false);
  });

  it('does not trust status without a user id and provider', () => {
    const { result } = renderHook(() => useBrowserIdentityScope());

    expect(hasTrustedBrowserIdentity(result.current)).toBe(false);
  });
});
