import { webcrypto } from 'node:crypto';
import { getDefaultStore } from 'jotai';
import { AxiosError, AxiosHeaders } from 'axios';
import { RecoilRoot, useRecoilValue } from 'recoil';
import { act, renderHook, screen, fireEvent } from '@testing-library/react';
import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import {
  captureAuthAttempt,
  capturePublishedAuthIdentity,
  isPublishedAuthIdentityCurrent,
  QueryKeys,
  roleDefaults,
  SystemRoles,
} from 'librechat-data-provider';
import type { TLoginResponse, TLoginUser, TUser } from 'librechat-data-provider';
import type { UseQueryOptions } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import {
  beginAuthAttempt,
  finishAuthAttempt,
  captureLeafSession,
  isLeafSessionCurrent,
  lockActiveLeafSession,
  LEAF_LOCK_STORAGE_KEY,
} from '~/data-provider/Leaf/session';
import { AuthContextProvider, useAuthContext, AuthPending } from '../AuthContext';
import * as leafSession from '~/data-provider/Leaf/session';
import * as leafStartup from '~/data-provider/Leaf/startup';
import { favoritesAtom } from '~/store/favorites';
import { SESSION_KEY } from '~/utils/redirect';
import store from '~/store';

const mockLogin = jest.fn();
const mockLogout = jest.fn();
const mockRefresh = jest.fn();
const mockNavigate = jest.fn();
const mockSetTokenHeader = jest.fn();
const mockApiBaseUrl = jest.fn(() => '');
const mockGetUser = jest.fn();
const mockGetRole = jest.fn();
let mockUseRealQueries = false;
const mockUserQuery = jest.fn(() => ({
  data: undefined as TUser | undefined,
  isError: false,
  error: undefined as Error | undefined,
}));
jest.mock('@librechat/client', () => ({
  Spinner: () => <span />,
  Button: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
}));
jest.mock('../useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  dataService: {
    login: (payload: TLoginUser) => mockLogin(payload),
    logout: () => mockLogout(),
    getUser: () => mockGetUser(),
    getRole: (name: string) => mockGetRole(name),
  },
  request: { refreshToken: () => mockRefresh() },
  setTokenHeader: (token: string | undefined) => mockSetTokenHeader(token),
  apiBaseUrl: () => mockApiBaseUrl(),
}));
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider/Auth/mutations'),
  endPullRequestSession: jest.fn(),
  setPullRequestSessionOwner: jest.fn(),
  useGetRole: (...args: Parameters<typeof import('~/data-provider/roles').useGetRole>) =>
    mockUseRealQueries
      ? jest.requireActual('~/data-provider/roles').useGetRole(...args)
      : { data: null },
  useGetUserQuery: (config?: UseQueryOptions<TUser>) =>
    mockUseRealQueries
      ? jest.requireActual('~/data-provider/Auth/queries').useGetUserQuery(config)
      : mockUserQuery(),
}));
jest.mock('~/hooks/Config/useClearStates', () => ({ __esModule: true, default: () => jest.fn() }));
jest.mock('~/utils', () => ({
  ...jest.requireActual('~/utils/redirect'),
  ...jest.requireActual('~/utils/ttscache'),
  ...jest.requireActual('~/utils/localStorage'),
  clearRetainedFileDeletions: jest.fn(),
  openFileDeletionRetention: jest.fn(),
  clearAllConversationStorage: jest.fn(),
}));
jest.mock('~/store', () => {
  const { atom } = jest.requireActual('recoil');
  return {
    __esModule: true,
    default: {
      user: atom({ key: 'provider-lifetime-user', default: undefined }),
      defaultPreset: atom({ key: 'provider-lifetime-preset', default: null }),
      queriesEnabled: atom({ key: 'provider-lifetime-queries', default: false }),
    },
  };
});
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const user: TUser = {
  id: 'A',
  provider: 'leaf',
  username: 'synthetic',
  email: 'fixture@example.invalid',
  name: 'Fixture',
  avatar: '',
  role: 'USER',
  createdAt: '',
  updatedAt: '',
};
const complete: TLoginResponse = { user, token: 'synthetic-A-token' };
const credentials: TLoginUser = {
  email: user.email,
  password: 'synthetic-password',
  provider: 'leaf',
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function setup(live = false, pending = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <RecoilRoot>
      <QueryClientProvider client={client}>
        <AuthContextProvider authConfig={{ loginRedirect: '/login', test: !live }}>
          {children}
          {pending && <AuthPending />}
        </AuthContextProvider>
      </QueryClientProvider>
    </RecoilRoot>
  );
  return {
    client,
    hook: renderHook(
      () => ({ auth: useAuthContext(), enabled: useRecoilValue(store.queriesEnabled) }),
      { wrapper },
    ),
  };
}
async function drain() {
  for (let index = 0; index < 15; index += 1) await Promise.resolve();
}

