/** @jest-environment @happy-dom/jest-environment */
import axios, { AxiosError } from 'axios';
import { beginAuthAttempt, finishAuthAttempt, isTransientAuthError } from '../src/auth-lifetime';
import { setTokenHeader, getTokenHeader } from '../src/headers-helpers';
import { AUTH_REFRESH_CREDENTIAL_INVALID_CODE } from '../src/config';

const adapter = jest.fn();
let originalAdapter: typeof axios.defaults.adapter;
let request: typeof import('../src/request').default;
let savedLocation: Location;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
async function waitForRefresh(count = 1) {
  for (let index = 0; index < 30; index += 1) {
    if (
      adapter.mock.calls.filter(([config]) => config.url.includes('/api/auth/refresh')).length ===
      count
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('SYNTHETIC_REFRESH_NOT_REACHED');
}
function nearExpiryToken() {
  return `fixture.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 30 })).toString('base64url')}.fixture`;
}

function exclusiveLocks() {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
  const owners = new Map<
    string,
    { held: boolean; queue: { run: () => void; reject: (error: Error) => void }[] }
  >();
  let disposed = false;
  const lockRequest = jest.fn(
    <T>(
      name: string,
      optionsOrCallback: LockOptions | ((lock: Lock) => T | PromiseLike<T>),
      handler?: (lock: Lock) => T | PromiseLike<T>,
    ): Promise<T> => {
      const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : handler;
      if (!callback) throw new Error('SYNTHETIC_LOCK_CALLBACK_MISSING');
      if (disposed) return Promise.reject(new Error('SYNTHETIC_LOCK_DISPOSED'));
      const owner = owners.get(name) ?? { held: false, queue: [] };
      owners.set(name, owner);
      return new Promise<T>((resolve, reject) => {
        const run = () => {
          owner.held = true;
          Promise.resolve()
            .then(() => callback({ name, mode: 'exclusive' }))
            .then(
              (value) => {
                release();
                resolve(value);
              },
              (error: Error) => {
                release();
                reject(error);
              },
            );
        };
        const release = () => {
          owner.held = false;
          owner.queue.shift()?.run();
        };
        if (owner.held) owner.queue.push({ run, reject });
        else run();
      });
    },
  );
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: lockRequest },
  });
  return {
    request: lockRequest,
    isHeld: (name: string) => owners.get(name)?.held === true,
    queued: (name: string) => owners.get(name)?.queue.length ?? 0,
    dispose: () => {
      disposed = true;
      for (const owner of owners.values()) {
        for (const waiter of owner.queue.splice(0))
          waiter.reject(new Error('SYNTHETIC_LOCK_DISPOSED'));
      }
      if (descriptor) Object.defineProperty(navigator, 'locks', descriptor);
      else Reflect.deleteProperty(navigator, 'locks');
    },
  };
}

async function bounded<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('SYNTHETIC_OPERATION_DID_NOT_SETTLE')), 500);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
beforeAll(async () => {
  originalAdapter = axios.defaults.adapter;
  axios.defaults.adapter = adapter;
  request = (await import('../src/request')).default;
});
beforeEach(() => {
  adapter.mockReset();
  // Explicit ordinary local-auth fixture, not a reset during an in-flight test.
  finishAuthAttempt(beginAuthAttempt('login'));
  savedLocation = window.location;
});
afterEach(() => {
  setTokenHeader(undefined);
  jest.restoreAllMocks();
  window.localStorage.clear();
  delete (window as Window & { __librechatAuthRecovery?: unknown }).__librechatAuthRecovery;
  Object.defineProperty(window, 'location', {
    value: savedLocation,
    configurable: true,
    writable: true,
  });
});
afterAll(() => {
  axios.defaults.adapter = originalAdapter;
});

