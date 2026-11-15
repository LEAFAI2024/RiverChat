import { useRef } from 'react';
import type { NavigateFunction } from 'react-router-dom';
import {
  captureAuthAttempt,
  captureLeafSession,
  isAuthAttemptCurrent,
  isLeafSessionCurrent,
} from '~/data-provider/Leaf/session';
import { getDefaultChatDestination } from '~/utils/redirect';

export function captureArchiveSession(accountId?: string, provider?: string) {
  return { attempt: captureAuthAttempt(), leaf: provider === 'leaf' && accountId ? captureLeafSession(accountId) : null };
}

export function isArchiveSessionCurrent(session: ReturnType<typeof captureArchiveSession>) {
  return isAuthAttemptCurrent(session.attempt) && (!session.leaf || isLeafSessionCurrent(session.leaf));
}

/** Track route transitions as well as the ID, including A → B → A. */
export function useConversationRouteRevision(id: string | null | undefined) {
  const current = useRef({ id, revision: 0 });
  if (current.current.id !== id) {
    current.current = { id, revision: current.current.revision + 1 };
  }
  return current;
}

/** Leave a removed chat without starting a new LEAF conversation. */
export function leaveRemovedChat(
  provider: string | undefined,
  navigate: NavigateFunction,
  newConversation: () => void,
) {
  if (!provider) return;
  if (provider !== 'leaf') newConversation();
  if (provider === 'leaf') {
    navigate(getDefaultChatDestination(provider), {
      replace: true,
      state: { existingMasterOnly: true },
    });
  } else {
    navigate(getDefaultChatDestination(provider), { replace: true });
  }
}

export const leaveArchivedChat = leaveRemovedChat;
