import { webcrypto } from 'node:crypto';
import { renderHook, act } from '@testing-library/react';
import { dataService, QueryKeys } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { CachedLeafContext } from '~/data-provider/Leaf/cache';
import { leafCache } from '~/data-provider/Leaf/cache';
import { useWorkspaceMaster } from './hooks';

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'leaf-account', provider: 'leaf' } }),
}));

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });

it('passes the current tab LEAF room to Master without selecting or creating another room', async () => {
  const queryClient = new QueryClient();
  const context: CachedLeafContext = {
    accountId: 'leaf-account',
    cacheMaxAgeMs: 72 * 3600000,
    sessionExpiresAt: new Date(Date.now() + 86400000).toISOString(),
    servedAt: new Date().toISOString(),
    groups: [
      {
        groupId: 'group-1',
        name: 'Building',
        roles: ['ROLE_MANAGER'],
        state: 'FRESH',
        lastError: null,
        snapshot: {
          capturedAt: new Date().toISOString(),
          version: 'AR-test',
          payloadHash: 'test',
          payload: '{}',
        },
      },
    ],
    room: {
      type: 'single',
      groupIds: ['group-1'],
      state: 'READY',
      updatedAt: new Date().toISOString(),
    },
  };
  const ensure = jest.spyOn(dataService, 'ensureWorkspaceMaster').mockResolvedValue({
    conversation: {
      conversationId: 'master-1',
      title: 'Master',
      description: 'Coordinate',
      descriptionRevision: 1,
      isMaster: true,
    },
  });
  try {
    await leafCache.unlock(
      'leaf-account',
      Buffer.from(webcrypto.getRandomValues(new Uint8Array(32))).toString('base64'),
    );
    queryClient.setQueryData([QueryKeys.leafContext, 'leaf-account'], context);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result, unmount } = renderHook(() => useWorkspaceMaster(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync(undefined);
    });
    expect(ensure).toHaveBeenCalledWith({ leafRoom: { type: 'single', groupIds: ['group-1'] } });
    await act(async () => {
      await result.current.mutateAsync({ agentId: 'agent_saved' });
    });
    expect(ensure).toHaveBeenLastCalledWith({
      agentId: 'agent_saved',
      leafRoom: { type: 'single', groupIds: ['group-1'] },
    });
    expect(queryClient.getQueryData([QueryKeys.leafContext, 'leaf-account'])).toEqual(context);
    unmount();
  } finally {
    ensure.mockRestore();
    leafCache.lock();
    queryClient.clear();
  }
});
