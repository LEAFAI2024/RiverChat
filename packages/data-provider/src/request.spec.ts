/**
 * @jest-environment jsdom
 */
import axios, { AxiosHeaders } from 'axios';
import { readTwoFactorSetupToken, clearTwoFactorSetupToken } from './twoFactor';
import { getTokenHeader, setTokenHeader } from './headers-helpers';
import { TWO_FACTOR_ENROLLMENT_REQUIRED_CODE } from './config';
import request from './request';

interface AuthRecoveryWindow extends Window {
  __librechatAuthRecovery?: unknown;
}

const enrollmentBody = {
  code: TWO_FACTOR_ENROLLMENT_REQUIRED_CODE,
  twoFAPending: true,
  twoFASetupRequired: true,
  tempToken: 'setup-token',
};

const blockStorage = () =>
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('storage blocked');
  });

describe('two-factor enrollment responses outside the interceptors', () => {
  let pushState: jest.SpyInstance;
  let originalAdapter: typeof axios.defaults.adapter;
  let redirectEvents: CustomEvent<{ href: string; inDocument: boolean }>[];

  const captureRedirectEvent = (event: Event) => {
    redirectEvents.push(event as CustomEvent<{ href: string; inDocument: boolean }>);
  };

  beforeEach(() => {
    originalAdapter = axios.defaults.adapter;
    window.localStorage.clear();
    window.sessionStorage.clear();
    clearTwoFactorSetupToken();
    setTokenHeader(undefined);
    delete (window as AuthRecoveryWindow).__librechatAuthRecovery;
    window.history.pushState(null, '', '/c/new');
    pushState = jest.spyOn(window.history, 'pushState');
    redirectEvents = [];
    window.addEventListener('authRedirectStarted', captureRedirectEvent);
  });

  afterEach(() => {
    window.removeEventListener('authRedirectStarted', captureRedirectEvent);
    axios.defaults.adapter = originalAdapter;
    jest.restoreAllMocks();
  });

  const runProtectedRequestWithRefreshFailure = async (refreshFailure: unknown) => {
    setTokenHeader('still-valid-access-token');
    axios.defaults.adapter = jest.fn((config) => {
      if (config.url?.includes('/api/auth/refresh')) {
        return Promise.reject(refreshFailure);
      }

      return Promise.reject({ response: { status: 401, data: {} }, config });
    }) as typeof axios.defaults.adapter;

    try {
      await axios.get('/api/private');
      throw new Error('Expected the protected request to fail');
    } catch (error) {
      return error;
    }
  };

  it('redirects to login only for the refresh endpoint stable stale-session code', async () => {
    const refreshFailure = {
      response: {
        status: 401,
        data: { code: 'OPENID_SESSION_MISSING' },
      },
      config: { url: '/api/auth/refresh', method: 'post' },
    };

    const error = await runProtectedRequestWithRefreshFailure(refreshFailure);

    expect(error).toBe(refreshFailure);
    expect(redirectEvents).toHaveLength(1);
    expect(redirectEvents[0].detail.href).toContain('/login');
  });

  it.each([401, 403])(
    'preserves an unclassified refresh %i without redirecting or clearing the bearer',
    async (status) => {
      const refreshFailure = {
        response: {
          status,
          data: { message: 'Refresh request failed' },
        },
        config: { url: '/api/auth/refresh', method: 'post' },
      };

      const error = await runProtectedRequestWithRefreshFailure(refreshFailure);

      expect(error).toBe(refreshFailure);
      expect(redirectEvents).toHaveLength(0);
      expect(getTokenHeader()).toBe('Bearer still-valid-access-token');
    },
  );

  it('opens setup from a parsed enrollment body', () => {
    expect(request.redirectIfTwoFactorSetupPayload(enrollmentBody)).toBe(true);
    expect(readTwoFactorSetupToken()).toBe('setup-token');
  });

  /** Stream transports hand over the raw body, so the helper has to parse it itself. */
  it('opens setup from an enrollment body that arrives as text', () => {
    expect(request.redirectIfTwoFactorSetupPayload(JSON.stringify(enrollmentBody))).toBe(true);
    expect(readTwoFactorSetupToken()).toBe('setup-token');
  });

  it('ignores a 403 body that is not an enrollment response', () => {
    expect(request.redirectIfTwoFactorSetupPayload({ message: 'Forbidden' })).toBe(false);
    expect(readTwoFactorSetupToken()).toBe('');
    expect(pushState).not.toHaveBeenCalled();
  });

  it('ignores a body that is not JSON at all', () => {
    expect(request.redirectIfTwoFactorSetupPayload('<html>gateway</html>')).toBe(false);
    expect(readTwoFactorSetupToken()).toBe('');
    expect(pushState).not.toHaveBeenCalled();
  });

  it('preserves caller correlation headers on JSON POST requests', async () => {
    const post = jest.spyOn(axios, 'post').mockResolvedValue({
      data: { accepted: true },
      status: 200,
      statusText: 'OK',
      headers: {},
      config: { headers: new AxiosHeaders() },
    });

    await request.post(
      '/api/convos/voice-bootstrap',
      { endpoint: 'openAI' },
      {
        headers: { 'X-Request-ID': 'request-id-for-test' },
      },
    );

    expect(post).toHaveBeenCalledTimes(1);
    const config = post.mock.calls[0][2];
    expect(config?.headers?.['X-Request-ID']).toBe('request-id-for-test');
    expect(config?.headers?.['Content-Type']).toBe('application/json');
  });

  it('ignores an enrollment body with no usable token', () => {
    expect(request.redirectIfTwoFactorSetupPayload({ ...enrollmentBody, tempToken: '   ' })).toBe(
      false,
    );
    expect(pushState).not.toHaveBeenCalled();
  });

  /**
   * Session storage outlives the document, so the redirect may replace it and clear the app state
   * along the way. Routing in place here would leave that stale state behind.
   */
  it('replaces the document when the token reached durable storage', () => {
    request.redirectIfTwoFactorSetupPayload(enrollmentBody);

    expect(window.sessionStorage.getItem('two_factor_setup_token')).toBe('setup-token');
    expect(pushState).not.toHaveBeenCalled();
    expect(redirectEvents).toHaveLength(1);
    expect(redirectEvents[0].detail.inDocument).toBe(false);
  });

  /**
   * With storage blocked the in-memory mirror is the only copy, and replacing the document would
   * destroy it, stranding the setup screen on its expired state with no way back.
   */
  it('keeps the document when only the in-memory mirror holds the token', () => {
    const setItem = blockStorage();

    expect(request.redirectIfTwoFactorSetupPayload(enrollmentBody)).toBe(true);

    setItem.mockRestore();
    expect(pushState).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/login/2fa/setup');
    expect(readTwoFactorSetupToken()).toBe('setup-token');
  });

  /**
   * The surviving document keeps the app mounted, so the hand-off has to say so: the session it
   * redirects away from is still live and nothing else would tell the app to let it go.
   */
  it('reports the surviving document to the app before routing in place', () => {
    const setItem = blockStorage();

    request.redirectIfTwoFactorSetupPayload(enrollmentBody);

    setItem.mockRestore();
    expect(redirectEvents).toHaveLength(1);
    expect(redirectEvents[0].detail.inDocument).toBe(true);
    expect(redirectEvents[0].detail.href).toContain('/login/2fa/setup');
  });

  it('redirects once while a redirect is already under way', () => {
    const setItem = blockStorage();

    request.redirectIfTwoFactorSetupPayload(enrollmentBody);
    request.redirectIfTwoFactorSetupPayload(enrollmentBody);

    setItem.mockRestore();
    expect(pushState).toHaveBeenCalledTimes(1);
  });

  /**
   * Another tab writes the shared navigation marker first. This tab holds its own setup token and
   * drops its own bearer, so it has to navigate too: without a bearer its 401s skip recovery.
   */
  it('still navigates when another tab already started a redirect', () => {
    window.localStorage.setItem('librechat.auth.redirect.startedAt', String(Date.now()));
    setTokenHeader('retired-bearer');

    expect(request.redirectIfTwoFactorSetupPayload(enrollmentBody)).toBe(true);

    expect(readTwoFactorSetupToken()).toBe('setup-token');
    expect(getTokenHeader()).toBeUndefined();
    expect(redirectEvents).toHaveLength(1);
  });
});
