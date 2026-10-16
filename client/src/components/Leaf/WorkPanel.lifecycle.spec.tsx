import { webcrypto } from 'node:crypto';
import { TextEncoder, TextDecoder } from 'node:util';
import { serialize, deserialize } from 'node:v8';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { dataService } from 'librechat-data-provider';
import type { ComponentProps, ReactNode } from 'react';
import type { LeafContext } from 'librechat-data-provider';
import { composerTransport, nativeComposer } from '~/data-provider/Leaf/native-composer';
import { LeafLifecycleProvider, useLeafLifecycle } from '~/data-provider/Leaf/provider';
import {
  useLeafComposerReady,
  useNativeComposerScope,
} from '~/data-provider/Leaf/composer-provider';
import { beginLeafSession, lockActiveLeafSession } from '~/data-provider/Leaf/session';
import { leafContextKey } from '~/data-provider/Leaf/hooks';
import { leafCache } from '~/data-provider/Leaf/cache';
import WorkPanel from './WorkPanel';

let mockAccountId = 'A';
const mockLogout = jest.fn();
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({
    user: { id: mockAccountId, provider: 'leaf' },
    isAuthenticated: true,
    logout: mockLogout,
  }),
}));
jest.mock('react-router-dom', () => ({
  useNavigate: () => jest.fn(),
  useParams: () => ({ conversationId: 'new' }),
}));
jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string) => key,
}));
jest.mock('@librechat/client', () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<'button'> & { variant?: string; size?: string }) => <button {...props} />,
  Spinner: () => <svg aria-hidden="true" />,
  Dialog: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  useMediaQuery: () => false,
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder });
Object.defineProperty(globalThis, 'TextDecoder', { value: TextDecoder });
Object.defineProperty(globalThis, 'structuredClone', {
  value: (value: unknown) => deserialize(serialize(value)),
  configurable: true,
});

function source(accountId: string): LeafContext {
  return {
    accountId,
    cacheKey: Buffer.alloc(32, 17).toString('base64'),
    room: { type: 'single', groupIds: ['1'], state: 'READY', updatedAt: new Date().toISOString() },
    groups: [
      {
        groupId: '1',
        name: 'Declared test group',
        roles: [],
        state: 'FRESH',
        lastError: null,
        snapshot: {
          version: 'test-access-version',
          payloadHash: 'test-access-hash',
          payload: '{}',
          capturedAt: new Date().toISOString(),
        },
      },
    ],
    cacheMaxAgeMs: 72 * 3600000,
    sessionExpiresAt: new Date(Date.now() + 3600000).toISOString(),
    servedAt: new Date().toISOString(),
  };
}

function ComposerProbe() {
  const ready = useLeafComposerReady();
  const lease = useNativeComposerScope('new', 'new');
  const { refresh } = useLeafLifecycle(mockAccountId);
  return (
    <textarea
      aria-label="Persistent composer"
      data-refreshing={refresh.isRefreshing}
      disabled={!ready || lease === null}
    />
  );
}

