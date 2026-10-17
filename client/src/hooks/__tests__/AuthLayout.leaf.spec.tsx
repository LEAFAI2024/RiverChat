import { webcrypto } from 'node:crypto';
import { TextEncoder, TextDecoder } from 'node:util';
import { fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RecoilRoot } from 'recoil';
import type { ReactNode, ComponentProps } from 'react';
import * as ReactRuntime from 'react';
import * as JsxRuntime from 'react/jsx-runtime';
import * as QueryRuntime from '@tanstack/react-query';
import * as RecoilRuntime from 'recoil';
import type { LeafContext, TUser } from 'librechat-data-provider';
import AuthLayout from '~/routes/Layouts/Auth';
import { useAuthContext } from '../AuthContext';
import { leafCache } from '~/data-provider/Leaf/cache';
import { getLeafSessionState, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import store from '~/store';

const mockLogin = jest.fn();
const mockLogout = jest.fn();
const mockNativeRefresh = jest.fn();
const mockContext = jest.fn();
const mockSync = jest.fn();
const mockHeader = jest.fn();
const mockNavigate = jest.fn();
let mockAuthHook = useAuthContext;
jest.mock('react-router-dom', () => ({
  useNavigate: () => mockNavigate,
  Outlet: () => <MockProbe />,
}));
jest.mock('~/components/Auth', () => ({ ApiErrorWatcher: () => null }));
jest.mock('~/lib/rum/WithRum', () => ({
  __esModule: true,
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
jest.mock('@librechat/client', () => ({
  Button: ({ variant: _variant, ...props }: ComponentProps<'button'> & { variant?: string }) => (
    <button {...props} />
  ),
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  dataService: {
    login: () => mockLogin(),
    logout: () => mockLogout(),
    getLeafContext: () => mockContext(),
    refreshLeafAccess: (value: object) => mockSync(value),
  },
  request: {
    refreshToken: () => mockNativeRefresh(),
    get: (...args: unknown[]) =>
      args[0] === '/api/auth/leaf/composer' ? Promise.resolve([]) : mockContext(...args),
  },
  setTokenHeader: (token: string | undefined) => mockHeader(token),
  apiBaseUrl: () => '',
}));
jest.mock('~/data-provider', () => ({
  ...jest.requireActual('~/data-provider/Auth/mutations'),
  useGetRole: () => ({ data: null }),
  useGetUserQuery: () => ({ data: undefined, isError: false }),
}));
jest.mock('~/hooks/Config/useClearStates', () => ({ __esModule: true, default: () => jest.fn() }));
jest.mock('~/utils', () => ({
  ...jest.requireActual('~/utils/redirect'),
  clearAllConversationStorage: jest.fn(),
}));
jest.mock('~/store', () => {
  const { atom } = jest.requireActual('recoil');
  return {
    __esModule: true,
    default: {
      user: atom({ key: 'layout-leaf-user', default: undefined }),
      defaultPreset: atom({ key: 'layout-leaf-preset', default: null }),
      queriesEnabled: atom({ key: 'layout-leaf-enabled', default: false }),
    },
  };
});
Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder });
Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder });
const user: TUser = {
  id: 'layout-A',
  provider: 'leaf',
  username: 'synthetic',
  email: 'fixture@example.invalid',
  name: 'Fixture',
  avatar: '',
  role: 'USER',
  createdAt: '',
  updatedAt: '',
};
const complete = { user, token: 'synthetic-token' };
function source(id = user.id): LeafContext {
  return {
    accountId: id,
    cacheKey: Buffer.alloc(32, 7).toString('base64'),
    groups: [],
    room: null,
    cacheMaxAgeMs: 72 * 3600000,
    servedAt: new Date().toISOString(),
    sessionExpiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
  };
}
function MockProbe() {
  const auth = mockAuthHook();
  return (
    <>
      <p>{auth.isAuthenticated ? `Projects ${auth.user?.id}` : 'Login'}</p>
      <button
        onClick={() => auth.login({ email: user.email, password: 'synthetic', provider: 'leaf' })}
      >
        {'Sign in'}
      </button>
      <button onClick={() => auth.logout()}>{'Sign out'}</button>
    </>
  );
}
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  const view = render(
    <RecoilRoot>
      <QueryClientProvider client={client}>
        <AuthLayout />
      </QueryClientProvider>
    </RecoilRoot>,
  );
  return { client, view };
}
beforeEach(() => {
  mockAuthHook = useAuthContext;
  jest.clearAllMocks();
  mockLogin.mockResolvedValue(complete);
  mockLogout.mockResolvedValue({});
  mockNativeRefresh.mockImplementation(() => new Promise(() => {}));
  mockContext.mockImplementation(async () => source());
  mockSync.mockImplementation(async (value: { reason: string; requestId: string }) => ({
    ...value,
    success: true,
    groups: [],
  }));
  window.history.replaceState({}, '', '/projects');
});
afterEach(() => {
  lockActiveLeafSession();
  jest.useRealTimers();
});

