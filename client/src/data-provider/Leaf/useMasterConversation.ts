import { useEffect, useRef, useState } from 'react';
import { useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { dataService, resolveModelSpecEndpoint } from 'librechat-data-provider';
import {
  activeSpecialAgentAtom,
  cancelSpecialAgentOpening,
  isAssistantOpeningCurrent,
} from './useSpecialAgent';
import { bootstrapMasterConversation, masterConversationKey } from './masterBootstrap';
import useNavigateToConvo from '~/hooks/Conversations/useNavigateToConvo';
import { captureLeafSession, isLeafSessionCurrent } from './session';
import { getNewConversationDraftToken } from '~/utils';
import { useGetStartupConfig } from '~/data-provider';
import { useAuthContext } from '~/hooks/AuthContext';
import { getLeafRequestRoom } from './requestRoom';

/** Every Master entry uses the same server-bound identity and guarded opening path. */
export default function useMasterConversation(
  onNavigate: () => void,
  onError?: () => void,
  navigation?: { replace: boolean },
  options?: { allowBootstrap?: boolean },
) {
  const { user } = useAuthContext();
  const queryClient = useQueryClient();
  const { data: startupConfig } = useGetStartupConfig();
  const { navigateToConvo } = useNavigateToConvo();
  const setSpecial = useSetAtom(activeSpecialAgentAtom);
  const [openError, setOpenError] = useState(false);
  const [opening, setOpening] = useState(false);
  const openGeneration = useRef(0);
  useEffect(
    () => () => {
      openGeneration.current++;
    },
    [],
  );
  const open = async () => {
    const intent = cancelSpecialAgentOpening();
    setSpecial(null);
    if (!user || user.provider !== 'leaf') return;
    const generation = ++openGeneration.current;
    const initialLocation = window.location.href;
    const initialDraftToken = getNewConversationDraftToken(0);
    const stillWanted = () =>
      isAssistantOpeningCurrent(intent) &&
      generation === openGeneration.current &&
      window.location.href === initialLocation &&
      getNewConversationDraftToken(0) === initialDraftToken;
    const session = captureLeafSession(user.id);
    const selected = getLeafRequestRoom(queryClient, user);
    if (!selected) {
      setOpenError(true);
      onError?.();
      return;
    }
    const room = { type: selected.type, groupIds: selected.groupIds };
    setOpenError(false);
    setOpening(true);
    try {
      const result = await dataService.resolveLeafMasterConversation(room);
      if (!stillWanted() || !isLeafSessionCurrent(session)) return;
      const current = getLeafRequestRoom(queryClient, user);
      if (
        !current ||
        current.type !== room.type ||
        current.groupIds.length !== room.groupIds.length ||
        !room.groupIds.every((id) => current.groupIds.includes(id))
      )
        throw new Error('MASTER_SCOPE_CHANGED');
      if (result.conversationId) {
        queryClient.setQueryData(masterConversationKey(user.id, room), result);
        const conversation = await dataService.getConversationById(result.conversationId);
        if (!stillWanted() || !isLeafSessionCurrent(session)) return;
        const latest = getLeafRequestRoom(queryClient, user);
        if (
          !latest ||
          latest.type !== room.type ||
          latest.groupIds.length !== room.groupIds.length ||
          !room.groupIds.every((id) => latest.groupIds.includes(id))
        )
          throw new Error('MASTER_SCOPE_CHANGED');
        if (navigation) navigateToConvo(conversation, navigation);
        else navigateToConvo(conversation);
        onNavigate();
      } else {
        if (options?.allowBootstrap === false) throw new Error('MASTER_CONVERSATION_UNAVAILABLE');
        const specs = startupConfig?.modelSpecs;
        const spec = specs?.enforce && specs.list?.length === 1 ? specs.list[0] : undefined;
        const model = spec?.preset.model;
        if (
          !spec ||
          resolveModelSpecEndpoint(spec) !== 'openAI' ||
          typeof model !== 'string' ||
          !model
        )
          throw new Error('MASTER_MODEL_UNAVAILABLE');
        const created = await bootstrapMasterConversation(room, model);
        if (!stillWanted() || !isLeafSessionCurrent(session)) return;
        const claimed = await dataService.claimLeafMasterConversation(
          room,
          created.conversationId!,
        );
        if (!stillWanted() || !isLeafSessionCurrent(session)) return;
        queryClient.setQueryData(masterConversationKey(user.id, room), claimed);
        const target =
          claimed.conversationId === created.conversationId
            ? created
            : await dataService.getConversationById(claimed.conversationId);
        if (!stillWanted() || !isLeafSessionCurrent(session)) return;
        const latest = getLeafRequestRoom(queryClient, user);
        if (
          !latest ||
          latest.type !== room.type ||
          latest.groupIds.length !== room.groupIds.length ||
          !room.groupIds.every((id) => latest.groupIds.includes(id))
        )
          throw new Error('MASTER_SCOPE_CHANGED');
        if (navigation) navigateToConvo(target, navigation);
        else navigateToConvo(target);
        onNavigate();
      }
    } catch {
      const latest = getLeafRequestRoom(queryClient, user);
      if (
        stillWanted() &&
        isLeafSessionCurrent(session) &&
        latest &&
        latest.type === room.type &&
        latest.groupIds.length === room.groupIds.length &&
        room.groupIds.every((id) => latest.groupIds.includes(id))
      ) {
        setOpenError(true);
        onError?.();
      }
    } finally {
      if (generation === openGeneration.current) setOpening(false);
    }
  };

  return { open, opening, openError, setOpenError };
}
