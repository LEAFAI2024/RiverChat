import { dataService, QueryKeys } from 'librechat-data-provider';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  WorkspaceDescriptionInput,
  WorkspaceDispatchInput,
  WorkspaceMasterInput,
} from 'librechat-data-provider';
import { getLeafRequestRoom } from '~/data-provider/Leaf/requestRoom';
import { useAuthContext } from '~/hooks/AuthContext';

export function useWorkspaceSettings() {
  const { user } = useAuthContext();
  return useQuery({
    queryKey: [QueryKeys.workspaceSettings, user?.id],
    queryFn: () => dataService.getWorkspaceSettings(),
    enabled: !!user?.id,
    retry: false,
  });
}

export function useWorkspaceMaster() {
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  return useMutation({
    mutationKey: [QueryKeys.workspaceMaster, user?.id],
    retry: false,
    mutationFn: (input?: Pick<WorkspaceMasterInput, 'agentId'>) =>
      dataService.ensureWorkspaceMaster({
        ...input,
        leafRoom: getLeafRequestRoom(queryClient, user),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries([QueryKeys.workspaceWindows, user?.id]);
      void queryClient.invalidateQueries([QueryKeys.workspaceSettings, user?.id]);
    },
  });
}

export function useWorkspaceWindows(search: string) {
  const { user } = useAuthContext();
  return useInfiniteQuery({
    queryKey: [QueryKeys.workspaceWindows, user?.id, search],
    queryFn: ({ pageParam }) => dataService.listWorkspaceWindows({ search, cursor: pageParam }),
    getNextPageParam: (page) => page.nextCursor,
    enabled: !!user?.id,
    retry: false,
  });
}

export function useWorkspaceDescription() {
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  return useMutation({
    retry: false,
    mutationFn: ({
      conversationId,
      description,
      revision,
    }: WorkspaceDescriptionInput & { conversationId: string }) =>
      dataService.updateWorkspaceDescription(conversationId, { description, revision }),
    onSuccess: () => queryClient.invalidateQueries([QueryKeys.workspaceWindows, user?.id]),
    onError: () => {
      void queryClient.invalidateQueries([QueryKeys.workspaceWindows, user?.id]);
    },
  });
}

export function useWorkspaceDispatch() {
  const queryClient = useQueryClient();
  const { user } = useAuthContext();
  return useMutation({
    mutationKey: [QueryKeys.workspaceDispatch, user?.id],
    mutationFn: (request: WorkspaceDispatchInput) => dataService.dispatchWorkspaceWork(request),
    retry: false,
    onSuccess: () => {
      void queryClient.invalidateQueries([QueryKeys.workspaceWindows, user?.id]);
    },
  });
}

export function useWorkspacePreparation() {
  return useMutation({
    retry: false,
    mutationFn: async (conversationId: string) => {
      let cursor: string | undefined;
      const visited = new Set<string>();
      for (;;) {
        const page = await dataService.listWorkspaceWindows({ cursor });
        const conversation = page.items.find((item) => item.conversationId === conversationId);
        if (conversation) return conversation;
        if (!page.nextCursor) throw new Error('WORKSPACE_TARGET_NOT_FOUND');
        if (visited.has(page.nextCursor)) throw new Error('WORKSPACE_CURSOR_REPEATED');
        visited.add(page.nextCursor);
        cursor = page.nextCursor;
      }
    },
  });
}
