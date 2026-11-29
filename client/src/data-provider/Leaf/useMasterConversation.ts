import { useCallback, useEffect, useRef, useState } from 'react';
import { useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { dataService } from 'librechat-data-provider';
import {
  activeSpecialAgentAtom,
  cancelSpecialAgentOpening,
  isAssistantOpeningCurrent,
} from './useSpecialAgent';
import { bootstrapMasterConversation, masterConversationKey } from './masterBootstrap';
import useNavigateToConvo from '~/hooks/Conversations/useNavigateToConvo';
import { captureLeafSession, isLeafSessionCurrent } from './session';
import { getNewConversationDraftToken } from '~/utils';
import { useAuthContext } from '~/hooks/AuthContext';
import { getLeafRequestRoom } from './requestRoom';

const knownMasterOpenErrors = new Set([
  'MASTER_AGENT_CONFIGURATION_UNAVAILABLE',
  'MASTER_AGENT_CONFIGURATION_MISMATCH',
  'MASTER_AGENT_DENIED',
  'MASTER_MODEL_DENIED',
  'MASTER_BOOTSTRAP_UNAVAILABLE',
  'MASTER_BOOTSTRAP_COMPENSATION_FAILED',
  'MASTER_BOOTSTRAP_RECONCILIATION_REQUIRED',
  'LEAF_MODEL_POLICY_REQUIRED',
]);

function getMasterOpenErrorCode(error: unknown): string {
  if (error instanceof Error && knownMasterOpenErrors.has(error.message)) return error.message;
  if (!error || typeof error !== 'object') return 'MASTER_OPEN_FAILED';
  const response = (error as { response?: { data?: { error_code?: unknown } } }).response;
  const code = response?.data?.error_code;
  return typeof code === 'string' && knownMasterOpenErrors.has(code) ? code : 'MASTER_OPEN_FAILED';
}

/** Every Master entry uses the same server-bound identity and guarded opening path. */
export default function useMasterConversation(
  onNavigate: () => void,
  onError?: () => void,
  navigation?: { replace: boolean },
  options?: { allowBootstrap?: boolean },
) {
  const { user } = useAuthContext();
  const queryClient = useQueryClient();
  const { navigateToConvo } = useNavigateToConvo();
  const setSpecial = useSetAtom(activeSpecialAgentAtom);
  const [openErrorCode, setOpenErrorCode] = useState<string>();
  const [opening, setOpening] = useState(false);
  const setOpenError = useCallback(
    (failed: boolean) => setOpenErrorCode(failed ? 'MASTER_OPEN_FAILED' : undefined),
    [],
  );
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
      setOpenErrorCode('MASTER_SCOPE_UNAVAILABLE');
      onError?.();
      return;
    }
    const room = { type: selected.type, groupIds: selected.groupIds };
    setOpenErrorCode(undefined);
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
        const created = await bootstrapMasterConversation(selected);
        if (!stillWanted() || !isLeafSessionCurrent(session)) return;
        queryClient.setQueryData(masterConversationKey(user.id, room), {
          conversationId: created.conversationId,
        });
        const target = created;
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
    } catch (error) {
      const latest = getLeafRequestRoom(queryClient, user);
      if (
        stillWanted() &&
        isLeafSessionCurrent(session) &&
        latest &&
        latest.type === room.type &&
        latest.groupIds.length === room.groupIds.length &&
        room.groupIds.every((id) => latest.groupIds.includes(id))
      ) {
        setOpenErrorCode(getMasterOpenErrorCode(error));
        onError?.();
      }
    } finally {
      if (generation === openGeneration.current) setOpening(false);
    }
  };

  return { open, opening, openError: !!openErrorCode, openErrorCode, setOpenError };
}