test('uninitialized native+bridge startup publishes only verified Leaf and owns open sync without GroupSwitch', async () => {
  expect(getLeafSessionState()).toBe('uninitialized');
  mockNativeRefresh.mockResolvedValue(complete);
  const { client, view } = setup();
  try {
    await waitFor(() => expect(screen.getByText('Projects layout-A')).toBeTruthy());
    expect(mockContext).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/leaf/context'),
      expect.objectContaining({
        headers: { Authorization: 'Bearer synthetic-token' },
        signal: expect.any(AbortSignal),
        timeout: 10000,
      }),
    );
    await waitFor(() =>
      expect(mockSync).toHaveBeenCalledWith(expect.objectContaining({ reason: 'open' })),
    );
    expect(mockSync).toHaveBeenCalledTimes(1);
    expect(leafCache.isUnlocked(user.id)).toBe(true);
  } finally {
    view.unmount();
    client.clear();
  }
});

test('actual AuthLayout owns foreground/reconnect/daily with GroupSwitch absent and cleans up', async () => {
  jest.useFakeTimers();
  const { client, view } = setup();
  try {
    fireEvent.click(screen.getByText('Sign in'));
    await waitFor(() => expect(screen.getByText('Projects layout-A')).toBeTruthy());
    await waitFor(() => expect(mockSync).toHaveBeenCalledTimes(1));
    await act(async () => {
      await mockSync.mock.results[0]?.value;
      await Promise.resolve();
    });
    const openRefreshTime = Date.now();
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(mockSync).toHaveBeenCalledTimes(1);
    // Check immediately before the boundary after the open request is settled,
    // so coalescing cannot masquerade as the twelve-hour cooldown.
    jest.setSystemTime(openRefreshTime + 12 * 60 * 60 * 1000 - 1);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
    });
    expect(mockSync).toHaveBeenCalledTimes(1);
    jest.setSystemTime(openRefreshTime + 12 * 60 * 60 * 1000);
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() =>
      expect(mockSync).toHaveBeenCalledWith(expect.objectContaining({ reason: 'foreground' })),
    );
    await act(async () => {
      await mockSync.mock.results[1]?.value;
      await Promise.resolve();
    });
    const foregroundRefreshTime = Date.now();
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    expect(mockSync).toHaveBeenCalledTimes(2);
    jest.setSystemTime(foregroundRefreshTime + 12 * 60 * 60 * 1000 - 1);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    expect(mockSync).toHaveBeenCalledTimes(2);
    jest.setSystemTime(foregroundRefreshTime + 12 * 60 * 60 * 1000);
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() =>
      expect(mockSync).toHaveBeenCalledWith(expect.objectContaining({ reason: 'reconnect' })),
    );
    await act(async () => {
      await mockSync.mock.results[2]?.value;
      await Promise.resolve();
    });
    jest.setSystemTime(Date.now() + 86400001);
    await act(async () => {
      jest.advanceTimersByTime(60000);
    });
    await waitFor(() =>
      expect(mockSync).toHaveBeenCalledWith(expect.objectContaining({ reason: 'daily' })),
    );
    act(() => lockActiveLeafSession());
    expect(screen.getByRole('alert').textContent).toContain('com_ui_leaf_session_locked');
    expect(leafCache.isUnlocked(user.id)).toBe(false);
    expect(screen.queryByText('Projects layout-A')).toBeNull();
    const count = mockSync.mock.calls.length;
    view.unmount();
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    expect(mockSync).toHaveBeenCalledTimes(count);
  } finally {
    view.unmount();
    client.clear();
  }
});