describe('WorkPanel consumes the real persistent account lifecycle', () => {
  let client: QueryClient;
  beforeEach(() => {
    localStorage.clear();
    mockAccountId = 'A';
    beginLeafSession('A');
    client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      logger: { log: console.log, warn: console.warn, error: () => undefined },
    });
    jest.spyOn(dataService, 'getLeafContext').mockImplementation(async () => source(mockAccountId));
    jest.spyOn(dataService, 'refreshLeafAccess').mockImplementation(async (request) => ({
      ...request,
      success: true,
      groups: [],
    }));
    jest.spyOn(composerTransport, 'list').mockResolvedValue([]);
  });
  afterEach(() => {
    act(() => lockActiveLeafSession());
    client.clear();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function page(feature: boolean) {
    return (
      <QueryClientProvider client={client}>
        <LeafLifecycleProvider>
          <ComposerProbe />
          {feature && <WorkPanel onClose={jest.fn()} />}
        </LeafLifecycleProvider>
      </QueryClientProvider>
    );
  }

  async function settled(accountId: string) {
    await waitFor(() => expect(screen.getByLabelText('Persistent composer')).toBeEnabled());
    await waitFor(() => expect(dataService.refreshLeafAccess).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByLabelText('Persistent composer')).toHaveAttribute(
        'data-refreshing',
        'false',
      ),
    );
    await waitFor(() =>
      expect(client.getQueryState(leafContextKey(accountId))?.fetchStatus).toBe('idle'),
    );
    await act(async () => {
      await Promise.resolve();
    });
  }

  test('feature exit and reentry preserve the owner query and never restart composer hydration', async () => {
    const initialize = jest.spyOn(nativeComposer, 'initialize');
    const fixture = render(page(true));
    await settled('A');
    const query = client.getQueryCache().find(leafContextKey('A'));
    const contextReads = jest.mocked(dataService.getLeafContext).mock.calls.length;
    const hydrations = initialize.mock.calls.length;
    const composer = screen.getByLabelText('Persistent composer');
    expect(query?.getObserversCount()).toBe(1);
    expect(screen.getByText('com_ui_leaf_related_saved_only')).toBeVisible();
    fixture.rerender(page(false));
    expect(client.getQueryCache().find(leafContextKey('A'))).toBe(query);
    expect(client.getQueryData(leafContextKey('A'))).toBeDefined();
    expect(screen.getByLabelText('Persistent composer')).toBe(composer);
    expect(composer).toBeEnabled();
    expect(screen.queryByText('com_ui_loading')).toBeNull();
    fixture.rerender(page(true));
    await settled('A');
    expect(client.getQueryCache().find(leafContextKey('A'))).toBe(query);
    expect(query?.getObserversCount()).toBe(1);
    expect(dataService.getLeafContext).toHaveBeenCalledTimes(contextReads);
    expect(initialize).toHaveBeenCalledTimes(hydrations);
    expect(screen.getByLabelText('Persistent composer')).toBe(composer);
    expect(composer).toBeEnabled();
    expect(screen.queryByText('com_ui_loading')).toBeNull();
    fixture.unmount();
  });

  test('account replacement removes the old context and admits only the newly authenticated owner', async () => {
    const fixture = render(page(true));
    await settled('A');
    act(() => {
      mockAccountId = 'B';
      beginLeafSession('B');
    });
    fixture.rerender(page(true));
    await settled('B');
    expect(client.getQueryData(leafContextKey('A'))).toBeUndefined();
    expect(client.getQueryData(leafContextKey('B'))).toMatchObject({ accountId: 'B' });
    expect(leafCache.isUnlocked('A')).toBe(false);
    expect(leafCache.isUnlocked('B')).toBe(true);
    fixture.unmount();
  });

  test('logout locks feature remount until a fresh login authorizes the same account', async () => {
    const first = render(page(true));
    await settled('A');
    act(() => lockActiveLeafSession());
    expect(client.getQueryData(leafContextKey('A'))).toBeUndefined();
    first.unmount();
    const reads = jest.mocked(dataService.getLeafContext).mock.calls.length;
    const second = render(page(true));
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_session_locked');
    expect(screen.queryByLabelText('Persistent composer')).toBeNull();
    expect(dataService.getLeafContext).toHaveBeenCalledTimes(reads);
    act(() => beginLeafSession('A'));
    second.rerender(page(true));
    await settled('A');
    expect(dataService.getLeafContext).toHaveBeenCalledTimes(reads + 2);
    expect(leafCache.isUnlocked('A')).toBe(true);
    second.unmount();
  });

  test('session expiry still removes authoritative context and locks the feature and composer', async () => {
    jest.mocked(dataService.getLeafContext).mockImplementation(async () => ({
      ...source(mockAccountId),
      sessionExpiresAt: new Date(Date.now() + 250).toISOString(),
    }));
    const fixture = render(page(true));
    await settled('A');
    try {
      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_session_locked'),
      );
      expect(client.getQueryData(leafContextKey('A'))).toBeUndefined();
      expect(leafCache.isUnlocked('A')).toBe(false);
      expect(screen.queryByLabelText('Persistent composer')).toBeNull();
    } finally {
      fixture.unmount();
    }
  });
});
