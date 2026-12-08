/**
 * @jest-environment jsdom
 */
import axios, { AxiosHeaders } from 'axios';
import {
  beginAuthAttempt,
  captureAuthAttempt,
  capturePublishedAuthIdentity,
  finishAuthAttempt,
  publishAuthIdentity,
} from './auth-lifetime';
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
  let redirectEvents: CustomEvent<{ href: string; attempt: number; inDocument: boolean }>[];

  const captureRedirectEvent = (event: Event) => {
    redirectEvents.push(
      event as CustomEvent<{ href: string; attempt: number; inDocument: boolean }>,
    );
  };

  beforeEach(() => {
    const attempt = beginAuthAttempt('login');
    finishAuthAttempt(attempt);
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
    const attempt = captureAuthAttempt();
    expect(publishAuthIdentity(attempt, 'user-1', 'local')).not.toBeNull();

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
    expect(redirectEvents[0].detail.attempt).toBe(attempt);
    expect(capturePublishedAuthIdentity()).toBeNull();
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

  it('refreshes app authentication on Browser 401 and retries the original request once', async () => {
    expect(publishAuthIdentity(captureAuthAttempt(), 'synthetic-user', 'local')).not.toBeNull();
    setTokenHeader('expired-app-token');
    const calls: string[] = [];
    let browserAttempts = 0;
    axios.defaults.adapter = jest.fn((config) => {
      calls.push(config.url ?? '');
      if (config.url?.includes('/api/auth/refresh')) {
        return Promise.resolve({
          data: { token: 'renewed-app-token' },
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          config,
        });
      }
      browserAttempts += 1;
      if (browserAttempts === 1) {
        return Promise.reject({
          response: { status: 401, data: { message: 'Unauthorized' } },
          config,
        });
      }
      return Promise.resolve({
        data: { runId: 'browser-run-1' },
        status: 201,
        statusText: 'Created',
        headers: new AxiosHeaders(),
        config,
      });
    }) as typeof axios.defaults.adapter;

    await expect(
      axios.post('/api/agents/chat/browser/run', { conversationId: 'chat-1' }),
    ).resolves.toMatchObject({
      data: { runId: 'browser-run-1' },
    });

    expect(calls).toEqual([
      '/api/agents/chat/browser/run',
      '/api/auth/refresh',
      '/api/agents/chat/browser/run',
    ]);
    expect(browserAttempts).toBe(2);
    expect(getTokenHeader()).toBe('Bearer renewed-app-token');
    expect(redirectEvents).toHaveLength(0);
  });

  it('shares one refresh across concurrent Browser 401 responses', async () => {
    expect(publishAuthIdentity(captureAuthAttempt(), 'synthetic-user', 'local')).not.toBeNull();
    setTokenHeader('expired-app-token');
    let refreshCount = 0;
    let browserCount = 0;
    axios.defaults.adapter = jest.fn((config) => {
      if (config.url?.includes('/api/auth/refresh')) {
        refreshCount += 1;
        return new Promise((resolve) => {
          setTimeout(
            () =>
              resolve({
                data: { token: 'renewed-app-token' },
                status: 200,
                statusText: 'OK',
                headers: new AxiosHeaders(),
                config,
              }),
            5,
          );
        });
      }
      browserCount += 1;
      if (config.headers?.get('Authorization') !== 'Bearer renewed-app-token') {
        return Promise.reject({
          response: { status: 401, data: { message: 'Unauthorized' } },
          config,
        });
      }
      return Promise.resolve({
        data: { ok: true },
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        config,
      });
    }) as typeof axios.defaults.adapter;

    await expect(
      Promise.all([
        axios.post('/api/agents/chat/browser/run', { conversationId: 'chat-1' }),
        axios.post('/api/agents/chat/browser/run', { conversationId: 'chat-2' }),
      ]),
    ).resolves.toHaveLength(2);

    expect(refreshCount).toBe(1);
    expect(browserCount).toBe(4);
    expect(redirectEvents).toHaveLength(0);
  });

  it('uses the shared proactive refresh for an expiring Browser request token', async () => {
    expect(publishAuthIdentity(captureAuthAttempt(), 'synthetic-user', 'local')).not.toBeNull();
    const token = `header.${window.btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 60 }))}.signature`;
    setTokenHeader(token);
    const calls: string[] = [];
    axios.defaults.adapter = jest.fn((config) => {
      calls.push(config.url ?? '');
      if (config.url?.includes('/api/auth/refresh')) {
        return Promise.resolve({
          data: { token: 'renewed-app-token' },
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          config,
        });
      }
      return Promise.resolve({
        data: { runId: 'browser-run-1' },
        status: 201,
        statusText: 'Created',
        headers: new AxiosHeaders(),
        config,
      });
    }) as typeof axios.defaults.adapter;

    await expect(axios.post('/api/agents/chat/browser/run')).resolves.toMatchObject({
      data: { runId: 'browser-run-1' },
    });

    expect(calls).toEqual(['/api/auth/refresh', '/api/agents/chat/browser/run']);
    expect(getTokenHeader()).toBe('Bearer renewed-app-token');
  });

  it.each([
    ['/api/agents/chat/browser/run/run-1/navigate', 403],
    ['/api/agents/chat/browser/run/run-1/navigate', 404],
    ['/api/agents/chat/browser/run/run-1/navigate', 409],
    ['/api/agents/chat/browser/run/run-1/navigate', 410],
    ['/api/agents/chat/browser/run/run-1/navigate', 503],
    ['/api/agents/chat/browser/passwords/credential-1', 403],
    ['/api/agents/chat/browser-viewer?conversationId=conversation-1', 503],
  ])('keeps Browser operation failure local for %s status %i', async (url, status) => {
    setTokenHeader('valid-app-token');
    const calls: string[] = [];
    axios.defaults.adapter = jest.fn((config) => {
      calls.push(config.url ?? '');
      return Promise.reject({
        response: { status, data: { code: 'BROWSER_OPERATION_FAILED' } },
        config,
      });
    }) as typeof axios.defaults.adapter;

    await expect(axios.get(url)).rejects.toMatchObject({ response: { status } });
    expect(calls).toEqual([url]);
    expect(redirectEvents).toHaveLength(0);
    expect(getTokenHeader()).toBe('Bearer valid-app-token');
    expect(readTwoFactorSetupToken()).toBe('');
  });

  it('keeps a Browser request local when app-token refresh fails without an invalid-session code', async () => {
    setTokenHeader('expired-app-token');
    const refreshFailure = {
      response: { status: 503, data: { code: 'AUTH_REFRESH_UNAVAILABLE' } },
      config: { url: '/api/auth/refresh', method: 'post' },
    };
    const calls: string[] = [];
    axios.defaults.adapter = jest.fn((config) => {
      calls.push(config.url ?? '');
      if (config.url?.includes('/api/auth/refresh')) return Promise.reject(refreshFailure);
      return Promise.reject({
        response: { status: 401, data: { message: 'Unauthorized' } },
        config,
      });
    }) as typeof axios.defaults.adapter;

    await expect(axios.post('/api/agents/chat/browser/run')).rejects.toBe(refreshFailure);
    expect(calls).toEqual(['/api/agents/chat/browser/run', '/api/auth/refresh']);
    expect(redirectEvents).toHaveLength(0);
    expect(getTokenHeader()).toBe('Bearer expired-app-token');
  });

  it('uses the normal login flow for a Browser 401 when the refresh credential is invalid', async () => {
    setTokenHeader('expired-app-token');
    const refreshFailure = {
      response: { status: 401, data: { code: 'OPENID_SESSION_MISSING' } },
      config: { url: '/api/auth/refresh', method: 'post' },
    };
    axios.defaults.adapter = jest.fn((config) => {
      if (config.url?.includes('/api/auth/refresh')) return Promise.reject(refreshFailure);
      return Promise.reject({
        response: { status: 401, data: { message: 'Unauthorized' } },
        config,
      });
    }) as typeof axios.defaults.adapter;

    await expect(axios.post('/api/agents/chat/browser-viewer')).rejects.toBe(refreshFailure);
    expect(redirectEvents).toHaveLength(1);
    expect(redirectEvents[0].detail.href).toContain('/login');
  });

  it('preserves ordinary login recovery for a request to another origin', async () => {
    setTokenHeader('still-valid-access-token');
    const refreshFailure = {
      response: { status: 401, data: { code: 'OPENID_SESSION_MISSING' } },
      config: { url: '/api/auth/refresh', method: 'post' },
    };
    axios.defaults.adapter = jest.fn((config) => {
      if (config.url?.includes('/api/auth/refresh')) return Promise.reject(refreshFailure);
      return Promise.reject({ response: { status: 401, data: {} }, config });
    }) as typeof axios.defaults.adapter;
    await expect(axios.get('https://other.example/api/agents/chat/browser/run')).rejects.toBe(
      refreshFailure,
    );
    expect(redirectEvents).toHaveLength(1);
  });

  it('refreshes app authentication and retries a Browser fetch once after 401', async () => {
    expect(publishAuthIdentity(captureAuthAttempt(), 'synthetic-user', 'local')).not.toBeNull();
    setTokenHeader('expired-app-token');
    const unauthorized = { status: 401 } as Response;
    const success = { status: 200 } as Response;
    const previousFetch = globalThis.fetch;
    const fetchMock = jest.fn().mockResolvedValueOnce(unauthorized).mockResolvedValueOnce(success);
    const refreshCalls: string[] = [];
    axios.defaults.adapter = jest.fn((config) => {
      refreshCalls.push(config.url ?? '');
      return Promise.resolve({
        data: { token: 'renewed-app-token' },
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        config,
      });
    }) as typeof axios.defaults.adapter;
    globalThis.fetch = fetchMock as typeof fetch;
    try {
      await expect(request.authenticatedFetch('/api/agents/chat/browser/run')).resolves.toBe(
        success,
      );
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(refreshCalls).toEqual(['/api/auth/refresh']);
      expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('Authorization')).toBe(
        'Bearer renewed-app-token',
      );
      expect(redirectEvents).toHaveLength(0);
      expect(getTokenHeader()).toBe('Bearer renewed-app-token');
    } finally {
      globalThis.fetch = previousFetch;
    }
  });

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
