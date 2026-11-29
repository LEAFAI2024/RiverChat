import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QueryKeys, dataService, type TUser } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { useCompleteLeafWorkspaceSetup } from './onboarding';

describe('useCompleteLeafWorkspaceSetup', () => {
  it('persists through the API and updates the shared authenticated user cache', async () => {
    const user: TUser = {
      id: 'leaf-user',
      provider: 'leaf',
      username: 'leaf-user',
      email: 'leaf-user@example.invalid',
      name: 'Leaf User',
      avatar: '',
      role: 'USER',
      leafWorkspaceSetupStatus: 'required',
      createdAt: '',
      updatedAt: '',
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const complete = jest
      .spyOn(dataService, 'completeLeafWorkspaceSetup')
      .mockResolvedValue({ updated: true, leafWorkspaceSetupStatus: 'complete' });
    client.setQueryData([QueryKeys.user], user);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const hook = renderHook(() => useCompleteLeafWorkspaceSetup(), { wrapper });

    try {
      await act(async () => {
        await hook.result.current.mutateAsync();
      });

      expect(complete).toHaveBeenCalledTimes(1);
      expect(client.getQueryData<TUser>([QueryKeys.user])).toEqual({
        ...user,
        leafWorkspaceSetupStatus: 'complete',
      });
    } finally {
      hook.unmount();
      client.clear();
      complete.mockRestore();
    }
  });
});
