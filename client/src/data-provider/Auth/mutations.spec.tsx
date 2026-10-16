import { webcrypto } from 'node:crypto';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RecoilRoot, useRecoilValue } from 'recoil';
import type { ReactNode } from 'react';
import type { TLoginResponse, TLoginUser, TUser } from 'librechat-data-provider';
import { leafCache } from '../Leaf/cache';
import {
  beginLeafSession,
  captureLeafSession,
  isLeafSessionCurrent,
  lockActiveLeafSession,
} from '../Leaf/session';
import { useLoginUserMutation, useLogoutUserMutation, useRefreshTokenMutation } from './mutations';
import store from '~/store';

const mockLogin = jest.fn();
const mockLogout = jest.fn();
const mockRefresh = jest.fn();
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  MutationKeys: { loginUser: 'login', logoutUser: 'logout', refreshToken: 'refresh' },
  QueryKeys: { user: 'user' },
  dataService: { login: (payload: TLoginUser) => mockLogin(payload), logout: () => mockLogout() },
  request: { refreshToken: () => mockRefresh() },
}));
jest.mock('~/hooks/Config/useClearStates', () => ({ __esModule: true, default: () => jest.fn() }));
jest.mock('~/utils', () => ({ clearAllConversationStorage: jest.fn() }));
jest.mock('~/store', () => {
  const { atom } = jest.requireActual('recoil');
  return {
    __esModule: true,
    default: {
      defaultPreset: atom({ key: 'session-test-preset', default: null }),
      queriesEnabled: atom({ key: 'session-test-queries', default: true }),
    },
  };
});
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const user: TUser = {
  id: 'A',
  provider: 'leaf',
  username: 'synthetic',
  email: 'fixture@example.invalid',
  name: 'Synthetic fixture',
  avatar: '',
  role: 'USER',
  createdAt: '',
  updatedAt: '',
};
const complete: TLoginResponse = { user, token: 'synthetic-test-token' };
const credentials: TLoginUser = {
  email: user.email,
  password: 'synthetic-test-password',
  provider: 'leaf',
};
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  return {
    client,
    wrapper: ({ children }: { children: ReactNode }) => (
      <RecoilRoot>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </RecoilRoot>
    ),
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('actual auth mutation Leaf lifetime boundary without mounted Leaf UI', () => {
  beforeEach(() => {
    mockLogin.mockReset();
    mockLogout.mockReset();
    mockRefresh.mockReset();
    beginLeafSession('A');
  });
  afterEach(() => lockActiveLeafSession());
  test('fresh complete LEAF login begins a new lifetime before the caller success callback', async () => {
    const old = captureLeafSession('A');
    const { client, wrapper } = setup();
    const onSuccess = jest.fn((response: TLoginResponse) => {
      expect(response).toEqual(complete);
      expect(isLeafSessionCurrent(old)).toBe(false);
      expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(true);
      expect(leafCache.isUnlocked('A')).toBe(false);
    });
    mockLogin.mockImplementation(async () => {
      expect(isLeafSessionCurrent(old)).toBe(false);
      expect(leafCache.isUnlocked('A')).toBe(false);
      return complete;
    });
    const hook = renderHook(() => useLoginUserMutation({ onSuccess }), { wrapper });
    try {
      await act(async () => {
        await hook.result.current.mutateAsync(credentials);
      });
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(onSuccess.mock.calls[0][0]).toEqual(complete);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each([
    ['2FA pending', { ...complete, twoFAPending: true }],
    ['missing user', { token: complete.token }],
    ['missing token', { user }],
    ['blank token', { user, token: ' ' }],
    ['blank account', { ...complete, user: { ...user, id: ' ' } }],
    ['non-LEAF', { ...complete, user: { ...user, provider: 'local' } }],
  ] as const)('%s response retains lock and preserves caller response', async (_name, response) => {
    const { client, wrapper } = setup();
    const onSuccess = jest.fn();
    mockLogin.mockResolvedValue(response);
    const hook = renderHook(() => useLoginUserMutation({ onSuccess }), { wrapper });
    try {
      await act(async () => {
        expect(await hook.result.current.mutateAsync(credentials)).toEqual(response);
      });
      expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
      expect(leafCache.isUnlocked('A')).toBe(false);
      expect(onSuccess.mock.calls[0][0]).toEqual(response);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('failed login synchronously locks real cache before request and onMutate callback', async () => {
    await leafCache.unlock(
      'A',
      Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
    );
    const old = captureLeafSession('A');
    const error = new Error('Synthetic failed login');
    const assertLocked = () => {
      expect(isLeafSessionCurrent(old)).toBe(false);
      expect(leafCache.isUnlocked('A')).toBe(false);
    };
    const { client, wrapper } = setup();
    const onMutate = jest.fn(assertLocked);
    const onError = jest.fn(assertLocked);
    mockLogin.mockImplementation(async () => {
      assertLocked();
      throw error;
    });
    const hook = renderHook(() => useLoginUserMutation({ onMutate, onError }), { wrapper });
    try {
      await act(async () => {
        await expect(hook.result.current.mutateAsync(credentials)).rejects.toBe(error);
      });
      expect(onMutate).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledTimes(1);
      assertLocked();
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('failed logout locks real cache before request even without GroupSwitch mounted', async () => {
    await leafCache.unlock(
      'A',
      Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
    );
    const old = captureLeafSession('A');
    const { client, wrapper } = setup();
    const error = new Error('Synthetic failed logout');
    mockLogout.mockImplementation(async () => {
      expect(isLeafSessionCurrent(old)).toBe(false);
      expect(leafCache.isUnlocked('A')).toBe(false);
      throw error;
    });
    const onMutate = jest.fn(async () => {
      expect(isLeafSessionCurrent(old)).toBe(false);
      expect(leafCache.isUnlocked('A')).toBe(false);
      expect(mockLogout).not.toHaveBeenCalled();
      await Promise.resolve();
    });
    const onError = jest.fn();
    const hook = renderHook(() => useLogoutUserMutation({ onMutate, onError }), { wrapper });
    try {
      await act(async () => {
        await expect(hook.result.current.mutateAsync(undefined)).rejects.toBe(error);
      });
      expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
      expect(onMutate).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledTimes(1);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('ordinary silent token refresh cannot establish or unlock a Leaf lifetime', async () => {
    lockActiveLeafSession();
    const locked = captureLeafSession('A');
    const { client, wrapper } = setup();
    const onSuccess = jest.fn();
    mockRefresh.mockResolvedValue(complete);
    const hook = renderHook(() => useRefreshTokenMutation({ onSuccess }), { wrapper });
    try {
      await act(async () => {
        await hook.result.current.mutateAsync(undefined);
      });
      expect(captureLeafSession('A')).toEqual(locked);
      expect(isLeafSessionCurrent(locked)).toBe(false);
      expect(onSuccess.mock.calls[0][0]).toEqual(complete);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each([false, 2] as const)(
    'refresh forwards retry policy %s without publishing a failed response',
    async (retry) => {
      const { client, wrapper } = setup();
      const failure = new Error('Synthetic refresh failure');
      const onSuccess = jest.fn();
      const onError = jest.fn();
      const retryDelay = jest.fn(() => 0);
      mockRefresh.mockRejectedValue(failure);
      const hook = renderHook(
        () => useRefreshTokenMutation({ retry, retryDelay, onSuccess, onError }),
        { wrapper },
      );
      try {
        await act(async () => {
          await expect(hook.result.current.mutateAsync(undefined)).rejects.toBe(failure);
        });
        expect(mockRefresh).toHaveBeenCalledTimes(retry === false ? 1 : 3);
        expect(onSuccess).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError.mock.calls[0][0]).toBe(failure);
        expect(retryDelay).toHaveBeenCalled();
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test('refresh publishes once after an allowed transient retry succeeds', async () => {
    const { client, wrapper } = setup();
    const failure = new Error('Synthetic transient refresh failure');
    const onSuccess = jest.fn();
    const onError = jest.fn();
    const retry = jest.fn((count: number, error: unknown) => count < 2 && error === failure);
    mockRefresh.mockRejectedValueOnce(failure).mockResolvedValueOnce(complete);
    const hook = renderHook(
      () => useRefreshTokenMutation({ retry, retryDelay: 0, onSuccess, onError }),
      { wrapper },
    );
    try {
      await act(async () => {
        expect(await hook.result.current.mutateAsync(undefined)).toEqual(complete);
      });
      expect(mockRefresh).toHaveBeenCalledTimes(2);
      expect(retry).toHaveBeenCalledWith(0, failure);
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(onError).not.toHaveBeenCalled();
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('logout retires deferred login success before registry unlock or caller publication; fresh login still works', async () => {
    const old = deferred<TLoginResponse>();
    mockLogin.mockReturnValueOnce(old.promise).mockResolvedValue(complete);
    mockLogout.mockResolvedValue({});
    const onSuccess = jest.fn();
    const onSettled = jest.fn();
    const { client, wrapper } = setup();
    const hook = renderHook(
      () => ({
        login: useLoginUserMutation({ onSuccess, onSettled }),
        logout: useLogoutUserMutation(),
      }),
      { wrapper },
    );
    try {
      let pending!: Promise<TLoginResponse>;
      act(() => {
        pending = hook.result.current.login.mutateAsync(credentials);
      });
      await waitFor(() => expect(mockLogin).toHaveBeenCalledTimes(1));
      await act(async () => {
        await hook.result.current.logout.mutateAsync(undefined);
      });
      const locked = captureLeafSession('A');
      await act(async () => {
        old.resolve(complete);
        await pending;
      });
      expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
      expect(captureLeafSession('A')).toEqual(locked);
      expect(onSuccess).not.toHaveBeenCalled();
      expect(onSettled).not.toHaveBeenCalled();
      expect(leafCache.isUnlocked('A')).toBe(false);
      await act(async () => {
        await hook.result.current.login.mutateAsync(credentials);
      });
      expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(true);
      expect(onSuccess).toHaveBeenCalledTimes(1);
      expect(onSettled).toHaveBeenCalledTimes(1);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each(['success', 'failure'] as const)(
    'new login retires older %s on the same hook without publishing or enabling queries',
    async (outcome) => {
      const old = deferred<TLoginResponse>();
      const replacement = deferred<TLoginResponse>();
      mockLogin.mockReturnValueOnce(old.promise).mockReturnValueOnce(replacement.promise);
      const onSuccess = jest.fn();
      const onError = jest.fn();
      const onSettled = jest.fn();
      const { client, wrapper } = setup();
      const hook = renderHook(
        () => ({
          login: useLoginUserMutation({ onSuccess, onError, onSettled }),
          enabled: useRecoilValue(store.queriesEnabled),
        }),
        { wrapper },
      );
      try {
        let first!: Promise<unknown>;
        let second!: Promise<TLoginResponse>;
        act(() => {
          first = hook.result.current.login.mutateAsync(credentials).catch((error: Error) => error);
        });
        await waitFor(() => expect(mockLogin).toHaveBeenCalledTimes(1));
        act(() => {
          second = hook.result.current.login.mutateAsync({
            ...credentials,
            email: 'replacement@example.invalid',
          });
        });
        await waitFor(() => expect(mockLogin).toHaveBeenCalledTimes(2));
        await act(async () => {
          if (outcome === 'success') old.resolve(complete);
          else old.reject(new Error('Synthetic retired login failure'));
          await first;
        });
        expect(onSuccess).not.toHaveBeenCalled();
        expect(onError).not.toHaveBeenCalled();
        expect(onSettled).not.toHaveBeenCalled();
        expect(hook.result.current.enabled).toBe(false);
        expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
        await act(async () => {
          replacement.resolve({ ...complete, user: { ...user, id: 'B' } });
          await second;
        });
        expect(isLeafSessionCurrent(captureLeafSession('B'))).toBe(true);
        expect(onSuccess).toHaveBeenCalledTimes(1);
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test('late logout success cannot clear a newer login cache/query or invoke its caller', async () => {
    const oldLogout = deferred<object>();
    mockLogout.mockReturnValue(oldLogout.promise);
    mockLogin.mockResolvedValue({ ...complete, user: { ...user, id: 'B' } });
    const onSuccess = jest.fn();
    const { client, wrapper } = setup();
    const hook = renderHook(
      () => ({ login: useLoginUserMutation(), logout: useLogoutUserMutation({ onSuccess }) }),
      { wrapper },
    );
    try {
      let pending!: Promise<unknown>;
      act(() => {
        pending = hook.result.current.logout.mutateAsync(undefined);
      });
      await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
      await act(async () => {
        await hook.result.current.login.mutateAsync(credentials);
      });
      await leafCache.unlock(
        'B',
        Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
      );
      client.setQueryData(['synthetic-new-session-query'], { accountId: 'B' });
      const fresh = captureLeafSession('B');
      await act(async () => {
        oldLogout.resolve({});
        await pending;
      });
      expect(onSuccess).not.toHaveBeenCalled();
      expect(client.getQueryData(['synthetic-new-session-query'])).toEqual({ accountId: 'B' });
      expect(isLeafSessionCurrent(fresh)).toBe(true);
      expect(leafCache.isUnlocked('B')).toBe(true);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('late logout failure cannot publish error or settled callbacks into the replacement session', async () => {
    const old = deferred<object>();
    mockLogout.mockReturnValue(old.promise);
    mockLogin.mockResolvedValue({ ...complete, user: { ...user, id: 'B' } });
    const onError = jest.fn();
    const onSettled = jest.fn();
    const { client, wrapper } = setup();
    const hook = renderHook(
      () => ({
        login: useLoginUserMutation(),
        logout: useLogoutUserMutation({ onError, onSettled }),
      }),
      { wrapper },
    );
    try {
      let pending!: Promise<unknown>;
      act(() => {
        pending = hook.result.current.logout.mutateAsync(undefined).catch((error: Error) => error);
      });
      await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
      await act(async () => {
        await hook.result.current.login.mutateAsync(credentials);
      });
      const fresh = captureLeafSession('B');
      await act(async () => {
        old.reject(new Error('Synthetic retired logout failure'));
        await pending;
      });
      expect(onError).not.toHaveBeenCalled();
      expect(onSettled).not.toHaveBeenCalled();
      expect(isLeafSessionCurrent(fresh)).toBe(true);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
});
