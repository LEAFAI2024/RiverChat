/** @jest-environment @happy-dom/jest-environment */
import axios from 'axios';
import type { AxiosAdapter, AxiosResponse } from 'axios';
import {
  request,
  beginAuthAttempt,
  captureAuthAttempt,
  finishAuthAttempt,
  getTokenHeader,
  setTokenHeader,
} from 'librechat-data-provider';
import * as sourceClock from '../src/auth-lifetime';

const compiled = process.env.LEAF_TEST_PROVIDER_ENTRY ? describe : describe.skip;
const adapter: jest.MockedFunction<AxiosAdapter> = jest.fn();
let originalAdapter: typeof axios.defaults.adapter;

function deferred() {
  let resolve!: (token: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function reachedRefresh(): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (adapter.mock.calls.some(([config]) => config.url?.includes('/api/auth/refresh'))) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('SYNTHETIC_COMPILED_REFRESH_NOT_REACHED');
}

compiled('exact compiled SDK request producer with real axios and synthetic HTTP adapter', () => {
  beforeAll(() => {
    if (require.resolve('librechat-data-provider') !== process.env.LEAF_TEST_PROVIDER_ENTRY) {
      throw new Error('COMPILED_PROVIDER_NOT_LOADED');
    }
    originalAdapter = axios.defaults.adapter;
    axios.defaults.adapter = adapter;
  });
  beforeEach(() => {
    adapter.mockReset();
    finishAuthAttempt(beginAuthAttempt('login'));
    setTokenHeader('synthetic-original-session');
  });
  afterEach(() => {
    setTokenHeader(undefined);
    finishAuthAttempt(beginAuthAttempt('logout'));
    localStorage.clear();
    delete (window as Window & { __librechatAuthRecovery?: unknown }).__librechatAuthRecovery;
  });
  afterAll(() => {
    axios.defaults.adapter = originalAdapter;
  });

  test('source and compiled public consumers observe the same browser auth generation', () => {
    const first = beginAuthAttempt('login');
    expect(sourceClock.captureAuthAttempt()).toBe(first);
    sourceClock.finishAuthAttempt(first);
    const retired = sourceClock.beginAuthAttempt('logout');
    expect(captureAuthAttempt()).toBe(retired);
  });

  test.each(['success', 'failure'] as const)(
    'retired compiled 401 refresh %s cannot replace headers, emit credentials or retry',
    async (outcome) => {
      const refresh = deferred();
      const tokens = jest.fn();
      const redirects = jest.fn();
      window.addEventListener('tokenUpdated', tokens);
      window.addEventListener('authRedirectStarted', redirects);
      adapter.mockImplementation((config) => {
        if (config.url?.includes('/api/auth/refresh')) {
          return refresh.promise.then(
            (token): AxiosResponse => ({
              data: { token },
              status: 200,
              statusText: 'OK',
              headers: {},
              config,
            }),
          );
        }
        return Promise.reject({ response: { status: 401 }, config });
      });
      try {
        const pending = request
          .get('/api/synthetic-private-resource')
          .catch((error: unknown) => error);
        await reachedRefresh();
        // The distinct source-module consumer retires the compiled producer's request.
        sourceClock.finishAuthAttempt(sourceClock.beginAuthAttempt('login'));
        setTokenHeader('synthetic-replacement-session');
        if (outcome === 'success') refresh.resolve('synthetic-retired-refresh');
        else refresh.reject(new Error('SYNTHETIC_RETIRED_REFRESH_FAILURE'));
        await pending;
        expect(getTokenHeader()).toBe('Bearer synthetic-replacement-session');
        expect(tokens).not.toHaveBeenCalled();
        expect(redirects).not.toHaveBeenCalled();
        expect(
          adapter.mock.calls.filter(([config]) => config.url === '/api/synthetic-private-resource'),
        ).toHaveLength(1);
      } finally {
        window.removeEventListener('tokenUpdated', tokens);
        window.removeEventListener('authRedirectStarted', redirects);
      }
    },
  );

  test('a current compiled refresh publishes its verified fixture token and retries normally', async () => {
    const tokens = jest.fn();
    window.addEventListener('tokenUpdated', tokens);
    adapter.mockImplementation(async (config): Promise<AxiosResponse> => {
      if (config.url?.includes('/api/auth/refresh')) {
        return {
          data: { token: 'synthetic-current-refresh' },
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
        };
      }
      if (config.headers.Authorization !== 'Bearer synthetic-current-refresh') {
        return Promise.reject({ response: { status: 401 }, config });
      }
      return {
        data: { fixtureReceipt: 'current-only' },
        status: 200,
        statusText: 'OK',
        headers: {},
        config,
      };
    });
    try {
      expect(await request.get('/api/synthetic-private-resource')).toEqual({
        fixtureReceipt: 'current-only',
      });
      expect(getTokenHeader()).toBe('Bearer synthetic-current-refresh');
      expect(tokens).toHaveBeenCalledTimes(1);
      expect(
        adapter.mock.calls.filter(([config]) => config.url === '/api/synthetic-private-resource'),
      ).toHaveLength(2);
    } finally {
      window.removeEventListener('tokenUpdated', tokens);
    }
  });
});