describe('actual AuthContext + auth mutations + registry publication lifetime', () => {
  test.each([503, 401])(
    'refresh HTTP %s distinguishes outage from invalid identity',
    async (status) => {
      const config = { headers: new AxiosHeaders() };
      mockRefresh.mockRejectedValue(
        new AxiosError('Synthetic HTTP failure', undefined, config, undefined, {
          status,
          statusText: 'Synthetic failure',
          headers: {},
          config,
          data: {},
        }),
      );
      const { hook, client } = setup(true);
      try {
        await act(async () => {
          await drain();
        });
        if (status === 503) {
          await act(async () => {
            jest.advanceTimersByTime(1000);
            await drain();
          });
          await act(async () => {
            jest.advanceTimersByTime(2000);
            await drain();
          });
          expect(mockRefresh).toHaveBeenCalledTimes(3);
          expect(mockNavigate).not.toHaveBeenCalled();
        } else {
          expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining('/login'));
        }
        expect(hook.result.current.auth.isAuthenticated).toBe(false);
        expect(hook.result.current.enabled).toBe(false);
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test('debounced AuthContext publication is the point that makes a restored identity current', async () => {
    const restoredUser = { ...user, provider: 'local' };
    mockRefresh.mockResolvedValueOnce({ user: restoredUser, token: 'synthetic-restored-token' });
    const { hook, client } = setup(true);
    try {
      await act(async () => {
        await drain();
      });
      expect(capturePublishedAuthIdentity()).toBeNull();
      expect(mockSetTokenHeader).not.toHaveBeenCalledWith('synthetic-restored-token');

      await act(async () => {
        jest.advanceTimersByTime(49);
        await drain();
      });
      expect(capturePublishedAuthIdentity()).toBeNull();

      await act(async () => {
        jest.advanceTimersByTime(1);
        await drain();
      });
      const identity = capturePublishedAuthIdentity();
      expect(identity).toMatchObject({
        attempt: captureAuthAttempt(),
        userId: restoredUser.id,
        provider: restoredUser.provider,
      });
      expect(isPublishedAuthIdentityCurrent(identity)).toBe(true);
      expect(hook.result.current.auth.isAuthenticated).toBe(true);
      expect(mockSetTokenHeader).toHaveBeenCalledWith('synthetic-restored-token');
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  beforeEach(() => {
    jest.useFakeTimers();
    mockLogin.mockReset();
    mockLogout.mockReset();
    mockRefresh.mockReset();
    mockNavigate.mockReset();
    mockSetTokenHeader.mockReset();
    mockApiBaseUrl.mockReturnValue('');
    mockUseRealQueries = false;
    mockGetUser.mockReset();
    mockGetRole.mockReset().mockResolvedValue(roleDefaults[SystemRoles.USER]);
    mockUserQuery.mockReturnValue({ data: undefined, isError: false, error: undefined });
    getDefaultStore().set(favoritesAtom, []);
    sessionStorage.clear();
    // Explicit completed anonymous-auth fixture, not a reset during the tested lifecycle.
    finishAuthAttempt(beginAuthAttempt('login'));
    window.history.replaceState({}, '', '/login');
  });
  afterEach(() => {
    sessionStorage.clear();
    lockActiveLeafSession();
    jest.useRealTimers();
  });
  test.each([undefined, '', '   '])(
    'missing role %j exposes failure and retry recovers only from the current user response',
    async (role) => {
      mockUseRealQueries = true;
      const malformedUser = { ...user, provider: 'local', role };
      const repairedUser: TUser = { ...user, provider: 'local', role: 'STAFF' };
      const repair = deferred<TLoginResponse>();
      mockRefresh
        .mockResolvedValueOnce({ user: malformedUser, token: complete.token })
        .mockReturnValueOnce(repair.promise);
      mockGetUser.mockResolvedValueOnce(malformedUser);
      const { hook, client } = setup(true);
      try {
        await act(async () => {
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(60);
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.isAuthenticated).toBe(true);
        expect(hook.result.current.auth.roleLoadFailed).toBe(true);
        expect(mockGetUser).toHaveBeenCalledTimes(1);
        expect(mockGetRole).not.toHaveBeenCalled();
        await act(async () => {
          hook.result.current.auth.retryRoles();
          await drain();
        });
        expect(mockRefresh).toHaveBeenCalledTimes(2);
        expect(mockGetUser).toHaveBeenCalledTimes(1);
        expect(hook.result.current.auth.roleLoadFailed).toBe(true);
        expect(mockGetRole).not.toHaveBeenCalled();
        await act(async () => {
          repair.resolve({ user: repairedUser, token: 'synthetic-repaired-token' });
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(60);
          await drain();
        });
        expect(hook.result.current.auth.user).toEqual(repairedUser);
        expect(hook.result.current.auth.roleLoadFailed).toBe(false);
        expect(mockGetRole).toHaveBeenCalledWith('USER');
        expect(mockGetRole).toHaveBeenCalledWith('STAFF');
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.roles?.STAFF).toEqual(roleDefaults[SystemRoles.USER]);
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );

  test('missing role retry transport failure stays failed and another refresh can recover', async () => {
    mockUseRealQueries = true;
    const malformedUser = { ...user, provider: 'local', role: '' };
    const repairedUser: TUser = { ...user, provider: 'local', role: 'ADMIN' };
    mockRefresh
      .mockResolvedValueOnce({ user: malformedUser, token: complete.token })
      .mockRejectedValue(new AxiosError('Synthetic refresh transport failure'));
    mockGetUser.mockResolvedValueOnce(malformedUser);
    const { hook, client } = setup(true);
    try {
      await act(async () => {
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(60);
        await drain();
      });
      await act(async () => {
        hook.result.current.auth.retryRoles();
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1000);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(2000);
        await drain();
      });
      expect(hook.result.current.auth.roleLoadFailed).toBe(true);
      expect(hook.result.current.auth.isAuthenticated).toBe(true);
      expect(mockGetRole).not.toHaveBeenCalled();
      mockRefresh.mockResolvedValueOnce({ user: repairedUser, token: 'synthetic-repaired-token' });
      await act(async () => {
        hook.result.current.auth.retryRoles();
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(60);
        await drain();
      });
      expect(mockRefresh).toHaveBeenCalledTimes(5);
      expect(hook.result.current.auth.user).toEqual(repairedUser);
      expect(hook.result.current.auth.roleLoadFailed).toBe(false);
      expect(mockGetRole).toHaveBeenCalledWith('ADMIN');
    } finally {
      hook.unmount();
      client.clear();
    }
  });

  test('missing role retry with invalid identity clears the authenticated session', async () => {
    mockUseRealQueries = true;
    const malformedUser = { ...user, provider: 'local', role: '' };
    const config = { headers: new AxiosHeaders() };
    const invalidIdentity = new AxiosError(
      'Synthetic invalid refresh identity',
      undefined,
      config,
      undefined,
      {
        status: 401,
        statusText: 'Unauthorized',
        headers: {},
        config,
        data: {},
      },
    );
    mockRefresh
      .mockResolvedValueOnce({ user: malformedUser, token: complete.token })
      .mockRejectedValueOnce(invalidIdentity);
    mockGetUser.mockResolvedValueOnce(malformedUser);
    const { hook, client } = setup(true);
    try {
      await act(async () => {
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(60);
        await drain();
      });
      expect(hook.result.current.auth.isAuthenticated).toBe(true);
      expect(hook.result.current.auth.roleLoadFailed).toBe(true);

      await act(async () => {
        hook.result.current.auth.retryRoles();
        await drain();
      });

      expect(hook.result.current.auth.isAuthenticated).toBe(false);
      expect(hook.result.current.auth.token).toBeUndefined();
      expect(hook.result.current.auth.user).toBeUndefined();
      expect(hook.result.current.enabled).toBe(false);
      expect(mockSetTokenHeader).toHaveBeenLastCalledWith(undefined);
      expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining('/login'));
      expect(client.getQueryData([QueryKeys.user])).toBeUndefined();
    } finally {
      hook.unmount();
      client.clear();
    }
  });

  test('normal role query failure retries roles without refreshing authenticated identity', async () => {
    mockUseRealQueries = true;
    const nativeUser: TUser = { ...user, provider: 'local' };
    mockRefresh.mockResolvedValueOnce({ user: nativeUser, token: complete.token });
    mockGetUser.mockResolvedValueOnce(nativeUser);
    mockGetRole.mockRejectedValueOnce(new AxiosError('Synthetic role transport failure'));
    const { hook, client } = setup(true);
    try {
      await act(async () => {
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(60);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1);
        await drain();
      });
      expect(hook.result.current.auth.roleLoadFailed).toBe(true);
      await act(async () => {
        hook.result.current.auth.retryRoles();
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1);
        await drain();
      });
      expect(mockGetRole).toHaveBeenCalledTimes(2);
      expect(mockRefresh).toHaveBeenCalledTimes(1);
      expect(mockGetUser).toHaveBeenCalledTimes(1);
      expect(hook.result.current.auth.user).toEqual(nativeUser);
      expect(hook.result.current.auth.roleLoadFailed).toBe(false);
    } finally {
      hook.unmount();
      client.clear();
    }
  });

  test.each(['focus', 'reconnect'] as const)(
    '%s refreshes role permissions and the current user role',
    async (event) => {
      mockUseRealQueries = true;
      const initialUser: TUser = { ...user, provider: 'local' };
      const updatedUser: TUser = { ...initialUser, role: 'STAFF' };
      const initialRole = {
        ...roleDefaults[SystemRoles.USER],
        permissions: {
          ...roleDefaults[SystemRoles.USER].permissions,
          LEAF_NOTEBOOK: { USE: true, READ: true, CREATE: false, UPDATE: false, DELETE: false },
        },
      };
      const updatedRole = {
        ...initialRole,
        permissions: {
          ...initialRole.permissions,
          LEAF_NOTEBOOK: { USE: false, READ: false, CREATE: false, UPDATE: false, DELETE: false },
        },
      };
      mockRefresh.mockResolvedValueOnce({ user: initialUser, token: complete.token });
      mockGetUser.mockResolvedValue(initialUser);
      mockGetRole.mockResolvedValue(initialRole);
      const { hook, client } = setup(true);
      try {
        await act(async () => {
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(60);
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.user?.role).toBe('USER');
        expect(hook.result.current.auth.roles?.USER?.permissions?.LEAF_NOTEBOOK?.READ).toBe(true);

        mockGetUser.mockResolvedValue(updatedUser);
        mockGetRole.mockResolvedValue(updatedRole);
        await act(async () => {
          if (event === 'focus') {
            focusManager.setFocused(false);
            focusManager.setFocused(true);
          } else {
            onlineManager.setOnline(false);
            onlineManager.setOnline(true);
          }
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.user?.role).toBe('STAFF');
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.roles?.USER?.permissions?.LEAF_NOTEBOOK?.READ).toBe(false);
        expect(hook.result.current.auth.roles?.STAFF?.permissions?.LEAF_NOTEBOOK?.READ).toBe(false);
      } finally {
        hook.unmount();
        client.clear();
        focusManager.setFocused(undefined);
        onlineManager.setOnline(undefined);
      }
    },
  );

  test.each(['user', 'role'] as const)(
    'failed background %s refresh hides stale permissions without logging out',
    async (failedQuery) => {
      mockUseRealQueries = true;
      const initialUser: TUser = { ...user, provider: 'local' };
      const visibleRole = {
        ...roleDefaults[SystemRoles.USER],
        permissions: {
          ...roleDefaults[SystemRoles.USER].permissions,
          LEAF_NOTEBOOK: { USE: true, READ: true, CREATE: false, UPDATE: false, DELETE: false },
        },
      };
      mockRefresh.mockResolvedValueOnce({ user: initialUser, token: complete.token });
      mockGetUser.mockResolvedValue(initialUser);
      mockGetRole.mockResolvedValue(visibleRole);
      const { hook, client } = setup(true);
      try {
        await act(async () => {
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(60);
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.roles?.USER?.permissions?.LEAF_NOTEBOOK?.READ).toBe(true);
        const config = { headers: new AxiosHeaders() };
        const failure = new AxiosError('Synthetic outage', undefined, config, undefined, {
          status: 503,
          statusText: 'Unavailable',
          headers: {},
          config,
          data: {},
        });
        if (failedQuery === 'user') mockGetUser.mockRejectedValueOnce(failure);
        else mockGetRole.mockRejectedValueOnce(failure);
        await act(async () => {
          focusManager.setFocused(false);
          focusManager.setFocused(true);
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.isAuthenticated).toBe(true);
        expect(hook.result.current.auth.user?.id).toBe('A');
        expect(hook.result.current.auth.roleLoadFailed).toBe(true);
        expect(hook.result.current.auth.roles?.USER).toBeNull();
        await act(async () => {
          focusManager.setFocused(false);
          focusManager.setFocused(true);
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.isAuthenticated).toBe(true);
        expect(hook.result.current.auth.roleLoadFailed).toBe(false);
        expect(hook.result.current.auth.roles?.USER?.permissions?.LEAF_NOTEBOOK?.READ).toBe(true);
      } finally {
        hook.unmount();
        client.clear();
        focusManager.setFocused(undefined);
      }
    },
  );

  test.each(['recovery', 'completion'] as const)(
    'late focus refresh from account A cannot replace a %s account B session',
    async (method) => {
      mockUseRealQueries = true;
      const firstUser: TUser = { ...user, provider: 'local' };
      const secondUser: TUser = { ...firstUser, id: 'B', role: 'STAFF' };
      const oldRead = deferred<TUser>();
      mockRefresh
        .mockResolvedValueOnce({ user: firstUser, token: complete.token })
        .mockResolvedValueOnce({ user: secondUser, token: 'synthetic-B-token' });
      mockGetUser.mockResolvedValue(firstUser);
      const { hook, client } = setup(true);
      try {
        await act(async () => {
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(60);
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.user?.id).toBe('A');
        mockGetUser.mockReturnValueOnce(oldRead.promise).mockResolvedValue(secondUser);
        await act(async () => {
          focusManager.setFocused(false);
          focusManager.setFocused(true);
          await drain();
        });
        expect(client.getQueryState([QueryKeys.user])?.fetchStatus).toBe('fetching');
        await act(async () => {
          if (method === 'recovery') hook.result.current.auth.retryRecovery();
          else {
            hook.result.current.auth.completeAuthentication('synthetic-B-token', secondUser);
            expect(capturePublishedAuthIdentity()).toMatchObject({
              attempt: captureAuthAttempt(),
              userId: 'B',
              provider: 'local',
            });
          }
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(60);
          await drain();
        });
        expect(hook.result.current.auth.user?.id).toBe('B');
        await act(async () => {
          oldRead.resolve(firstUser);
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.user?.id).toBe('B');
        expect(client.getQueryData<TUser>([QueryKeys.user])?.id).toBe('B');
        expect(hook.result.current.auth.token).toBe('synthetic-B-token');
      } finally {
        hook.unmount();
        client.clear();
        focusManager.setFocused(undefined);
      }
    },
  );

  test.each(['pending', 'queued'] as const)(
    'completed account B cannot be replaced by an earlier %s silent refresh',
    async (stage) => {
      const earlier = deferred<TLoginResponse>();
      const firstUser: TUser = { ...user, provider: 'local' };
      const secondUser: TUser = { ...firstUser, id: 'B' };
      mockRefresh.mockReturnValueOnce(earlier.promise);
      const { hook, client } = setup(true);
      try {
        await act(async () => {
          await drain();
        });
        if (stage === 'queued') {
          await act(async () => {
            earlier.resolve({ user: firstUser, token: 'synthetic-A-token' });
            await drain();
          });
        }
        await act(async () => {
          hook.result.current.auth.completeAuthentication('synthetic-B-token', secondUser);
          await drain();
        });
        if (stage === 'pending') {
          await act(async () => {
            earlier.resolve({ user: firstUser, token: 'synthetic-A-token' });
            await drain();
          });
        }
        await act(async () => {
          jest.advanceTimersByTime(60);
          await drain();
        });
        expect(hook.result.current.auth.user?.id).toBe('B');
        expect(hook.result.current.auth.token).toBe('synthetic-B-token');
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );

  test('switching from an account with no cached user does not retain its pending response', async () => {
    mockUseRealQueries = true;
    const firstUser: TUser = { ...user, provider: 'local' };
    const secondUser: TUser = { ...firstUser, id: 'B', role: 'STAFF' };
    const oldRead = deferred<TUser>();
    mockRefresh
      .mockResolvedValueOnce({ user: firstUser, token: complete.token })
      .mockResolvedValueOnce({ user: secondUser, token: 'synthetic-B-token' });
    mockGetUser.mockReturnValueOnce(oldRead.promise).mockResolvedValue(secondUser);
    const { hook, client } = setup(true);
    try {
      await act(async () => {
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(60);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1);
        await drain();
      });
      expect(hook.result.current.auth.user?.id).toBe('A');
      expect(client.getQueryData([QueryKeys.user])).toBeUndefined();
      expect(client.getQueryState([QueryKeys.user])?.fetchStatus).toBe('fetching');
      await act(async () => {
        hook.result.current.auth.retryRecovery();
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(60);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1);
        await drain();
      });
      await act(async () => {
        oldRead.resolve(firstUser);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1);
        await drain();
      });
      expect(hook.result.current.auth.user?.id).toBe('B');
      expect(hook.result.current.auth.user?.role).toBe('STAFF');
      expect(hook.result.current.auth.roles?.STAFF).toBeDefined();
      expect(hook.result.current.auth.roles?.STAFF).not.toBeNull();
      expect(mockGetRole).toHaveBeenCalledWith('STAFF');
    } finally {
      hook.unmount();
      client.clear();
    }
  });

  test('same-account completion cannot be overwritten by an older focused user read', async () => {
    mockUseRealQueries = true;
    const firstUser: TUser = { ...user, provider: 'local' };
    const updatedUser: TUser = { ...firstUser, role: 'STAFF' };
    const oldRead = deferred<TUser>();
    mockRefresh.mockResolvedValueOnce({ user: firstUser, token: complete.token });
    mockGetUser.mockResolvedValue(firstUser);
    const { hook, client } = setup(true);
    try {
      await act(async () => {
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(60);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1);
        await drain();
      });
      mockGetUser.mockReturnValueOnce(oldRead.promise).mockResolvedValue(updatedUser);
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
        await drain();
      });
      expect(client.getQueryState([QueryKeys.user])?.fetchStatus).toBe('fetching');
      await act(async () => {
        hook.result.current.auth.completeAuthentication('synthetic-new-token', updatedUser);
        await drain();
      });
      await act(async () => {
        oldRead.resolve(firstUser);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1);
        await drain();
      });
      expect(hook.result.current.auth.user?.id).toBe('A');
      expect(hook.result.current.auth.user?.role).toBe('STAFF');
      expect(client.getQueryData<TUser>([QueryKeys.user])?.role).toBe('STAFF');
      expect(hook.result.current.auth.token).toBe('synthetic-new-token');
    } finally {
      hook.unmount();
      client.clear();
      focusManager.setFocused(undefined);
    }
  });

  test('same-account completion refreshes permissions even when the role name is unchanged', async () => {
    mockUseRealQueries = true;
    const initialUser: TUser = { ...user, provider: 'local' };
    const role = {
      ...roleDefaults[SystemRoles.USER],
      permissions: {
        ...roleDefaults[SystemRoles.USER].permissions,
        LEAF_NOTEBOOK: { USE: true, READ: true, CREATE: false, UPDATE: false, DELETE: false },
      },
    };
    const revisedRole = {
      ...role,
      permissions: {
        ...role.permissions,
        LEAF_NOTEBOOK: { USE: false, READ: false, CREATE: false, UPDATE: false, DELETE: false },
      },
    };
    mockRefresh.mockResolvedValueOnce({ user: initialUser, token: complete.token });
    mockGetUser.mockResolvedValue(initialUser);
    mockGetRole.mockResolvedValue(role);
    const { hook, client } = setup(true);
    try {
      await act(async () => {
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(60);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1);
        await drain();
      });
      expect(hook.result.current.auth.roles?.USER?.permissions?.LEAF_NOTEBOOK?.READ).toBe(true);
      const revisedRead = deferred<typeof revisedRole>();
      mockGetRole.mockReturnValueOnce(revisedRead.promise).mockResolvedValue(revisedRole);
      await act(async () => {
        hook.result.current.auth.completeAuthentication('synthetic-new-token', initialUser);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1);
        await drain();
      });
      expect(hook.result.current.auth.roles?.USER).toBeNull();
      await act(async () => {
        revisedRead.resolve(revisedRole);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1);
        await drain();
      });
      expect(hook.result.current.auth.user?.id).toBe('A');
      expect(hook.result.current.auth.user?.role).toBe('USER');
      expect(hook.result.current.auth.roles?.USER?.permissions?.LEAF_NOTEBOOK?.READ).toBe(false);
      expect(hook.result.current.auth.token).toBe('synthetic-new-token');
    } finally {
      hook.unmount();
      client.clear();
    }
  });

  test.each(['success', 'failure'] as const)(
    '2FA redirect keeps cached permissions hidden when the role refresh ends in %s',
    async (outcome) => {
      mockUseRealQueries = true;
      const initialUser: TUser = { ...user, provider: 'local' };
      const role = {
        ...roleDefaults[SystemRoles.USER],
        permissions: {
          ...roleDefaults[SystemRoles.USER].permissions,
          LEAF_NOTEBOOK: { USE: true, READ: true, CREATE: false, UPDATE: false, DELETE: false },
        },
      };
      const revisedRole = {
        ...role,
        permissions: {
          ...role.permissions,
          LEAF_NOTEBOOK: { USE: false, READ: false, CREATE: false, UPDATE: false, DELETE: false },
        },
      };
      mockRefresh.mockResolvedValueOnce({ user: initialUser, token: complete.token });
      mockGetUser.mockResolvedValue(initialUser);
      mockGetRole.mockResolvedValue(role);
      const { hook, client } = setup(true);
      try {
        await act(async () => {
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(60);
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.roles?.USER?.permissions?.LEAF_NOTEBOOK?.READ).toBe(true);
        await act(async () => {
          window.dispatchEvent(
            new CustomEvent('authRedirectStarted', {
              detail: { attempt: captureAuthAttempt(), inDocument: true },
            }),
          );
          await drain();
        });
        expect(capturePublishedAuthIdentity()).toBeNull();
        expect(hook.result.current.auth.isAuthenticated).toBe(false);
        const revisedRead = deferred<typeof revisedRole>();
        mockGetRole.mockReturnValueOnce(revisedRead.promise).mockResolvedValue(revisedRole);
        await act(async () => {
          hook.result.current.auth.completeAuthentication('synthetic-new-token', initialUser);
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.isAuthenticated).toBe(true);
        expect(hook.result.current.auth.roles?.USER).toBeNull();
        await act(async () => {
          if (outcome === 'success') revisedRead.resolve(revisedRole);
          else {
            const config = { headers: new AxiosHeaders() };
            revisedRead.reject(
              new AxiosError('Synthetic outage', undefined, config, undefined, {
                status: 503,
                statusText: 'Unavailable',
                headers: {},
                config,
                data: {},
              }),
            );
          }
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(1);
          await drain();
        });
        if (outcome === 'success') {
          expect(hook.result.current.auth.roles?.USER?.permissions?.LEAF_NOTEBOOK?.READ).toBe(
            false,
          );
        } else {
          expect(hook.result.current.auth.roleLoadFailed).toBe(true);
          expect(hook.result.current.auth.roles?.USER).toBeNull();
          expect(hook.result.current.auth.isAuthenticated).toBe(true);
        }
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );

  test.each([
    'account-switch',
    'session-lock',
    'logout',
    'logout-login',
    'logout-login-rejected-read',
  ])('missing role retry cannot publish its late response after %s', async (retirement) => {
    mockUseRealQueries = true;
    const malformedUser = { ...user, role: '' };
    const repair = deferred<TLoginResponse>();
    const oldRead = deferred<TUser>();
    mockRefresh
      .mockReturnValueOnce(deferred<TLoginResponse>().promise)
      .mockReturnValueOnce(repair.promise);
    mockLogin.mockResolvedValueOnce({ user: malformedUser, token: complete.token });
    mockGetUser.mockReturnValueOnce(oldRead.promise);
    mockLogout.mockReturnValue(deferred<TLoginResponse>().promise);
    const { hook, client } = setup(true);
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(60);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1);
        await drain();
      });
      await act(async () => {
        hook.result.current.auth.retryRoles();
        await drain();
      });
      expect(mockRefresh).toHaveBeenCalledTimes(2);
      expect(mockGetUser).toHaveBeenCalledTimes(1);
      expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(true);
      const replacement: TUser = { ...user, id: 'B' };
      if (retirement === 'account-switch') {
        mockLogin.mockResolvedValueOnce({ user: replacement, token: 'synthetic-B-token' });
        mockGetUser.mockResolvedValueOnce(replacement);
        await act(async () => {
          hook.result.current.auth.login(credentials);
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(60);
          await drain();
        });
      } else if (retirement === 'session-lock') {
        act(() => lockActiveLeafSession());
        expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
      } else {
        await act(async () => {
          hook.result.current.auth.logout();
          await drain();
        });
        if (retirement === 'logout-login' || retirement === 'logout-login-rejected-read') {
          mockLogin.mockResolvedValueOnce({ user: replacement, token: 'synthetic-B-token' });
          mockGetUser.mockResolvedValueOnce(replacement);
          await act(async () => {
            hook.result.current.auth.login(credentials);
            await drain();
          });
          await act(async () => {
            jest.advanceTimersByTime(60);
            await drain();
          });
        }
      }
      await act(async () => {
        repair.resolve(complete);
        if (retirement === 'logout-login-rejected-read') {
          const config = { headers: new AxiosHeaders() };
          oldRead.reject(
            new AxiosError('Retired A authorization rejection', undefined, config, undefined, {
              status: 403,
              statusText: 'Forbidden',
              headers: {},
              config,
              data: {},
            }),
          );
        } else oldRead.resolve(user);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(60);
        await drain();
      });
      expect(hook.result.current.auth.user).not.toEqual(user);
      expect(client.getQueryData<TUser>([QueryKeys.user])).not.toEqual(user);
      expect(client.getQueryState([QueryKeys.user])?.status).not.toBe('error');
      if (
        retirement === 'account-switch' ||
        retirement === 'logout-login' ||
        retirement === 'logout-login-rejected-read'
      ) {
        expect(hook.result.current.auth.user).toEqual(replacement);
        expect(hook.result.current.auth.token).toBe('synthetic-B-token');
        expect(hook.result.current.auth.isAuthenticated).toBe(true);
        expect(hook.result.current.auth.error).toBeUndefined();
      }
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('unsettled cold refresh has visible pending feedback within 500ms without granting access', async () => {
    window.history.replaceState({}, '', '/c/B');
    mockRefresh.mockReturnValue(deferred<TLoginResponse>().promise);
    const { hook, client } = setup(true, true);
    try {
      expect(screen.getByRole('status').textContent).toContain('com_ui_loading');
      await act(async () => {
        jest.advanceTimersByTime(500);
        await drain();
      });
      expect(screen.getByRole('status').textContent).toContain('com_ui_loading');
      expect(mockRefresh).toHaveBeenCalledTimes(1);
      expect(hook.result.current.auth.isAuthenticated).toBe(false);
      expect(hook.result.current.enabled).toBe(false);
      expect(mockNavigate).not.toHaveBeenCalled();
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('cold refresh outage exposes retry and retry does not authenticate before success', async () => {
    window.history.replaceState({}, '', '/c/B');
    mockRefresh.mockRejectedValue(new AxiosError('Synthetic network outage', 'ERR_NETWORK'));
    const { hook, client } = setup(true, true);
    try {
      await act(async () => {
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(1000);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(2000);
        await drain();
      });
      expect(screen.getByRole('alert').textContent).toContain('com_agents_error_generic');
      mockRefresh.mockReturnValue(deferred<TLoginResponse>().promise);
      await act(async () => {
        fireEvent.click(screen.getByRole('button'));
        await drain();
      });
      expect(screen.getByRole('status').textContent).toContain('com_ui_loading');
      expect(mockRefresh).toHaveBeenCalledTimes(4);
      expect(hook.result.current.auth.isAuthenticated).toBe(false);
      expect(mockNavigate).not.toHaveBeenCalled();
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each([401, 403, 404])(
    'user HTTP %s revokes cached identity once rather than bouncing login to chat',
    async (status) => {
      mockUseRealQueries = true;
      mockLogin.mockResolvedValue(complete);
      mockGetUser.mockResolvedValueOnce(user);
      const { hook, client } = setup();
      try {
        await act(async () => {
          hook.result.current.auth.login(credentials);
          await drain();
        });
        await act(async () => {
          jest.advanceTimersByTime(60);
          await drain();
        });
        mockNavigate.mockClear();
        window.history.replaceState({}, '', '/c/B');
        client.setQueryData(['protected-fixture'], { accountId: 'A' });
        const config = { headers: new AxiosHeaders() };
        const error = new AxiosError('Synthetic rejected user', undefined, config, undefined, {
          status,
          statusText: 'Rejected',
          config,
          headers: {},
          data: {},
        });
        mockGetUser.mockRejectedValueOnce(error);
        await act(async () => {
          await client.invalidateQueries([QueryKeys.user]);
          await drain();
          jest.advanceTimersByTime(1);
          await drain();
        });
        expect(hook.result.current.auth.isAuthenticated).toBe(false);
        expect(hook.result.current.auth.user).toBeUndefined();
        expect(hook.result.current.auth.token).toBeUndefined();
        expect(hook.result.current.enabled).toBe(false);
        expect(mockSetTokenHeader).toHaveBeenLastCalledWith(undefined);
        expect(client.getQueryData(['protected-fixture'])).toBeUndefined();
        expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
        expect(mockNavigate).toHaveBeenCalledTimes(1);
        expect(mockNavigate).toHaveBeenCalledWith('/login?redirect_to=%2Fc%2FB', { replace: true });
        window.history.replaceState({}, '', '/login?redirect_to=%2Fc%2FB');
        act(() => hook.rerender());
        act(() => {
          window.dispatchEvent(new CustomEvent('tokenUpdated', { detail: 'retired-token' }));
          jest.advanceTimersByTime(500);
        });
        expect(hook.result.current.auth.isAuthenticated).toBe(false);
        expect(mockSetTokenHeader).not.toHaveBeenCalledWith('retired-token');
        expect(mockNavigate).toHaveBeenCalledTimes(1);
        expect(mockRefresh).not.toHaveBeenCalled();
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test('transient user revalidation failure preserves authenticated identity and route', async () => {
    mockUseRealQueries = true;
    mockLogin.mockResolvedValue(complete);
    mockGetUser.mockResolvedValueOnce(user);
    const { hook, client } = setup();
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      await act(async () => {
        jest.advanceTimersByTime(60);
        await drain();
      });
      mockNavigate.mockClear();
      mockSetTokenHeader.mockClear();
      const config = { headers: new AxiosHeaders() };
      const error = new AxiosError('Synthetic user outage', undefined, config, undefined, {
        status: 503,
        statusText: 'Unavailable',
        config,
        headers: {},
        data: {},
      });
      mockGetUser.mockRejectedValueOnce(error);
      await act(async () => {
        await client.invalidateQueries([QueryKeys.user]);
        await drain();
      });
      act(() => jest.advanceTimersByTime(500));
      expect(hook.result.current.auth.isAuthenticated).toBe(true);
      expect(hook.result.current.auth.user?.id).toBe('A');
      expect(hook.result.current.auth.token).toBe(complete.token);
      expect(hook.result.current.enabled).toBe(true);
      expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(true);
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(mockSetTokenHeader).not.toHaveBeenCalledWith(undefined);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('logout start retires a successful login already queued in the real 50ms debounce', async () => {
    const logout = deferred<object>();
    mockLogin.mockResolvedValue(complete);
    mockLogout.mockReturnValue(logout.promise);
    const { hook, client } = setup();
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(true);
      expect(mockSetTokenHeader).toHaveBeenCalledWith(undefined);
      expect(mockSetTokenHeader).not.toHaveBeenCalledWith(complete.token);
      await act(async () => {
        hook.result.current.auth.logout();
        await drain();
      });
      expect(mockLogout).toHaveBeenCalledTimes(1);
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.isAuthenticated).toBe(false);
      expect(hook.result.current.auth.user).toBeUndefined();
      expect(hook.result.current.enabled).toBe(false);
      act(() =>
        window.dispatchEvent(
          new CustomEvent('tokenUpdated', { detail: 'synthetic-after-logout-token' }),
        ),
      );
      act(() => jest.advanceTimersByTime(60));
      expect(mockSetTokenHeader).not.toHaveBeenCalledWith('synthetic-after-logout-token');
      expect(mockSetTokenHeader).not.toHaveBeenCalledWith(complete.token);
      expect(mockNavigate).not.toHaveBeenCalledWith('/c/new', expect.anything());
      await act(async () => {
        logout.resolve({});
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.isAuthenticated).toBe(false);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('new login retires queued old publication and later publishes only the fresh account', async () => {
    const newer = deferred<TLoginResponse>();
    mockLogin.mockResolvedValueOnce(complete).mockReturnValueOnce(newer.promise);
    const { hook, client } = setup();
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      await act(async () => {
        hook.result.current.auth.login({ ...credentials, email: 'B@example.invalid' });
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.user).toBeUndefined();
      expect(mockSetTokenHeader).not.toHaveBeenCalledWith(complete.token);
      await act(async () => {
        newer.resolve({ user: { ...user, id: 'B' }, token: 'synthetic-B-token' });
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.user?.id).toBe('B');
      expect(hook.result.current.auth.token).toBe('synthetic-B-token');
      expect(hook.result.current.enabled).toBe(true);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('switching accounts removes the previous query cache and persisted favorites', async () => {
    const firstUser = { ...user, provider: 'local' };
    const secondUser = { ...user, id: 'B', provider: 'local' };
    mockRefresh
      .mockResolvedValueOnce({ user: firstUser, token: 'synthetic-A-token' })
      .mockResolvedValueOnce({ user: secondUser, token: 'synthetic-B-token' });
    const { hook, client } = setup(true);
    try {
      await act(async () => {
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.user?.id).toBe('A');

      client.setQueryData(['account-sensitive-fixture'], { owner: 'A' });
      client.setQueryData([QueryKeys.user], firstUser);
      getDefaultStore().set(favoritesAtom, [{ agentId: 'agent-a' }]);

      window.history.replaceState({}, '', '/c/A');
      await act(async () => {
        hook.result.current.auth.retryRecovery();
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));

      expect(hook.result.current.auth.user?.id).toBe('B');
      expect(client.getQueryData(['account-sensitive-fixture'])).toBeUndefined();
      expect(client.getQueryData([QueryKeys.user])).toEqual(secondUser);
      expect(getDefaultStore().get(favoritesAtom)).toEqual([]);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each(['success', 'failure'] as const)(
    'old silent-refresh %s after logout cannot publish or navigate',
    async (outcome) => {
      const refresh = deferred<TLoginResponse>();
      const logout = deferred<object>();
      mockRefresh.mockReturnValue(refresh.promise);
      mockLogout.mockReturnValue(logout.promise);
      const { hook, client } = setup(true);
      try {
        await act(async () => {
          await drain();
        });
        expect(mockRefresh).toHaveBeenCalledTimes(1);
        await act(async () => {
          hook.result.current.auth.logout();
          await drain();
        });
        await act(async () => {
          if (outcome === 'success') refresh.resolve(complete);
          else refresh.reject(new Error('Synthetic retired refresh'));
          await drain();
        });
        act(() => jest.advanceTimersByTime(60));
        expect(hook.result.current.auth.isAuthenticated).toBe(false);
        expect(hook.result.current.auth.user).toBeUndefined();
        expect(hook.result.current.enabled).toBe(false);
        expect(mockSetTokenHeader).toHaveBeenCalledWith(undefined);
        expect(mockSetTokenHeader).not.toHaveBeenCalledWith(complete.token);
        expect(mockNavigate).not.toHaveBeenCalled();
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test('tokenUpdated publication queued before logout cannot replace the current token', async () => {
    mockLogin.mockResolvedValue(complete);
    mockLogout.mockReturnValue(deferred<object>().promise);
    const { hook, client } = setup();
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.token).toBe(complete.token);
      act(() =>
        window.dispatchEvent(
          new CustomEvent('tokenUpdated', { detail: 'synthetic-retired-token' }),
        ),
      );
      await act(async () => {
        hook.result.current.auth.logout();
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(mockSetTokenHeader).not.toHaveBeenCalledWith('synthetic-retired-token');
      expect(hook.result.current.auth.token).toBeUndefined();
      expect(hook.result.current.enabled).toBe(false);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('current local login and token update preserve native publication without a Leaf lifetime', async () => {
    mockLogin.mockResolvedValue({
      user: { ...user, provider: 'local' },
      token: 'synthetic-local-token',
    });
    const { hook, client } = setup();
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.user?.provider).toBe('local');
      expect(hook.result.current.auth.isAuthenticated).toBe(true);
      expect(hook.result.current.enabled).toBe(true);
      const identity = capturePublishedAuthIdentity();
      if (!identity) throw new Error('Expected the local login identity to be published');
      act(() =>
        window.dispatchEvent(
          new CustomEvent('tokenUpdated', {
            detail: { token: 'synthetic-local-updated', attempt: identity.attempt, identity },
          }),
        ),
      );
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.token).toBe('synthetic-local-updated');
      expect(mockSetTokenHeader).toHaveBeenCalledWith('synthetic-local-updated');
      expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('a request-level token event cannot authenticate an unknown cold-start user', () => {
    const { hook, client } = setup();
    try {
      act(() =>
        window.dispatchEvent(new CustomEvent('tokenUpdated', { detail: 'synthetic-cold-token' })),
      );
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.isAuthenticated).toBe(false);
      expect(hook.result.current.auth.user).toBeUndefined();
      expect(mockSetTokenHeader).not.toHaveBeenCalledWith('synthetic-cold-token');
      expect(hook.result.current.enabled).toBe(false);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('a request-level token event cannot republish a Leaf user after session lock', async () => {
    mockLogin.mockResolvedValue(complete);
    const { hook, client } = setup();
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.user?.id).toBe('A');
      act(() => lockActiveLeafSession());
      act(() =>
        window.dispatchEvent(new CustomEvent('tokenUpdated', { detail: 'synthetic-locked-token' })),
      );
      act(() => jest.advanceTimersByTime(60));
      expect(mockSetTokenHeader).not.toHaveBeenCalledWith('synthetic-locked-token');
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('late old login cannot replace an already published fresh account through the actual provider', async () => {
    const old = deferred<TLoginResponse>();
    mockLogin
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ user: { ...user, id: 'B' }, token: 'synthetic-B-token' });
    const { hook, client } = setup();
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.user?.id).toBe('B');
      await act(async () => {
        old.resolve(complete);
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.user?.id).toBe('B');
      expect(hook.result.current.auth.token).toBe('synthetic-B-token');
      expect(mockSetTokenHeader).not.toHaveBeenCalledWith(complete.token);
      expect(isLeafSessionCurrent(captureLeafSession('B'))).toBe(true);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('a locked LEAF refresh opens login without restoring access or clearing the lock', async () => {
    window.history.replaceState({}, '', '/c/new');
    mockRefresh.mockResolvedValue(complete);
    const restriction = localStorage.getItem(LEAF_LOCK_STORAGE_KEY);
    const { hook, client } = setup(true);
    try {
      await act(async () => {
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(mockNavigate).toHaveBeenCalledWith(expect.stringContaining('/login'), {
        replace: true,
      });
      expect(hook.result.current.auth.isAuthenticated).toBe(false);
      expect(mockSetTokenHeader).not.toHaveBeenCalledWith(complete.token);
      expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
      expect(localStorage.getItem(LEAF_LOCK_STORAGE_KEY)).toBe(restriction);
    } finally {
      hook.unmount();
      client.clear();
    }
  });

  test.each(['current', 'retired'] as const)(
    '%s startup failure does not revoke refreshed authentication or grant LEAF data access',
    async (lifetime) => {
      // Synthetic startup boundary isolates the actual hook's catch and publication guards.
      const startup = deferred<Awaited<ReturnType<typeof leafStartup.restoreLeafStartup>>>();
      const state = jest.spyOn(leafSession, 'getLeafSessionState').mockReturnValue('uninitialized');
      const canInitialize = jest
        .spyOn(leafSession, 'canInitializeLeafSession')
        .mockReturnValue(true);
      const restore = jest
        .spyOn(leafStartup, 'restoreLeafStartup')
        .mockReturnValue(startup.promise);
      mockRefresh
        .mockResolvedValueOnce(complete)
        .mockReturnValue(deferred<TLoginResponse>().promise);
      window.history.replaceState({}, '', '/c/new');
      const restriction = localStorage.getItem(LEAF_LOCK_STORAGE_KEY);
      const { hook, client } = setup(true);
      let startupSettled = false;
      try {
        await act(async () => {
          await drain();
        });
        expect(restore).toHaveBeenCalledTimes(1);
        expect(restore).toHaveBeenCalledWith(
          'A',
          complete.token,
          expect.any(Number),
          expect.any(Number),
        );
        expect(hook.result.current.auth.isAuthenticated).toBe(true);
        expect(hook.result.current.auth.user?.id).toBe('A');
        expect(hook.result.current.auth.token).toBe(complete.token);
        expect(mockSetTokenHeader).toHaveBeenCalledWith(complete.token);
        expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
        if (lifetime === 'retired') {
          mockLogin.mockResolvedValue({ user: { ...user, id: 'B' }, token: 'synthetic-B-token' });
          await act(async () => {
            hook.result.current.auth.login(credentials);
            await drain();
          });
          act(() => jest.advanceTimersByTime(60));
          expect(hook.result.current.auth.user?.id).toBe('B');
          mockNavigate.mockClear();
          mockSetTokenHeader.mockClear();
        }
        await act(async () => {
          startup.reject(new Error('Synthetic LEAF startup verification failed'));
          startupSettled = true;
          await drain();
        });
        act(() => jest.advanceTimersByTime(60));
        expect(isLeafSessionCurrent(captureLeafSession('A'))).toBe(false);
        if (lifetime === 'current') {
          expect(mockNavigate).not.toHaveBeenCalledWith(
            '/login?redirect_to=%2Fc%2Fnew',
            expect.anything(),
          );
          expect(hook.result.current.auth.isAuthenticated).toBe(true);
          expect(hook.result.current.auth.user?.id).toBe('A');
          expect(hook.result.current.auth.token).toBe(complete.token);
          expect(hook.result.current.auth.recoveryFailed).toBe(true);
          expect(hook.result.current.enabled).toBe(true);
          expect(mockSetTokenHeader).toHaveBeenCalledWith(complete.token);
          expect(localStorage.getItem(LEAF_LOCK_STORAGE_KEY)).toBe(restriction);
          act(() => {
            state.mockReturnValue('locked');
            hook.rerender();
          });
          expect(
            screen.getByRole('button', { name: 'com_ui_leaf_sign_in_again' }),
          ).toBeInTheDocument();
          expect(
            screen.queryByRole('button', { name: 'com_ui_leaf_retry' }),
          ).not.toBeInTheDocument();
          const refreshCount = mockRefresh.mock.calls.length;
          mockLogout.mockResolvedValue({});
          fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_sign_in_again' }));
          await act(async () => {
            await drain();
          });
          act(() => jest.advanceTimersByTime(60));
          await act(async () => {
            await drain();
          });
          expect(mockLogout).toHaveBeenCalledTimes(1);
          expect(mockNavigate).toHaveBeenCalledWith('/login', { replace: true });
          expect(mockRefresh).toHaveBeenCalledTimes(refreshCount);
        } else {
          expect(mockNavigate).not.toHaveBeenCalled();
          expect(mockSetTokenHeader).not.toHaveBeenCalledWith(complete.token);
          expect(hook.result.current.auth.error).toBeUndefined();
          expect(hook.result.current.auth.user?.id).toBe('B');
          expect(hook.result.current.auth.token).toBe('synthetic-B-token');
          expect(hook.result.current.auth.isAuthenticated).toBe(true);
          expect(isLeafSessionCurrent(captureLeafSession('B'))).toBe(true);
        }
      } finally {
        if (!startupSettled) {
          startup.reject(new Error('Synthetic LEAF startup verification abandoned'));
          await act(async () => {
            await drain();
          });
        }
        hook.unmount();
        client.clear();
        restore.mockRestore();
        canInitialize.mockRestore();
        state.mockRestore();
      }
    },
  );

  test('current local silent refresh preserves existing automatic native authentication', async () => {
    mockRefresh.mockResolvedValue({
      user: { ...user, provider: 'local' },
      token: 'synthetic-local-refresh',
    });
    const { hook, client } = setup(true);
    try {
      await act(async () => {
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.user?.provider).toBe('local');
      expect(hook.result.current.auth.isAuthenticated).toBe(true);
      expect(mockSetTokenHeader).toHaveBeenCalledWith('synthetic-local-refresh');
      expect(hook.result.current.enabled).toBe(true);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each([
    ['/c/B', undefined],
    ['/c/B?redirect_to=%2Fc%2Fold', '/c/older'],
  ])('silent refresh on protected %s publishes auth without navigation', async (path, stored) => {
    window.history.replaceState({}, '', path);
    if (stored) sessionStorage.setItem(SESSION_KEY, stored);
    mockRefresh.mockResolvedValue({ user: { ...user, provider: 'local' }, token: 'refresh-token' });
    const { hook, client } = setup(true);
    try {
      await act(async () => {
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(hook.result.current.auth.isAuthenticated).toBe(true);
      expect(hook.result.current.enabled).toBe(true);
      expect(mockSetTokenHeader).toHaveBeenCalledWith('refresh-token');
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(sessionStorage.getItem(SESSION_KEY)).toBe(stored ?? null);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each(['/c/B', '/login'])(
    'delayed refresh publication from %s cannot redirect a newer route',
    async (path) => {
      window.history.replaceState({}, '', path);
      sessionStorage.setItem(SESSION_KEY, '/c/old');
      mockRefresh.mockResolvedValue({
        user: { ...user, provider: 'local' },
        token: 'refresh-token',
      });
      const { hook, client } = setup(true);
      try {
        await act(async () => {
          await drain();
        });
        expect(mockSetTokenHeader).not.toHaveBeenCalled();
        expect(mockSetTokenHeader).not.toHaveBeenCalledWith(complete.token);
        act(() => window.history.replaceState({}, '', '/c/A?view=new#latest'));
        act(() => jest.advanceTimersByTime(60));
        expect(hook.result.current.auth.isAuthenticated).toBe(true);
        expect(mockNavigate).not.toHaveBeenCalled();
        expect(window.location.pathname).toBe('/c/A');
        expect(sessionStorage.getItem(SESSION_KEY)).toBe('/c/old');
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test.each(['/login', '/login/2fa', '/chat/login'])(
    'silent refresh restores a stored deep link only on %s',
    async (path) => {
      window.history.replaceState({}, '', path);
      mockApiBaseUrl.mockReturnValue(path.startsWith('/chat/') ? '/chat' : '');
      sessionStorage.setItem(SESSION_KEY, '/tasks/T?tab=history#detail');
      mockRefresh.mockResolvedValue({
        user: { ...user, provider: 'local' },
        token: 'refresh-token',
      });
      const { hook, client } = setup(true);
      try {
        await act(async () => {
          await drain();
        });
        act(() => jest.advanceTimersByTime(60));
        expect(mockNavigate).toHaveBeenCalledTimes(1);
        expect(mockNavigate).toHaveBeenCalledWith('/tasks/T?tab=history#detail', { replace: true });
        expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
        expect(hook.result.current.auth.isAuthenticated).toBe(true);
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test('a failed login finishes its attempt without publishing an identity', async () => {
    mockLogin.mockRejectedValueOnce(new Error('Synthetic login rejection'));
    const { hook, client } = setup();
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      expect(capturePublishedAuthIdentity()).toBeNull();
      expect(hook.result.current.auth.isAuthenticated).toBe(false);
      expect(hook.result.current.auth.user).toBeUndefined();
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test('a valid two-factor challenge finishes without publishing an authenticated identity', async () => {
    mockLogin.mockResolvedValueOnce({ twoFAPending: true, tempToken: 'synthetic-challenge-token' });
    const { hook, client } = setup();
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      expect(capturePublishedAuthIdentity()).toBeNull();
      expect(hook.result.current.auth.isAuthenticated).toBe(false);
      expect(hook.result.current.auth.user).toBeUndefined();
      expect(mockNavigate).toHaveBeenCalledWith('/login/2fa?tempToken=synthetic-challenge-token', {
        replace: true,
      });
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each([
    ['/login?redirect_to=%2Ftasks%2FT%3Ftab%3Dhistory%23detail', '/tasks/T?tab=history#detail'],
    ['/login?redirect_to=https%3A%2F%2Fevil.invalid', '/assistant'],
    ['/login', '/tasks/stored'],
  ])('explicit login preserves validated deep-link handling on %s', async (path, target) => {
    window.history.replaceState({}, '', path);
    sessionStorage.setItem(SESSION_KEY, '/tasks/stored');
    mockLogin.mockResolvedValue(complete);
    const { hook, client } = setup();
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      act(() => jest.advanceTimersByTime(60));
      expect(mockNavigate).toHaveBeenCalledTimes(1);
      expect(mockNavigate).toHaveBeenCalledWith(target, { replace: true });
      expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
      expect(hook.result.current.auth.isAuthenticated).toBe(true);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each([
    ['missing user', { token: 'synthetic-token' }],
    ['missing token', { user }],
    ['missing 2FA token', { twoFAPending: true }],
    ['missing 2FA setup token', { twoFASetupRequired: true }],
  ] as const)('rejects a successful login response with %s', async (_case, response) => {
    mockLogin.mockResolvedValueOnce(response);
    const { hook, client } = setup();
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      act(() => jest.advanceTimersByTime(500));

      expect(hook.result.current.auth.isAuthenticated).toBe(false);
      expect(hook.result.current.auth.user).toBeUndefined();
      expect(hook.result.current.auth.token).toBeUndefined();
      expect(hook.result.current.auth.error).toBe('com_auth_error_login_unknown');
      expect(capturePublishedAuthIdentity()).toBeNull();
      expect(mockNavigate).not.toHaveBeenCalled();
    } finally {
      hook.unmount();
      client.clear();
    }
  });
  test.each(['success', 'failure'] as const)(
    'explicit logout %s opens login, not a post-login destination',
    async (outcome) => {
      mockLogin.mockResolvedValue(complete);
      if (outcome === 'success') mockLogout.mockResolvedValue({});
      else mockLogout.mockRejectedValue(new Error('Synthetic logout failure'));
      const { hook, client } = setup();
      try {
        await act(async () => {
          hook.result.current.auth.login(credentials);
          await drain();
        });
        act(() => jest.advanceTimersByTime(60));
        mockNavigate.mockClear();
        window.history.replaceState({}, '', '/c/B?redirect_to=%2Ftasks%2Fwrong');
        sessionStorage.setItem(SESSION_KEY, '/tasks/older');
        await act(async () => {
          hook.result.current.auth.logout();
          await drain();
        });
        act(() => jest.advanceTimersByTime(60));
        expect(mockNavigate).toHaveBeenCalledTimes(1);
        expect(mockNavigate).toHaveBeenCalledWith('/login', { replace: true });
        expect(hook.result.current.auth.isAuthenticated).toBe(false);
        expect(hook.result.current.auth.token).toBeUndefined();
        expect(hook.result.current.enabled).toBe(false);
      } finally {
        hook.unmount();
        client.clear();
      }
    },
  );
  test('a queued login error timeout cannot overwrite the replacement login state', async () => {
    mockLogin
      .mockRejectedValueOnce(new Error('Synthetic old login error'))
      .mockResolvedValueOnce({ user: { ...user, id: 'B' }, token: 'synthetic-B-token' });
    const { hook, client } = setup();
    try {
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      await act(async () => {
        hook.result.current.auth.login(credentials);
        await drain();
      });
      act(() => jest.advanceTimersByTime(500));
      expect(hook.result.current.auth.error).toBeUndefined();
      expect(hook.result.current.auth.user?.id).toBe('B');
      expect(hook.result.current.auth.isAuthenticated).toBe(true);
    } finally {
      hook.unmount();
      client.clear();
    }
  });
});
