import { webcrypto } from 'node:crypto';
import { TextEncoder, TextDecoder } from 'node:util';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import type { AxiosRequestConfig } from 'axios';
import type { LeafContext } from 'librechat-data-provider';

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder, configurable: true });
Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder, configurable: true });

function deferred() {
  let resolve!: (value: LeafContext) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<LeafContext>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function spyContextRead(provider: typeof import('librechat-data-provider')) {
  return jest.spyOn(provider.request, 'get');
}

function context(accountId = 'A'): LeafContext {
  return {
    accountId,
    cacheKey: Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
    groups: [],
    room: null,
    cacheMaxAgeMs: 1000,
    servedAt: new Date().toISOString(),
    sessionExpiresAt: new Date(Date.now() + 60000).toISOString(),
  };
}

describe('required initial LEAF context deadline', () => {
  let session: typeof import('./session');
  let startup: typeof import('./startup');
  let cache: typeof import('./cache');
  let lifetime: typeof import('librechat-data-provider');
  let read: ReturnType<typeof spyContextRead>;

  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    jest.isolateModules(() => {
      session = jest.requireActual<typeof import('./session')>('./session');
      startup = jest.requireActual<typeof import('./startup')>('./startup');
      cache = jest.requireActual<typeof import('./cache')>('./cache');
      lifetime =
        jest.requireActual<typeof import('librechat-data-provider')>('librechat-data-provider');
      read = spyContextRead(lifetime);
    });
  });

  afterEach(() => {
    session.lockActiveLeafSession();
    jest.restoreAllMocks();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  function restore() {
    return startup.restoreLeafStartup(
      'A',
      'synthetic-token',
      session.captureLeafInitialization(),
      session.captureAuthAttempt(),
    );
  }

  test('never-settling HTTP read terminates at 10000ms as transient without granting access', async () => {
    const pending = deferred();
    read.mockReturnValue(pending.promise);
    const save = jest.spyOn(cache.leafCache, 'saveContext');
    let failure: Error | undefined;
    const result = restore().catch((error: Error) => {
      failure = error;
    });
    try {
      await jest.advanceTimersByTimeAsync(9999);
      expect(failure).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(failure).toMatchObject({ code: 'ECONNABORTED' });
      expect(lifetime.isTransientAuthError(failure)).toBe(true);
      expect(read.mock.calls[0][1]).toMatchObject({ timeout: 10000, signal: { aborted: true } });
      expect(session.getLeafSessionState()).toBe('uninitialized');
      expect(save).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      pending.resolve(context());
      await result;
    }
  });

  test.each(['success', 'canceled'] as const)(
    'late HTTP %s after deadline cannot save or activate; a new read can recover',
    async (completion) => {
      const pending = deferred();
      read.mockReturnValueOnce(pending.promise);
      const save = jest.spyOn(cache.leafCache, 'saveContext');
      let failure: Error | undefined;
      const result = restore().catch((error: Error) => {
        failure = error;
      });
      await jest.advanceTimersByTimeAsync(10000);
      if (completion === 'success') pending.resolve(context());
      else pending.reject(new AxiosError('Synthetic abort', 'ERR_CANCELED'));
      await result;
      expect(failure).toMatchObject({ code: 'ECONNABORTED' });
      expect(save).not.toHaveBeenCalled();
      expect(session.getLeafSessionState()).toBe('uninitialized');
      read.mockResolvedValueOnce(context());
      const snapshot = await restore();
      expect(snapshot.accountId).toBe('A');
      expect(save).toHaveBeenCalledTimes(1);
      expect(session.isLeafSessionCurrent(session.captureLeafSession('A'))).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  test('synchronous abort rejection at deadline is transient, not a session rejection', async () => {
    read.mockImplementation(
      (_url: string, options?: AxiosRequestConfig) =>
        new Promise<LeafContext>((_resolve, reject) => {
          options?.signal?.addEventListener?.('abort', () => {
            reject(new AxiosError('Synthetic adapter cancellation', 'ERR_CANCELED'));
          });
        }),
    );
    const result = restore().catch((error: Error) => error);
    await jest.advanceTimersByTimeAsync(10000);
    const failure = await result;
    expect(failure).toMatchObject({ code: 'ECONNABORTED' });
    expect(lifetime.isTransientAuthError(failure)).toBe(true);
    expect(session.getLeafSessionState()).toBe('uninitialized');
    expect(jest.getTimerCount()).toBe(0);
  });

  test.each(['success', '403', 'deadline'] as const)(
    'retired A %s cannot lock or publish over authenticated B',
    async (completion) => {
      const pending = deferred();
      read.mockReturnValueOnce(pending.promise);
      const save = jest.spyOn(cache.leafCache, 'saveContext');
      let failure: Error | undefined;
      const result = restore().catch((error: Error) => {
        failure = error;
      });
      const logout = session.beginAuthAttempt('logout');
      session.finishAuthAttempt(logout);
      const login = session.beginAuthAttempt('login');
      session.beginLeafSession('B', login);
      session.finishAuthAttempt(login);
      let publishedToken = '';
      expect(
        lifetime.publishAuthToken('synthetic-B-token', login, (token) => {
          publishedToken = token;
        }),
      ).toBe(true);
      try {
        if (completion === 'success') pending.resolve(context());
        else if (completion === '403') pending.reject(httpError(403));
        else await jest.advanceTimersByTimeAsync(10000);
        if (completion === 'deadline') {
          expect(failure).toMatchObject({ code: 'ECONNABORTED' });
          expect(jest.getTimerCount()).toBe(0);
        }
      } finally {
        pending.resolve(context());
      }
      await result;
      expect(save).not.toHaveBeenCalled();
      expect(session.isLeafSessionCurrent(session.captureLeafSession('B'))).toBe(true);
      expect(lifetime.canRefreshAuthContext()).toBe(true);
      expect(publishedToken).toBe('synthetic-B-token');
    },
  );

  test('success before deadline clears the timer and retains the verified account', async () => {
    read.mockResolvedValueOnce(context());
    expect((await restore()).accountId).toBe('A');
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(10000);
    expect(session.isLeafSessionCurrent(session.captureLeafSession('A'))).toBe(true);
  });

  test.each([401, 403])('actual HTTP %s remains a session rejection', async (status) => {
    read.mockRejectedValueOnce(httpError(status));
    await expect(restore()).rejects.toMatchObject({ response: { status } });
    expect(session.getLeafSessionState()).toBe('locked');
    expect(jest.getTimerCount()).toBe(0);
  });

  test.each(['mismatch', 'expired'] as const)(
    '%s context cannot authorize startup',
    async (kind) => {
      const source = context(kind === 'mismatch' ? 'B' : 'A');
      if (kind === 'expired') source.sessionExpiresAt = new Date(Date.now() - 1).toISOString();
      read.mockResolvedValueOnce(source);
      const save = jest.spyOn(cache.leafCache, 'saveContext');
      await expect(restore()).rejects.toThrow(
        kind === 'mismatch' ? 'LEAF_ACCOUNT_MISMATCH' : 'LEAF_SESSION_EXPIRED',
      );
      expect(save).not.toHaveBeenCalled();
      expect(session.getLeafSessionState()).toBe('locked');
    },
  );
});

function httpError(status: number) {
  const config = { headers: new AxiosHeaders() };
  return new axios.AxiosError('Synthetic authorization rejection', undefined, config, undefined, {
    status,
    statusText: 'Rejected',
    config,
    headers: {},
    data: {},
  });
}
