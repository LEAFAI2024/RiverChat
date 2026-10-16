import { AxiosError, AxiosHeaders } from 'axios';
import {
  isTransientAuthError,
  beginAuthAttempt,
  canRefreshAuthContext,
  captureAuthAttempt,
  finishAuthAttempt,
  isAuthAttemptCurrent,
  publishAuthToken,
} from '../src/auth-lifetime';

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
