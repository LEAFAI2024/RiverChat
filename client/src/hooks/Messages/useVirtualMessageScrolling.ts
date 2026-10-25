import { useCallback, useEffect, useRef } from 'react';
import { useAtomValue } from 'jotai';
import type { TMessage } from 'librechat-data-provider';
import type { MutableRefObject } from 'react';
import { useMessagesConversation, useMessagesSubmission } from '~/Providers';
import { autoScrollAtom } from '~/store/autoScroll';

export type ThreadScrollControl = {
  toLatest: () => void;
  cancel: () => void;
  resume: () => void;
  followIfPinned: () => void;
};

/** The virtualizer owns positioning; the host only forwards explicit navigation and new sends. */
export default function useVirtualMessageScrolling(
  _messages: TMessage[] | null | undefined,
  scrollControlRef: MutableRefObject<ThreadScrollControl | null>,
) {
  const { conversation } = useMessagesConversation();
  const { isSubmitting, setAbortScroll } = useMessagesSubmission();
  const autoScroll = useAtomValue(autoScrollAtom);
  const scrollableRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const wasSubmitting = useRef(false);
  useEffect(() => {
    if (autoScroll && isSubmitting && !wasSubmitting.current) {
      if (!scrollControlRef.current) return;
      setAbortScroll(false);
      scrollControlRef.current.toLatest();
    }
    wasSubmitting.current = isSubmitting;
  }, [_messages, autoScroll, isSubmitting, scrollControlRef, setAbortScroll]);
  const handleSmoothToRef = useCallback(
    () => scrollControlRef.current?.toLatest(),
    [scrollControlRef],
  );
  return {
    conversation,
    contentRef,
    scrollableRef,
    messagesEndRef,
    scrollControlRef,
    scrollToBottom: handleSmoothToRef,
    debouncedHandleScroll: undefined,
    handleNearBottomChange: undefined,
  };
}