test('actual global owner expires without GroupSwitch and removes protected outlet', async () => {
  jest.useFakeTimers();
  const context = { ...source(), sessionExpiresAt: new Date(Date.now() + 120000).toISOString() };
  mockContext.mockResolvedValue(context);
  const { client, view } = setup();
  try {
    fireEvent.click(screen.getByText('Sign in'));
    await waitFor(() => expect(screen.getByText('Projects layout-A')).toBeTruthy());
    await waitFor(() => expect(mockSync).toHaveBeenCalledTimes(1));
    await act(async () => {
      jest.advanceTimersByTime(121000);
    });
    expect(screen.getByRole('alert').textContent).toContain('com_ui_leaf_session_locked');
    expect(leafCache.isUnlocked(user.id)).toBe(false);
    expect(screen.queryByText('Projects layout-A')).toBeNull();
  } finally {
    view.unmount();
    client.clear();
  }
});

test('non-Leaf AuthLayout remains usable without context or sync', async () => {
  mockLogin.mockResolvedValue({ user: { ...user, provider: 'local' }, token: 'synthetic-local' });
  const { client, view } = setup();
  try {
    fireEvent.click(screen.getByText('Sign in'));
    await waitFor(() => expect(screen.getByText('Projects layout-A')).toBeTruthy());
    expect(mockContext).not.toHaveBeenCalled();
    expect(mockSync).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    client.clear();
  }
});

/** Simulate a new browser module instance while preserving actual restriction storage.
 * React/Query/Recoil runtimes stay pinned to the renderer; no session state is reset
 * during the scenario. Owned window listeners are removed when that instance closes. */
function reloadSetup() {
  jest.resetModules();
  jest.doMock('react', () => ReactRuntime);
  jest.doMock('react/jsx-runtime', () => JsxRuntime);
  jest.doMock('@tanstack/react-query', () => QueryRuntime);
  jest.doMock('recoil', () => RecoilRuntime);
  jest.doMock('~/store', () => ({ __esModule: true, default: store }));
  jest.doMock('~/data-provider', () => ({
    ...jest.requireActual('~/data-provider/Auth/mutations'),
    useGetRole: () => ({ data: null }),
    useGetUserQuery: () => ({ data: undefined, isError: false }),
  }));
  const additions = jest.spyOn(window, 'addEventListener');
  let Layout!: typeof AuthLayout;
  let registry!: typeof import('~/data-provider/Leaf/session');
  let cache!: typeof import('~/data-provider/Leaf/cache');
  {
    registry = jest.requireActual('~/data-provider/Leaf/session');
    // Jest's retained barrel mock must consume this real reloaded registry too.
    jest.doMock('~/data-provider/Leaf/session', () => registry);
    cache = jest.requireActual('~/data-provider/Leaf/cache');
    const mutations = jest.requireActual('~/data-provider/Auth/mutations');
    jest.doMock('~/data-provider', () => ({
      ...mutations,
      useGetRole: () => ({ data: null }),
      useGetUserQuery: () => ({ data: undefined, isError: false }),
    }));
    mockAuthHook = jest.requireActual('../AuthContext').useAuthContext;
    Layout = jest.requireActual('~/routes/Layouts/Auth').default;
  }
  const owned = [...additions.mock.calls];
  additions.mockRestore();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  const view = render(
    <RecoilRoot>
      <QueryClientProvider client={client}>
        <Layout />
      </QueryClientProvider>
    </RecoilRoot>,
  );
  return {
    registry,
    cache,
    client,
    view,
    close: () => {
      view.unmount();
      client.clear();
      cache.leafCache.lock();
      owned.forEach(([type, listener, options]) =>
        window.removeEventListener(type, listener, options),
      );
      mockAuthHook = useAuthContext;
    },
  };
}

