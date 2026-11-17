import { useQuery } from '@tanstack/react-query';
import { dataService, QueryKeys } from 'librechat-data-provider';
import { useLeafContext, useLeafConversationRoom } from '~/data-provider/Leaf/hooks';
import { useAuthContext } from '~/hooks';

export default function useFilexGrant(enabled: boolean, conversationId?: string) {
  const { user, token } = useAuthContext();
  const accountId = enabled && user?.provider === 'leaf' && token ? user.id : '';
  const context = useLeafContext(accountId);
  const bound = !!conversationId && conversationId !== 'new';
  const roomQuery = useLeafConversationRoom(
    accountId,
    conversationId,
    !!accountId && !!context.data && !context.locked,
  );
  const room = bound ? roomQuery.data : context.data?.room;
  const groupId = room?.type === 'single' && room.state === 'READY' ? room.groupIds[0] : undefined;
  const ready =
    !!accountId && !!groupId && !context.locked && !context.isError && !roomQuery.isError;
  const session = useQuery(
    [QueryKeys.filexNativeSession, accountId, groupId],
    () => {
      if (!groupId) throw new Error('FILEX_GROUP_REQUIRED');
      return dataService.getFilexNativeSession(groupId);
    },
    { enabled: ready, retry: false, cacheTime: 0, refetchOnWindowFocus: true },
  );
  return {
    allowed:
      ready &&
      session.isSuccess &&
      session.data.status === 'ready' &&
      session.data.groupId === groupId,
    loading: ready && session.isLoading,
  };
}