describe('actual request producer auth ownership, real axios with synthetic adapter only', () => {
  test('a lock that never grants access times out without revoking the session or starting HTTP', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
    let lockSignal: AbortSignal | undefined;
    const lock = jest.fn((_name: string, options: LockOptions) => {
      lockSignal = options.signal;
      return new Promise(() => {});
    });
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: lock } });
    setTokenHeader('synthetic-current-token');
    jest.useFakeTimers();
    try {
      const pending = request.refreshToken().catch((error: AxiosError) => error);
      jest.advanceTimersByTime(10_000);
      const error = await pending;
      expect(error).toBeInstanceOf(AxiosError);
      expect(isTransientAuthError(error)).toBe(true);
      expect(lockSignal?.aborted).toBe(true);
      expect(adapter).not.toHaveBeenCalled();
      expect(getTokenHeader()).toBe('Bearer synthetic-current-token');
    } finally {
      jest.useRealTimers();
      if (descriptor) Object.defineProperty(navigator, 'locks', descriptor);
      else Reflect.deleteProperty(navigator, 'locks');
    }
  });

  test('a hanging HTTP refresh is aborted at its deadline and remains a transport failure', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Reflect.deleteProperty(navigator, 'locks');
    const started = deferred<void>();
    adapter.mockImplementation(
      (config) =>
        new Promise((_resolve, reject) => {
          config.signal.addEventListener('abort', () =>
            reject(new AxiosError('Cancelled', 'ERR_CANCELED', config)),
          );
          started.resolve();
        }),
    );
    setTokenHeader('synthetic-current-token');
    jest.useFakeTimers();
    try {
      const pending = request.refreshToken().catch((error: AxiosError) => error);
      await started.promise;
      expect(adapter.mock.calls[0][0].timeout).toBe(10_000);
      jest.advanceTimersByTime(10_000);
      const error = await pending;
      expect(error).toBeInstanceOf(AxiosError);
      expect(isTransientAuthError(error)).toBe(true);
      expect(getTokenHeader()).toBe('Bearer synthetic-current-token');
    } finally {
      jest.useRealTimers();
      if (descriptor) Object.defineProperty(navigator, 'locks', descriptor);
    }
  });

  test('proactive refresh transport failure is surfaced without sending an expired-token request', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Reflect.deleteProperty(navigator, 'locks');
    const failure = new AxiosError('Synthetic refresh offline', 'ERR_NETWORK');
    adapter.mockRejectedValue(failure);
    setTokenHeader(nearExpiryToken());
    try {
      await expect(request.get('/api/convos')).rejects.toBe(failure);
      expect(adapter).toHaveBeenCalledTimes(1);
      expect(adapter.mock.calls[0][0].url).toContain('/api/auth/refresh');
    } finally {
      if (descriptor) Object.defineProperty(navigator, 'locks', descriptor);
    }
  });

  test('direct refresh 401 rejects and releases its exclusive cookie lock without nested refresh', async () => {
    const locks = exclusiveLocks();
    const lockName = 'librechat-auth-cookie-refresh';
    const redirects = jest.fn();
    window.addEventListener('authRedirectStarted', redirects);
    setTokenHeader('synthetic-current-token');
    const failure = new AxiosError('Synthetic refresh session rejection', 'ERR_BAD_REQUEST');
    adapter.mockImplementation((config) => {
      failure.config = config;
      failure.response = { data: {}, status: 401, statusText: 'Unauthorized', headers: {}, config };
      return Promise.reject(failure);
    });
    const pending = request.refreshToken();
    const settled = pending.catch((error: Error) => error);
    try {
      await expect(bounded(pending)).rejects.toBe(failure);
      expect(adapter).toHaveBeenCalledTimes(1);
      expect(locks.request).toHaveBeenCalledTimes(1);
      expect(locks.isHeld(lockName)).toBe(false);
      expect(locks.queued(lockName)).toBe(0);
      expect(redirects).not.toHaveBeenCalled();
      const follower = jest.fn(() => 'synthetic-follower');
      expect(await bounded(navigator.locks.request(lockName, follower))).toBe('synthetic-follower');
      expect(follower).toHaveBeenCalledTimes(1);
    } finally {
      beginAuthAttempt('logout');
      locks.dispose();
      await bounded(settled);
      window.removeEventListener('authRedirectStarted', redirects);
    }
  });

  test('a protected 401 refreshes once and retries the original request with the new token', async () => {
    const locks = exclusiveLocks();
    const tokenUpdates = jest.fn();
    window.addEventListener('tokenUpdated', tokenUpdates);
    setTokenHeader('synthetic-current-token');
    let protectedCalls = 0;
    adapter.mockImplementation((config) => {
      if (config.url.includes('/api/auth/refresh')) {
        return Promise.resolve({
          data: { token: 'synthetic-refreshed-token' },
          status: 200,
          headers: {},
          config,
        });
      }

      protectedCalls += 1;
      if (protectedCalls === 1) {
        return Promise.reject(
          new AxiosError('Synthetic protected GET 401', 'ERR_BAD_REQUEST', config, undefined, {
            data: {},
            status: 401,
            statusText: 'Unauthorized',
            headers: {},
            config,
          }),
        );
      }

      return Promise.resolve({ data: { loaded: true }, status: 200, headers: {}, config });
    });

    try {
      await expect(bounded(request.get('/api/user'))).resolves.toEqual({ loaded: true });
      expect(adapter.mock.calls.map(([config]) => config.url)).toEqual([
        '/api/user',
        expect.stringContaining('/api/auth/refresh'),
        '/api/user',
      ]);
      expect(adapter.mock.calls[2][0].headers.Authorization).toBe(
        'Bearer synthetic-refreshed-token',
      );
      expect(tokenUpdates).toHaveBeenCalledTimes(1);
      expect(locks.isHeld('librechat-auth-cookie-refresh')).toBe(false);
    } finally {
      locks.dispose();
      window.removeEventListener('tokenUpdated', tokenUpdates);
    }
  });

  test('a protected 401 redirects once when refresh credentials are invalid', async () => {
    const locks = exclusiveLocks();
    const redirects = jest.fn();
    window.addEventListener('authRedirectStarted', redirects);
    setTokenHeader('synthetic-current-token');
    const refreshFailure = new AxiosError('Synthetic refresh session rejection', 'ERR_BAD_REQUEST');
    adapter.mockImplementation((config) => {
      if (config.url.includes('/api/auth/refresh')) {
        refreshFailure.config = config;
        refreshFailure.response = {
          data: { code: AUTH_REFRESH_CREDENTIAL_INVALID_CODE },
          status: 401,
          statusText: 'Unauthorized',
          headers: {},
          config,
        };
        return Promise.reject(refreshFailure);
      }

      return Promise.reject(
        new AxiosError('Synthetic protected GET 401', 'ERR_BAD_REQUEST', config, undefined, {
          data: {},
          status: 401,
          statusText: 'Unauthorized',
          headers: {},
          config,
        }),
      );
    });

    try {
      const result = await bounded(request.get('/api/user').catch((error: Error) => error));
      expect(result).toBe(refreshFailure);
      expect(adapter.mock.calls.map(([config]) => config.url)).toEqual([
        '/api/user',
        expect.stringContaining('/api/auth/refresh'),
      ]);
      expect(redirects).toHaveBeenCalledTimes(1);
      expect(getTokenHeader()).toBe('Bearer synthetic-current-token');
      expect(locks.isHeld('librechat-auth-cookie-refresh')).toBe(false);
    } finally {
      locks.dispose();
      window.removeEventListener('authRedirectStarted', redirects);
    }
  });

  test.each([
    ['axios', '503'],
    ['axios', 'network'],
    ['fetch', '503'],
    ['fetch', 'network'],
  ] as const)(
    'protected %s GET 401 preserves the refresh %s error as transient without redirect',
    async (transport, outcome) => {
      const locks = exclusiveLocks();
      const redirects = jest.fn();
      window.addEventListener('authRedirectStarted', redirects);
      setTokenHeader('synthetic-current-token');
      const failure = new AxiosError(
        `Synthetic refresh ${outcome} failure`,
        outcome === 'network' ? 'ERR_NETWORK' : 'ERR_BAD_RESPONSE',
      );
      adapter.mockImplementation((config) => {
        if (config.url.includes('/api/auth/refresh')) {
          failure.config = config;
          if (outcome === '503')
            failure.response = {
              data: {},
              status: 503,
              statusText: 'Service Unavailable',
              headers: {},
              config,
            };
          return Promise.reject(failure);
        }
        return Promise.reject(
          new AxiosError('Synthetic protected GET 401', 'ERR_BAD_REQUEST', config, undefined, {
            data: {},
            status: 401,
            statusText: 'Unauthorized',
            headers: {},
            config,
          }),
        );
      });
      const fetchSpy =
        transport === 'fetch'
          ? jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 401 }))
          : undefined;
      try {
        const pending =
          transport === 'fetch'
            ? request.authenticatedFetch('/api/user')
            : request.get('/api/user');
        const error = await bounded(pending.catch((caught: Error) => caught));
        expect(error).toBe(failure);
        expect(isTransientAuthError(error)).toBe(true);
        expect(redirects).not.toHaveBeenCalled();
        expect(adapter.mock.calls.map(([config]) => config.url)).toEqual(
          transport === 'fetch' ? ['/api/auth/refresh'] : ['/api/user', '/api/auth/refresh'],
        );
        if (fetchSpy) {
          expect(fetchSpy).toHaveBeenCalledTimes(1);
          expect(fetchSpy).toHaveBeenCalledWith(
            '/api/user',
            expect.objectContaining({ headers: expect.any(Headers) }),
          );
          expect(new Headers(fetchSpy.mock.calls[0][1]?.headers).get('Authorization')).toBe(
            'Bearer synthetic-current-token',
          );
        }
        expect(getTokenHeader()).toBe('Bearer synthetic-current-token');
        expect(locks.isHeld('librechat-auth-cookie-refresh')).toBe(false);
      } finally {
        locks.dispose();
        window.removeEventListener('authRedirectStarted', redirects);
      }
    },
  );

  test.each(['axios', 'fetch'] as const)(
    'protected %s GET 401 does not redirect when refresh fails with a non-auth 400',
    async (transport) => {
      const locks = exclusiveLocks();
      const redirects = jest.fn();
      window.addEventListener('authRedirectStarted', redirects);
      setTokenHeader('synthetic-current-token');
      const refreshFailure = new AxiosError(
        'Synthetic refresh validation failure',
        'ERR_BAD_REQUEST',
      );
      adapter.mockImplementation((config) => {
        if (config.url.includes('/api/auth/refresh')) {
          refreshFailure.config = config;
          refreshFailure.response = {
            data: {},
            status: 400,
            statusText: 'Bad Request',
            headers: {},
            config,
          };
          return Promise.reject(refreshFailure);
        }
        return Promise.reject(
          new AxiosError('Synthetic protected GET 401', 'ERR_BAD_REQUEST', config, undefined, {
            data: {},
            status: 401,
            statusText: 'Unauthorized',
            headers: {},
            config,
          }),
        );
      });
      const fetchSpy =
        transport === 'fetch'
          ? jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 401 }))
          : undefined;

      try {
        const pending =
          transport === 'fetch'
            ? request.authenticatedFetch('/api/user')
            : request.get('/api/user');
        const result = await bounded(pending.catch((error: unknown) => error));

        expect(result).toBe(refreshFailure);
        expect(redirects).not.toHaveBeenCalled();
        expect(getTokenHeader()).toBe('Bearer synthetic-current-token');
        expect(locks.isHeld('librechat-auth-cookie-refresh')).toBe(false);
        if (fetchSpy) expect(fetchSpy).toHaveBeenCalledTimes(1);
      } finally {
        locks.dispose();
        window.removeEventListener('authRedirectStarted', redirects);
      }
    },
  );

  test.each(['logout', 'new-login'] as const)(
    'refresh queued behind another tab is retired before HTTP send after %s',
    async (transition) => {
      const locks = exclusiveLocks();
      const lockName = 'librechat-auth-cookie-refresh';
      const blocker = deferred<void>();
      const holder = navigator.locks.request(lockName, () => blocker.promise);
      const tokens = jest.fn();
      const redirects = jest.fn();
      window.addEventListener('tokenUpdated', tokens);
      window.addEventListener('authRedirectStarted', redirects);
      setTokenHeader('synthetic-old-session');
      adapter.mockImplementation((config) =>
        Promise.resolve({
          data: { token: 'synthetic-unexpected-token' },
          status: 200,
          headers: {},
          config,
        }),
      );
      const pending = request.refreshToken();
      const settled = pending.catch((error: Error) => error);
      try {
        expect(locks.isHeld(lockName)).toBe(true);
        expect(locks.queued(lockName)).toBe(1);
        expect(adapter).not.toHaveBeenCalled();
        const attempt = beginAuthAttempt(transition === 'logout' ? 'logout' : 'login');
        if (transition === 'new-login') {
          finishAuthAttempt(attempt);
          setTokenHeader('synthetic-new-session');
        } else setTokenHeader(undefined);
        const header = getTokenHeader();
        blocker.resolve();
        await bounded(holder);
        await expect(bounded(pending)).rejects.toThrow('AUTH_LIFETIME_RETIRED');
        expect(adapter).not.toHaveBeenCalled();
        expect(getTokenHeader()).toBe(header);
        expect(tokens).not.toHaveBeenCalled();
        expect(redirects).not.toHaveBeenCalled();
        expect(locks.isHeld(lockName)).toBe(false);
        expect(locks.queued(lockName)).toBe(0);
      } finally {
        beginAuthAttempt('logout');
        blocker.resolve();
        locks.dispose();
        await bounded(holder);
        await bounded(settled);
        window.removeEventListener('tokenUpdated', tokens);
        window.removeEventListener('authRedirectStarted', redirects);
      }
    },
  );

  test('native refresh participates in the browser cross-tab cookie lock', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'locks');
    const lock = jest.fn((_name: string, _options: LockOptions, send: () => Promise<object>) =>
      send(),
    );
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: lock } });
    adapter.mockImplementation((config) =>
      Promise.resolve({ data: { token: 'synthetic-token' }, status: 200, headers: {}, config }),
    );
    try {
      expect(await request.refreshToken()).toEqual({ token: 'synthetic-token' });
      expect(lock).toHaveBeenCalledWith(
        'librechat-auth-cookie-refresh',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
        expect.any(Function),
      );
    } finally {
      if (descriptor) Object.defineProperty(navigator, 'locks', descriptor);
      else Reflect.deleteProperty(navigator, 'locks');
    }
  });
  test.each(['success', 'failure'] as const)(
    'retired authenticated-fetch recovery %s cannot retry or redirect',
    async (outcome) => {
      const refresh = deferred<string>();
      const response = { status: 401 } as Response;
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(response);
      const redirects = jest.fn();
      window.addEventListener('authRedirectStarted', redirects);
      setTokenHeader('synthetic-current-token');
      adapter.mockImplementation((config) =>
        refresh.promise.then((token) => ({ data: { token }, status: 200, headers: {}, config })),
      );
      try {
        const pending = request.authenticatedFetch('/api/files');
        await waitForRefresh();
        beginAuthAttempt('logout');
        setTokenHeader(undefined);
        if (outcome === 'success') refresh.resolve('synthetic-retired-token');
        else refresh.reject(new Error('Synthetic retired fetch recovery'));
        expect(await pending).toBe(response);
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(getTokenHeader()).toBeUndefined();
        expect(redirects).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener('authRedirectStarted', redirects);
      }
    },
  );
  test.each(['logout', 'new-login'] as const)(
    'retired 401 refresh after %s cannot set global/request headers, emit token or redirect',
    async (transition) => {
      const refresh = deferred<string>();
      const tokens = jest.fn();
      const redirects = jest.fn();
      window.addEventListener('tokenUpdated', tokens);
      window.addEventListener('authRedirectStarted', redirects);
      setTokenHeader('synthetic-old-session');
      adapter.mockImplementation((config) =>
        config.url.includes('/api/auth/refresh')
          ? refresh.promise.then((token) => ({ data: { token }, status: 200, headers: {}, config }))
          : Promise.reject({ response: { status: 401 }, config }),
      );
      try {
        const pending = axios.get('/api/messages').catch((error: unknown) => error);
        await waitForRefresh();
        const attempt = beginAuthAttempt(transition === 'logout' ? 'logout' : 'login');
        if (transition === 'new-login') {
          finishAuthAttempt(attempt);
          setTokenHeader('synthetic-new-session');
        } else setTokenHeader(undefined);
        const header = getTokenHeader();
        refresh.resolve('synthetic-retired-refresh');
        await pending;
        expect(getTokenHeader()).toBe(header);
        expect(tokens).not.toHaveBeenCalled();
        expect(redirects).not.toHaveBeenCalled();
        expect(
          adapter.mock.calls.filter(([config]) => config.url === '/api/messages'),
        ).toHaveLength(1);
      } finally {
        window.removeEventListener('tokenUpdated', tokens);
        window.removeEventListener('authRedirectStarted', redirects);
      }
    },
  );
  test('retired refresh failure cannot initiate a login redirect for the newer account', async () => {
    const refresh = deferred<string>();
    const redirects = jest.fn();
    window.addEventListener('authRedirectStarted', redirects);
    setTokenHeader('synthetic-old-session');
    adapter.mockImplementation((config) =>
      config.url.includes('/api/auth/refresh')
        ? refresh.promise.then((token) => ({ data: { token }, status: 200, headers: {}, config }))
        : Promise.reject({ response: { status: 401 }, config }),
    );
    try {
      const pending = axios.get('/api/messages').catch((error: unknown) => error);
      await waitForRefresh();
      finishAuthAttempt(beginAuthAttempt('login'));
      setTokenHeader('synthetic-new-session');
      refresh.reject(new Error('Synthetic retired producer failure'));
      await pending;
      expect(getTokenHeader()).toBe('Bearer synthetic-new-session');
      expect(redirects).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('authRedirectStarted', redirects);
    }
  });
  test.each(['axios', 'fetch'] as const)(
    'retired proactive %s refresh cannot send a request with its returned credential',
    async (transport) => {
      const refresh = deferred<string>();
      setTokenHeader(nearExpiryToken());
      adapter.mockImplementation((config) =>
        config.url.includes('/api/auth/refresh')
          ? refresh.promise.then((token) => ({ data: { token }, status: 200, headers: {}, config }))
          : Promise.resolve({ data: {}, status: 200, headers: {}, config }),
      );
      const fetchSpy = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue({ status: 200 } as Response);
      const pending = (
        transport === 'axios'
          ? axios.get('/api/messages')
          : request.authenticatedFetch('/api/messages')
      ).catch((error: Error) => error);
      await waitForRefresh();
      beginAuthAttempt('logout');
      setTokenHeader(undefined);
      refresh.resolve('synthetic-retired-preflight');
      expect(await pending).toEqual(new Error('AUTH_LIFETIME_RETIRED'));
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(adapter.mock.calls.filter(([config]) => config.url === '/api/messages')).toHaveLength(
        0,
      );
      expect(getTokenHeader()).toBeUndefined();
    },
  );
  test('an older recovery finally cannot clear or coalesce the newer account recovery', async () => {
    const old = deferred<string>();
    const fresh = deferred<string>();
    let calls = 0;
    adapter.mockImplementation((config) => {
      if (config.url.includes('/api/auth/refresh')) {
        const response = calls++ === 0 ? old : fresh;
        return response.promise.then((token) => ({
          data: { token },
          status: 200,
          headers: {},
          config,
        }));
      }
      return Promise.resolve({ data: {}, status: 200, headers: {}, config });
    });
    setTokenHeader(nearExpiryToken());
    const first = axios.get('/api/old').catch((error: Error) => error);
    await waitForRefresh();
    finishAuthAttempt(beginAuthAttempt('login'));
    setTokenHeader(nearExpiryToken());
    const second = axios.get('/api/new');
    await waitForRefresh(2);
    const owner = window as Window & {
      __librechatAuthRecovery?: { refreshPromise: Promise<unknown> | null };
    };
    const newPromise = owner.__librechatAuthRecovery!.refreshPromise;
    old.resolve('synthetic-retired-token');
    await first;
    expect(owner.__librechatAuthRecovery!.refreshPromise).toBe(newPromise);
    fresh.resolve('synthetic-current-token');
    await second;
    expect(getTokenHeader()).toBe('Bearer synthetic-current-token');
    expect(adapter.mock.calls.filter(([config]) => config.url === '/api/new')).toHaveLength(1);
  });

  test('source reevaluation ejects its previous interceptor pair and retains exactly one active pair', async () => {
    type InterceptorOwner = { request: number; response: number };
    const owner = window as Window & { __librechatAuthInterceptors?: InterceptorOwner };
    const requestManager = axios.interceptors.request as typeof axios.interceptors.request & {
      handlers: (object | null)[];
    };
    const responseManager = axios.interceptors.response as typeof axios.interceptors.response & {
      handlers: (object | null)[];
    };
    const activeCounts = () => ({
      request: requestManager.handlers.filter((handler) => handler !== null).length,
      response: responseManager.handlers.filter((handler) => handler !== null).length,
    });
    const ejectRequest = jest.spyOn(requestManager, 'eject');
    const ejectResponse = jest.spyOn(responseManager, 'eject');
    expect(activeCounts()).toEqual({ request: 1, response: 1 });
    expect(owner.__librechatAuthInterceptors).toEqual({
      request: expect.any(Number),
      response: expect.any(Number),
    });

    // HMR reevaluates request.ts while retaining the application's real Axios singleton.
    jest.doMock('axios', () => axios);
    try {
      for (let evaluation = 0; evaluation < 2; evaluation += 1) {
        const previous = owner.__librechatAuthInterceptors!;
        jest.isolateModules(() => {
          request = jest.requireActual<typeof import('../src/request')>('../src/request').default;
        });
        expect(ejectRequest).toHaveBeenCalledTimes(evaluation + 1);
        expect(ejectResponse).toHaveBeenCalledTimes(evaluation + 1);
        expect(ejectRequest).toHaveBeenLastCalledWith(previous.request);
        expect(ejectResponse).toHaveBeenLastCalledWith(previous.response);
        expect(requestManager.handlers[previous.request]).toBeNull();
        expect(responseManager.handlers[previous.response]).toBeNull();
        expect(activeCounts()).toEqual({ request: 1, response: 1 });
        const current = owner.__librechatAuthInterceptors!;
        expect(current.request).not.toBe(previous.request);
        expect(current.response).not.toBe(previous.response);
        expect(requestManager.handlers[current.request]).not.toBeNull();
        expect(responseManager.handlers[current.response]).not.toBeNull();
      }
      adapter.mockImplementation((config) =>
        Promise.resolve({
          data: { receipt: 'synthetic-current-owner' },
          status: 200,
          headers: {},
          config,
        }),
      );
      expect(await bounded(request.get('/api/synthetic-hmr-resource'))).toEqual({
        receipt: 'synthetic-current-owner',
      });
      expect(adapter).toHaveBeenCalledTimes(1);
      expect(activeCounts()).toEqual({ request: 1, response: 1 });
    } finally {
      jest.dontMock('axios');
    }
  });
});