test.each(['explicit-lock', 'malformed', 'storage-unavailable'] as const)(
  'actual reload provider keeps %s restrictive despite successful native refresh',
  async (mode) => {
    const key = 'leaf:session:restriction:v1';
    if (mode === 'malformed') localStorage.setItem(key, '{invalid-json');
    else lockActiveLeafSession();
    const storage =
      mode === 'storage-unavailable'
        ? jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
            throw new Error('Synthetic storage denial');
          })
        : null;
    mockNativeRefresh.mockResolvedValue(complete);
    const instance = reloadSetup();
    try {
      await waitFor(() => expect(mockNativeRefresh).toHaveBeenCalledTimes(1));
      await act(async () => {
        await new Promise((done) => setTimeout(done, 70));
      });
      expect(instance.registry.getLeafSessionState()).toBe('locked');
      expect(screen.queryByText('Projects layout-A')).toBeNull();
      expect(mockContext).not.toHaveBeenCalled();
      expect(mockHeader).not.toHaveBeenCalled();
    } finally {
      instance.close();
      storage?.mockRestore();
      localStorage.removeItem(key);
    }
  },
);

test.each(['mismatch', 'expired', 'transport'] as const)(
  'uninitialized actual reload keeps %s bridge failure separate from auth token publication',
  async (mode) => {
    localStorage.removeItem('leaf:session:restriction:v1');
    mockNativeRefresh.mockResolvedValue(complete);
    if (mode === 'transport') mockContext.mockRejectedValue(new Error('Synthetic offline bridge'));
    else
      mockContext.mockResolvedValue(
        mode === 'mismatch'
          ? source('other-account')
          : { ...source(), sessionExpiresAt: new Date(Date.now() - 1).toISOString() },
      );
    const instance = reloadSetup();
    try {
      await waitFor(() => expect(mockContext).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(instance.registry.getLeafSessionState()).toBe('locked'));
      expect(screen.queryByText('Projects layout-A')).toBeNull();
      expect(mockHeader).toHaveBeenCalledWith(complete.token);
      expect(instance.cache.leafCache.isUnlocked(user.id)).toBe(false);
    } finally {
      instance.close();
    }
  },
);

test('storage-event fallback retires a deferred startup; clearing marker never grants the tab', async () => {
  localStorage.removeItem('leaf:session:restriction:v1');
  mockNativeRefresh.mockResolvedValue(complete);
  let finish!: (context: LeafContext) => void;
  mockContext.mockReturnValue(
    new Promise<LeafContext>((resolve) => {
      finish = resolve;
    }),
  );
  const instance = reloadSetup();
  try {
    await waitFor(() => expect(mockContext).toHaveBeenCalledTimes(1));
    act(() =>
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'leaf:session:restriction:v1',
          newValue: JSON.stringify({
            version: 1,
            accountId: user.id,
            generation: 4,
            nonce: 'synthetic-remote-lock',
          }),
        }),
      ),
    );
    act(() =>
      window.dispatchEvent(
        new StorageEvent('storage', { key: 'leaf:session:restriction:v1', newValue: null }),
      ),
    );
    await act(async () => {
      finish(source());
    });
    expect(instance.registry.getLeafSessionState()).toBe('locked');
    expect(instance.cache.leafCache.isUnlocked(user.id)).toBe(false);
    expect(mockHeader).toHaveBeenCalledWith(complete.token);
  } finally {
    instance.close();
  }
});

