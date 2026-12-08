import { act, cleanup, renderHook } from '@testing-library/react';
import { captureAuthAttempt, finishAuthAttempt, publishAuthToken } from 'librechat-data-provider';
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
  finishAuthAttempt(captureAuthAttempt());
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('Browser identity scope', () => {
  it('keeps the same key across a normal token refresh', () => {
    const publish = jest.fn();
    const { result, rerender } = renderHook(() => useBrowserIdentityScope('user-1', 'local'));
    const originalKey = result.current.key;

    expect(publishAuthToken('refreshed-token', captureAuthAttempt(), publish)).toBe(true);
    rerender();

    expect(publish).toHaveBeenCalledWith('refreshed-token', captureAuthAttempt());
    expect(result.current.key).toBe(originalKey);
  });

  it('retires a captured identity as soon as a login or logout intent begins', () => {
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

  it('records the finish-before-publish counterexample for an old non-Leaf user', () => {
    const oldScope = createBrowserIdentityScope({
      userId: 'old-user',
      provider: 'local',
      authAttempt: captureAuthAttempt(),
      leafSessionSnapshot: '',
    });
    const attempt = beginAuthAttempt('login');
    expect(hasTrustedBrowserIdentity(oldScope)).toBe(false);

    finishAuthAttempt(attempt);

    // AuthContext publishes the new user/token through its 50ms debounced owner after this point.
    // This characterizes the current gap; it does not assert the desired settled-identity contract.
    const oldUserRerender = createBrowserIdentityScope({
      userId: 'old-user',
      provider: 'local',
      authAttempt: captureAuthAttempt(),
      leafSessionSnapshot: '',
    });
    expect(hasTrustedBrowserIdentity(oldUserRerender)).toBe(true);
  });

  it('changes the key and retires the previous scope when the active Leaf lifetime ends', () => {
    const attempt = beginAuthAttempt('login');
    beginLeafSession('user-1', attempt);
    finishAuthAttempt(attempt);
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
