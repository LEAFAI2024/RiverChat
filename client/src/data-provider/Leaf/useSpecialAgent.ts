import { z } from 'zod';
import { atom, useSetAtom } from 'jotai';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MutationKeys, QueryKeys, dataService } from 'librechat-data-provider';
import useNavigateToConvo, { supersedeNavigation } from '~/hooks/Conversations/useNavigateToConvo';
import { captureLeafSession, isLeafSessionCurrent } from './session';
import { getNewConversationDraftToken } from '~/utils';
import { useAuthContext } from '~/hooks/AuthContext';
import { getLeafRequestRoom } from './requestRoom';

export const activeSpecialAgentAtom = atom<{
  accountId: string;
  agentId: string;
  conversationId: string;
} | null>(null);

let generation = 0;
const resolution = z.union([
  z.object({ kind: z.literal('master') }),
  z.object({ conversationId: z.string().uuid() }),
]);
export function cancelSpecialAgentOpening() {
  supersedeNavigation();
  return ++generation;
}
export const isAssistantOpeningCurrent = (attempt: number) => attempt === generation;

export default function useSpecialAgent() {
  const { user } = useAuthContext();
  const client = useQueryClient();
  const { navigateToConvo } = useNavigateToConvo();
  const setActive = useSetAtom(activeSpecialAgentAtom);
  const resolve = useMutation({
    mutationKey: [MutationKeys.resolveLeafSpecialConversation],
    mutationFn: dataService.resolveLeafSpecialConversation,
    onSuccess: () =>
      client.invalidateQueries({ queryKey: [QueryKeys.allConversations], refetchType: 'none' }),
  });
  return async (agentId: string, afterNavigation?: (navigate: () => void) => void) => {
    if (user?.provider !== 'leaf') return false;
    supersedeNavigation();
    const attempt = ++generation;
    const route = window.location.href;
    const draft = getNewConversationDraftToken(0);
    const stillWanted = () =>
      attempt === generation &&
      window.location.href === route &&
      getNewConversationDraftToken(0) === draft;
    const session = captureLeafSession(user.id);
    const selected = getLeafRequestRoom(client, user);
    if (!selected) throw new Error('ROOM_SELECTION_REQUIRED');
    const room = { type: selected.type, groupIds: selected.groupIds };
    const isCurrentOpening = () => {
      const latest = getLeafRequestRoom(client, user);
      return (
        stillWanted() &&
        isLeafSessionCurrent(session) &&
        latest?.type === room.type &&
        latest.groupIds.length === room.groupIds.length &&
        room.groupIds.every((id) => latest.groupIds.includes(id))
      );
    };
    try {
      const response = await resolve.mutateAsync({ agentId, room });
      if (!isCurrentOpening()) return true;
      const result = resolution.parse(response);
      if ('kind' in result) {
        const openMaster = () => {
          if (isCurrentOpening()) {
            window.dispatchEvent(new Event('leaf:open-master'));
          }
        };
        if (afterNavigation) afterNavigation(openMaster);
        else openMaster();
        return true;
      }
      if (!result?.conversationId) throw new Error('SPECIAL_AGENT_CONVERSATION_UNAVAILABLE');
      const conversation = await dataService.getConversationById(result.conversationId);
      if (!isCurrentOpening()) return true;
      const openConversation = () => {
        if (!isCurrentOpening()) return;
        setActive({ accountId: user.id, agentId, conversationId: result.conversationId });
        navigateToConvo(conversation);
      };
      if (afterNavigation) afterNavigation(openConversation);
      else openConversation();
      return true;
    } catch (error) {
      // An obsolete selection must not display an error over the current Agent.
      // Failures of the current selection still reach its normal error surface.
      if (!isCurrentOpening()) return true;
      throw error;
    }
  };
}
