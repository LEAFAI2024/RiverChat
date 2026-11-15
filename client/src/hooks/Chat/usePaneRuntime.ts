import { useAtomValue } from 'jotai';
import { submissionByIndex } from '@librechat/chat/react';
import useResumeOnLoad from '~/hooks/SSE/useResumeOnLoad';
import useAdaptiveSSE from '~/hooks/SSE/useAdaptiveSSE';
import useQueuedTurnReveal from './useQueuedTurnReveal';
import useChatHelpers from './useChatHelpers';
import useQueueDrain from './useQueueDrain';

/**
 * Mount once per independently owned pane after the host has authorized and loaded the matching
 * conversation. The host must reserve an index distinct from every other mounted pane, populate
 * that pane's conversation state, and remount this hook when its authenticated scope changes.
 * This hook does not authorize requests or confirm server-side persistence.
 */
export default function usePaneRuntime({
  index,
  conversationId,
  messagesReady,
  ensureLatest,
}: {
  index: number;
  conversationId: string;
  messagesReady: boolean;
  ensureLatest?: () => Promise<boolean>;
}) {
  const submission = useAtomValue(submissionByIndex(index));
  const chat = useChatHelpers(index, conversationId, ensureLatest);
  useAdaptiveSSE(submission, chat, false, index);
  useResumeOnLoad(conversationId, chat.getMessages, index, messagesReady);
  const revealQueuedTurn = useQueuedTurnReveal(conversationId, index);
  useQueueDrain(index, conversationId, chat.ask, revealQueuedTurn);
  return { chat, submission };
}
