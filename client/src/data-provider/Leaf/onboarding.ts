import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MutationKeys, QueryKeys, dataService } from 'librechat-data-provider';
import type { TUser } from 'librechat-data-provider';

export function useCompleteLeafWorkspaceSetup() {
  const queryClient = useQueryClient();
  return useMutation(
    [MutationKeys.completeLeafWorkspaceSetup],
    () => dataService.completeLeafWorkspaceSetup(),
    {
      onSuccess: () => {
        queryClient.setQueryData<TUser>([QueryKeys.user], (user) =>
          user ? { ...user, leafWorkspaceSetupStatus: 'complete' } : user,
        );
      },
    },
  );
}