test('only complete fresh login restores an explicitly locked reload owner', async () => {
  lockActiveLeafSession();
  mockNativeRefresh.mockResolvedValue(complete);
  const instance = reloadSetup();
  try {
    await waitFor(() => expect(mockNativeRefresh).toHaveBeenCalled());
    expect(instance.registry.getLeafSessionState()).toBe('locked');
    expect(mockContext).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Sign in'));
    await waitFor(() => expect(screen.getByText('Projects layout-A')).toBeTruthy());
    expect(
      instance.registry.isLeafSessionCurrent(instance.registry.captureLeafSession(user.id)),
    ).toBe(true);
    expect(localStorage.getItem('leaf:session:restriction:v1')).toBeNull();
    expect(instance.cache.leafCache.isUnlocked(user.id)).toBe(true);
  } finally {
    instance.close();
  }
});

test('storage failure during bridge await retires startup without withholding the auth token', async () => {
  localStorage.removeItem('leaf:session:restriction:v1');
  mockNativeRefresh.mockResolvedValue(complete);
  let finish!: (context: LeafContext) => void;
  mockContext.mockReturnValue(
    new Promise<LeafContext>((resolve) => {
      finish = resolve;
    }),
  );
  const instance = reloadSetup();
  let storage: jest.SpyInstance | undefined;
  try {
    await waitFor(() => expect(mockContext).toHaveBeenCalledTimes(1));
    storage = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('Synthetic storage denial during await');
    });
    await act(async () => {
      finish(source());
    });
    expect(instance.registry.getLeafSessionState()).toBe('locked');
    expect(instance.cache.leafCache.isUnlocked(user.id)).toBe(false);
    expect(mockHeader).toHaveBeenCalledWith(complete.token);
  } finally {
    storage?.mockRestore();
    instance.close();
  }
});

test('late startup A cannot overwrite logout/new B/new A through actual AuthLayout', async () => {
  localStorage.removeItem('leaf:session:restriction:v1');
  mockNavigate.mockImplementation((to) => {
    if (typeof to === 'string') window.history.replaceState({}, '', to);
  });
  mockNativeRefresh.mockResolvedValue(complete);
  let finish!: (context: LeafContext) => void;
  const old = { ...source(), servedAt: '2026-01-01T00:00:00.000Z' };
  mockContext
    .mockReturnValueOnce(
      new Promise<LeafContext>((resolve) => {
        finish = resolve;
      }),
    )
    .mockImplementation(async () => source());
  mockLogin
    .mockResolvedValueOnce({ user: { ...user, id: 'B' }, token: 'synthetic-B' })
    .mockResolvedValueOnce(complete);
  const instance = reloadSetup();
  try {
    await waitFor(() => expect(mockContext).toHaveBeenCalledTimes(1));
    // Retire anonymous startup through actual logout, then complete new B and new A.
    const begun = jest.spyOn(instance.registry, 'beginLeafSession');
    fireEvent.click(screen.getByRole('button', { name: 'com_nav_log_out' }));
    await waitFor(() => expect(mockLogout).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText('Sign in')).toBeTruthy());
    fireEvent.click(screen.getByText('Sign in'));
    mockContext.mockImplementation(async () => source('B'));
    await waitFor(() => expect(mockLogin).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(begun).toHaveBeenCalled());
    await waitFor(() => expect(instance.registry.getLeafSessionState()).toBe('active'));
    await waitFor(() => expect(screen.getByText('Projects B')).toBeTruthy());
    mockContext.mockImplementation(async () => source());
    fireEvent.click(screen.getByText('Sign in'));
    await waitFor(() => expect(screen.getByText('Projects layout-A')).toBeTruthy());
    await act(async () => {
      finish(old);
    });
    expect(screen.getByText('Projects layout-A')).toBeTruthy();
    expect(
      instance.registry.isLeafSessionCurrent(instance.registry.captureLeafSession(user.id)),
    ).toBe(true);
    expect(
      (await instance.cache.leafCache.read<LeafContext>(user.id, 'context'))?.servedAt,
    ).not.toBe(old.servedAt);
    expect(mockHeader).toHaveBeenLastCalledWith(complete.token);
  } finally {
    instance.close();
  }
});
