import { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useAtomValue } from 'jotai';
import { Button } from '@librechat/client';
import { Constants } from 'librechat-data-provider';
import { useIsSubmitting } from '@librechat/chat/react';
import type { TMessage } from 'librechat-data-provider';
import type { CSSProperties } from 'react';
import {
  useLocalize,
  useScreenshot,
  useScrollbarGutter,
  useMessageScrolling,
  useConversationSeen,
} from '~/hooks';
import { MessagePartsHostProvider, appMessagePartsHost } from '~/Providers/MessagePartsHostContext';
import { MessagesViewProvider, useChatContext, useFileMapContext } from '~/Providers';
import { RowMountProvider, useProgressiveRowMount } from '~/hooks/Messages';
import { useChatSurface } from '~/components/Chat/Subagents/surface';
import useThreadRows from '~/hooks/Messages/useThreadRows';
import PendingSteers from './Content/Parts/PendingSteers';
import { FLAT_THREAD, ThreadList } from './Thread';
import { fontSizeAtom } from '~/store/fontSize';
import MultiMessage from './MultiMessage';

function getWheelDistance(deltaY: number, deltaMode: number, pageHeight: number): number {
  if (deltaMode === WheelEvent.DOM_DELTA_LINE) {
    return Math.abs(deltaY * 40);
  }
  if (deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return Math.abs(deltaY * pageHeight);
  }
  return Math.abs(deltaY);
}
import ScrollButton from './ScrollButton';
import PendingTurn from './PendingTurn';
import MessageNav from './MessageNav';
import { cn } from '~/utils';

function MessagesViewContent({
  messagesTree: _messagesTree,
  messages,
  olderMessages,
}: {
  messagesTree?: TMessage[] | null;
  messages?: TMessage[] | null;
  olderMessages?: OlderMessages;
}) {
  const localize = useLocalize();
  const fontSize = useAtomValue(fontSizeAtom);
  const { screenshotTargetRef } = useScreenshot();
  const [currentEditId, setCurrentEditId] = useState<number | string | null>(-1);
  const isEditing = currentEditId != null && currentEditId !== -1;
  const isEditingRef = useRef(isEditing);
  isEditingRef.current = isEditing;
  const [isPrepending, setIsPrepending] = useState(false);
  const underfilledAttemptRef = useRef<string | null>(null);
  const previousScrollTopRef = useRef<number | null>(null);
  const pointerScrollingRef = useRef(false);
  const touchYRef = useRef<number | null>(null);
  const beforePrepend = useRef<{
    height: number;
    firstId?: string;
    conversationId?: string;
    completedOlderRequest: number;
    anchors: Array<{ element: HTMLElement; documentOffset: number }>;
  } | null>(null);
  const beforeNewerPage = useRef<{ height: number; completedRequest: number } | null>(null);

  const {
    conversation,
    contentRef,
    scrollableRef,
    messagesEndRef,
    handleSmoothToRef,
    debouncedHandleScroll,
    handleNearBottomChange,
  } = useMessageScrolling(_messagesTree);

  useScrollbarGutter(scrollableRef);
  const { conversationId } = conversation ?? {};

  const { index, latestMessageId, latestMessageDepth, messagesKey } = useChatContext();
  const renderedConversationId =
    _messagesTree?.[0]?.conversationId ?? (messagesKey || conversationId);

  useEffect(() => {
    underfilledAttemptRef.current = null;
  }, [conversationId, renderedConversationId]);

  useLayoutEffect(() => {
    const snapshot = beforePrepend.current;
    const scrollable = scrollableRef.current;
    if (!snapshot || !scrollable) return;
    if (snapshot.conversationId !== messages?.[0]?.conversationId) {
      beforePrepend.current = null;
      setIsPrepending(false);
      return;
    }
    if (snapshot.firstId === messages?.[0]?.messageId) return;
    if (snapshot.firstId && !messages?.some((message) => message.messageId === snapshot.firstId)) {
      beforePrepend.current = null;
      setIsPrepending(false);
      return;
    }
    const liveAnchor = snapshot.anchors
      .map(({ element, documentOffset }) => {
        const replacement = element.id ? document.getElementById(element.id) : null;
        let liveElement: HTMLElement | null = null;
        if (element.isConnected && scrollable.contains(element)) {
          liveElement = element;
        } else if (replacement && scrollable.contains(replacement)) {
          liveElement = replacement;
        }
        return liveElement ? { element: liveElement, documentOffset } : null;
      })
      .find((anchor) => anchor != null);
    if (liveAnchor) {
      const offset = liveAnchor.element.getBoundingClientRect().top + scrollable.scrollTop;
      scrollable.scrollTop += offset - liveAnchor.documentOffset;
    } else if (snapshot.anchors.length === 0) {
      // In non-virtualized/test renderers there may be no measurable row at all. Only use the
      // height delta in that case; with a captured anchor, cache eviction makes net height unsafe.
      scrollable.scrollTop += scrollable.scrollHeight - snapshot.height;
    }
    beforePrepend.current = null;
    setIsPrepending(false);
  }, [messages, scrollableRef, renderedConversationId]);

  useEffect(() => {
    if (
      olderMessages?.loadOlderError ||
      (beforePrepend.current &&
        beforePrepend.current.conversationId !== messages?.[0]?.conversationId)
    ) {
      beforePrepend.current = null;
      setIsPrepending(false);
    }
  }, [messages, olderMessages?.loadOlderError]);

  useEffect(() => {
    const snapshot = beforePrepend.current;
    if (
      isPrepending &&
      snapshot &&
      (olderMessages?.completedOlderRequest ?? 0) > snapshot.completedOlderRequest &&
      snapshot.firstId === messages?.[0]?.messageId
    ) {
      beforePrepend.current = null;
      setIsPrepending(false);
    }
  }, [isPrepending, messages, olderMessages?.completedOlderRequest]);

  const loadOlderPage = olderMessages?.loadOlder;
  const completedOlderRequest = olderMessages?.completedOlderRequest ?? 0;
  const loadOlder = useCallback((): boolean => {
    const scrollable = scrollableRef.current;
    if (isEditingRef.current || beforePrepend.current || !scrollable || !loadOlderPage?.()) {
      return false;
    }
    const viewport = scrollable.getBoundingClientRect();
    const anchors: Array<{ element: HTMLElement; documentOffset: number }> = [];
    for (const element of scrollable.querySelectorAll<HTMLElement>('.message-render[id]')) {
      const row = element.getBoundingClientRect();
      if (row.bottom <= viewport.top || row.top >= viewport.bottom) continue;
      anchors.push({ element, documentOffset: row.top + scrollable.scrollTop });
    }
    beforePrepend.current = {
      height: scrollable.scrollHeight,
      firstId: messages?.[0]?.messageId,
      conversationId: messages?.[0]?.conversationId ?? undefined,
      completedOlderRequest,
      anchors,
    };
    setIsPrepending(true);
    return true;
  }, [completedOlderRequest, loadOlderPage, messages, scrollableRef]);

  const loadNewerPage = olderMessages?.loadNewer;
  const completedNewerRequest = olderMessages?.completedNewerRequest ?? 0;
  const loadNewer = useCallback(() => {
    const scrollable = scrollableRef.current;
    if (isEditingRef.current || !scrollable || !loadNewerPage?.()) return;
    beforeNewerPage.current = {
      height: scrollable.scrollHeight,
      completedRequest: completedNewerRequest,
    };
    setIsPrepending(false);
  }, [completedNewerRequest, loadNewerPage, scrollableRef]);

  const hasOlder = olderMessages?.hasOlder;
  const isLoadingOlder = olderMessages?.isLoadingOlder;
  const hasNewer = olderMessages?.hasNewer;
  const isLoadingNewer = olderMessages?.isLoadingNewer;
  const loadOlderFromInput = useCallback(
    (upwardDistance: number) => {
      const scrollable = scrollableRef.current;
      if (
        scrollable &&
        scrollable.scrollTop - upwardDistance <= 48 &&
        hasOlder &&
        !isLoadingOlder &&
        !isEditingRef.current &&
        !isPrepending
      ) {
        loadOlder();
      }
    },
    [hasOlder, isLoadingOlder, isPrepending, loadOlder, scrollableRef],
  );
  const handleTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    touchYRef.current = event.touches[0]?.clientY ?? null;
  }, []);
  const handleTouchMove = useCallback(
    (event: React.TouchEvent<HTMLDivElement>) => {
      const touchY = event.touches[0]?.clientY;
      if (touchY == null || touchYRef.current == null) return;
      if (touchY > touchYRef.current) {
        loadOlderFromInput(touchY - touchYRef.current);
      }
      touchYRef.current = touchY;
    },
    [loadOlderFromInput],
  );
  const handleScrollKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const scrollable = scrollableRef.current;
      if (!scrollable) return;
      if (event.key === 'Home') {
        loadOlderFromInput(Number.POSITIVE_INFINITY);
      } else if (event.key === 'PageUp') {
        loadOlderFromInput(scrollable.clientHeight);
      } else if (event.key === 'ArrowUp') {
        loadOlderFromInput(40);
      }
    },
    [loadOlderFromInput, scrollableRef],
  );
  const handleInitialLayout = useCallback(() => {
    debouncedHandleScroll();
    const scrollable = scrollableRef.current;
    if (
      conversationId != null &&
      renderedConversationId != null &&
      renderedConversationId !== conversationId
    ) {
      return;
    }
    if (
      !scrollable ||
      isEditingRef.current ||
      isPrepending ||
      beforePrepend.current != null ||
      scrollable.clientHeight === 0
    ) {
      return;
    }
    const distanceFromBottom =
      scrollable.scrollHeight - scrollable.clientHeight - scrollable.scrollTop;
    if (hasNewer && !isLoadingNewer && distanceFromBottom <= 48) {
      loadNewer();
      return;
    }
    if (scrollable.scrollHeight > scrollable.clientHeight + 1 || !hasOlder || isLoadingOlder) {
      return;
    }
    /** A short first page has no scrollbar for the reader to reach the history
     *  boundary. Fill the viewport while preserving the latest-end anchor. */
    const attemptKey = `${conversationId ?? ''}:${renderedConversationId ?? ''}:${messages?.[0]?.messageId ?? 'empty'}`;
    if (underfilledAttemptRef.current === attemptKey) return;
    if (loadOlder()) {
      underfilledAttemptRef.current = attemptKey;
    }
  }, [
    debouncedHandleScroll,
    conversationId,
    hasNewer,
    hasOlder,
    isLoadingOlder,
    isLoadingNewer,
    isPrepending,
    loadOlder,
    loadNewer,
    messages,
    renderedConversationId,
    scrollableRef,
  ]);
  const handleMessageScroll = useCallback(() => {
    debouncedHandleScroll();
    const scrollable = scrollableRef.current;
    if (!scrollable) return;
    if (isEditingRef.current || isPrepending) return;
    const previousScrollTop = previousScrollTopRef.current;
    previousScrollTopRef.current = scrollable.scrollTop;
    const movedTowardOlder = previousScrollTop != null && scrollable.scrollTop < previousScrollTop;
    if (
      scrollable.scrollTop <= 48 &&
      hasOlder &&
      !isLoadingOlder &&
      pointerScrollingRef.current &&
      movedTowardOlder
    ) {
      loadOlder();
      return;
    }
    const remaining = scrollable.scrollHeight - scrollable.clientHeight - scrollable.scrollTop;
    if (remaining <= 48 && hasNewer && !isLoadingNewer) {
      loadNewer();
    }
  }, [
    debouncedHandleScroll,
    hasNewer,
    hasOlder,
    isLoadingNewer,
    isLoadingOlder,
    isPrepending,
    loadNewer,
    loadOlder,
    scrollableRef,
  ]);

  useEffect(() => {
    const scrollable = scrollableRef.current;
    if (!scrollable) return;

    /** Initial layout and content reflow are not reader gestures. A full page
     *  must not load history merely because it opened at scrollTop 0; the one
     *  exception is a short page with no scrollbar to reach the history edge. */
    handleInitialLayout();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', handleInitialLayout);
      return () => window.removeEventListener('resize', handleInitialLayout);
    }

    const observer = new ResizeObserver(handleInitialLayout);
    observer.observe(scrollable);
    const content = contentRef.current;
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [contentRef, handleInitialLayout, messages, renderedConversationId, scrollableRef]);

  useLayoutEffect(() => {
    const snapshot = beforeNewerPage.current;
    const scrollable = scrollableRef.current;
    if (
      !snapshot ||
      !scrollable ||
      (olderMessages?.completedNewerRequest ?? 0) <= snapshot.completedRequest
    ) {
      return;
    }
    beforeNewerPage.current = null;
    if (olderMessages?.loadNewerError) return;
    scrollable.scrollTop += scrollable.scrollHeight - snapshot.height;
    handleMessageScroll();
  }, [
    messages,
    scrollableRef,
    olderMessages?.completedNewerRequest,
    olderMessages?.loadNewerError,
    handleMessageScroll,
  ]);

  const fileMap = useFileMapContext();
  const threadRows = useThreadRows(FLAT_THREAD ? messages : null, conversationId, fileMap);
  const isSubmitting = useIsSubmitting(index);
  const { showScrollButton, maximizeChatSpace } = useChatSurface();
  const navigateToVirtualMessageRef = useRef<((messageId: string) => boolean) | null>(null);

  /** Direct measurement for the one trigger the observer cannot serve: after a messages
   *  revalidation commits, the end marker may sit where no threshold was crossed, so no
   *  report comes; the seen hook re-measures the committed tree instead. Mirrors the
   *  observer's near-bottom meaning: the end marker inside the scrollable viewport. */
  const measureNearBottom = useCallback(() => {
    const end = messagesEndRef.current;
    const scrollable = scrollableRef.current;
    if (!end || !scrollable) {
      return null;
    }
    return end.getBoundingClientRect().top <= scrollable.getBoundingClientRect().bottom + 1;
  }, [messagesEndRef, scrollableRef]);

  /** MessageRow owns the durable DOM id. Scoping the lookup to this content root prevents a stale
   * row in another mounted surface from proving a hidden sibling branch visible. A body child is
   * required because progressive mounting can expose the row shell before its body commits. */
  const isResponseRendered = useCallback(
    (messageId: string) => {
      const content = contentRef.current;
      const row = document.getElementById(messageId);
      if (!content || !row || !content.contains(row)) {
        return false;
      }
      const body = row.querySelector('[data-testid="message-body"]');
      return (
        body != null && (body.childElementCount > 0 || (body.textContent?.trim().length ?? 0) > 0)
      );
    },
    [contentRef],
  );

  /** Piggybacks the messages-end observer rather than adding a second one, and stays a plain
   *  callback so intersection flips keep re-rendering only `ScrollButton`. */
  const reportNearBottom = useConversationSeen(
    conversationId ?? undefined,
    isSubmitting,
    measureNearBottom,
    isResponseRendered,
  );
  const handleNearBottom = useCallback(
    (isNearBottom: boolean) => {
      handleNearBottomChange(isNearBottom);
      reportNearBottom(isNearBottom);
    },
    [handleNearBottomChange, reportNearBottom],
  );

  /** Re-arm from the conversation that owns the RENDERED tree: the Recoil
   *  conversation id lags the route during warm-cache navigation, and keying
   *  off it would first mount the new tree unwindowed, then narrow it after
   *  the fact, visibly unmounting rows the user is already reading. An empty
   *  tree has no message to name its owner, so the route's key stands in. */
  const treeConversationId = _messagesTree?.[0]?.conversationId ?? (messagesKey || conversationId);
  const mountWindow = useProgressiveRowMount({
    tailDepth: FLAT_THREAD ? undefined : latestMessageDepth,
    /** Opening always starts at the newest page. `autoScroll` only controls
     *  whether an in-flight response follows the reader; it must not choose
     *  which end of an existing conversation is mounted first. */
    anchorBottom: true,
    isSubmitting,
    conversationId: treeConversationId,
    scrollableRef,
  });
  useEffect(() => {
    const isNearBottom = measureNearBottom();
    if (isNearBottom != null) {
      reportNearBottom(isNearBottom);
    }
  }, [latestMessageId, measureNearBottom, mountWindow, reportNearBottom, _messagesTree]);

  /* The redesign renders pending steers inside the streaming reply rather than
     as a stack floating over the bottom of the thread, so there is no band to
     reserve here and nothing publishes an overlay height. Composer panels that
     do float (an answer popover, a tool-approval review) are handled by
     ScrollButton through `composerOverlayCountFamily`. */
  const overlayConversationId = conversationId ?? Constants.NEW_CONVO;
  return (
    <>
      <div className="relative flex-1 overflow-hidden overflow-y-auto">
        <div className="relative h-full">
          {/* Progressive mounting pins a row itself; disable native anchoring to avoid double correction. */}
          <div
            className="scrollbar-gutter-stable overflow-y-auto"
            data-message-scroll-anchor
            onScroll={handleMessageScroll}
            onWheel={(event) => {
              if (event.deltaY < 0) {
                const scrollable = event.currentTarget;
                loadOlderFromInput(
                  getWheelDistance(event.deltaY, event.deltaMode, scrollable.clientHeight),
                );
              }
            }}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={() => {
              touchYRef.current = null;
            }}
            onKeyDown={handleScrollKeyDown}
            onPointerDown={(event) => {
              pointerScrollingRef.current = event.target === event.currentTarget;
            }}
            onPointerUp={() => {
              pointerScrollingRef.current = false;
            }}
            onPointerCancel={() => {
              pointerScrollingRef.current = false;
            }}
            ref={scrollableRef}
            style={
              {
                height: '100%',
                width: '100%',
                '--message-scroll-anchor': mountWindow != null || isPrepending ? 'none' : 'auto',
              } as CSSProperties
            }
          >
            <div ref={contentRef} className="flex flex-col pt-14 pb-9">
              {(olderMessages?.isLoadingOlder ||
                olderMessages?.isLoadingNewer ||
                olderMessages?.isLoadingLatest ||
                olderMessages?.loadOlderError ||
                olderMessages?.loadNewerError ||
                olderMessages?.loadLatestError) && (
                <div className="absolute top-16 left-1/2 z-20 flex -translate-x-1/2 flex-col items-center gap-2">
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {olderMessages.loadOlderError && (
                      <Button
                        variant="outline"
                        aria-label={localize('com_ui_load_older_messages')}
                        onClick={loadOlder}
                        disabled={olderMessages.isLoadingOlder || olderMessages.isLoadingLatest}
                      >
                        {localize('com_ui_retry')}
                      </Button>
                    )}
                    {olderMessages.loadNewerError && (
                      <Button
                        variant="outline"
                        aria-label={localize('com_ui_load_newer_messages')}
                        onClick={loadNewer}
                        disabled={olderMessages.isLoadingNewer || isEditing}
                      >
                        {localize('com_ui_retry')}
                      </Button>
                    )}
                    {olderMessages.loadLatestError && olderMessages.loadLatest && (
                      <Button
                        variant="outline"
                        aria-label={localize('com_ui_back_to_latest_messages')}
                        onClick={() => olderMessages.loadLatest?.()}
                        disabled={olderMessages.isLoadingLatest || isEditing}
                      >
                        {localize('com_ui_retry')}
                      </Button>
                    )}
                  </div>
                  {(olderMessages.isLoadingOlder ||
                    olderMessages.isLoadingNewer ||
                    olderMessages.isLoadingLatest) && (
                    <p role="status" aria-live="polite">
                      {localize('com_ui_loading')}
                    </p>
                  )}
                  {olderMessages.loadOlderError && (
                    <p role="alert">{localize('com_ui_load_older_messages_error')}</p>
                  )}
                  {olderMessages.loadNewerError && (
                    <p role="alert">{localize('com_ui_load_newer_messages_error')}</p>
                  )}
                  {olderMessages.loadLatestError && (
                    <p role="alert">{localize('com_ui_back_to_latest_messages_error')}</p>
                  )}
                </div>
              )}
              {(_messagesTree && _messagesTree.length == 0) || _messagesTree === null ? (
                <div
                  className={cn(
                    'text-text-secondary flex w-full items-center justify-center p-3',
                    fontSize,
                  )}
                >
                  {localize('com_ui_nothing_found')}
                </div>
              ) : (
                <>
                  <div
                    key={treeConversationId}
                    ref={screenshotTargetRef}
                    data-conversation-id={treeConversationId}
                    data-testid="screenshot-target"
                  >
                    <RowMountProvider mountWindow={mountWindow}>
                      {FLAT_THREAD && threadRows ? (
                        <ThreadList
                          rows={threadRows}
                          setCurrentEditId={setCurrentEditId}
                          currentEditId={currentEditId ?? null}
                          scrollableRef={scrollableRef}
                          navigationRef={navigateToVirtualMessageRef}
                        />
                      ) : (
                        <MultiMessage
                          messagesTree={_messagesTree}
                          messageId={conversationId ?? null}
                          setCurrentEditId={setCurrentEditId}
                          currentEditId={currentEditId ?? null}
                        />
                      )}
                    </RowMountProvider>
                  </div>
                  <PendingTurn
                    scrollableRef={scrollableRef}
                    messages={messages}
                    maximizeChatSpace={maximizeChatSpace}
                  />
                </>
              )}
              {/** The pending surface is renderer-independent: both ThreadList
               * and MultiMessage end at this shared thread tail. Keeping its
               * mount here also preserves recovery controls when the message
               * tree is temporarily empty during navigation or delivery.
               *
               * It keys off the RENDERED tree for the same reason the mount
               * window does: during warm-cache navigation the Recoil
               * conversation id still names the source chat, and its Cancel
               * and Escalate actions would mutate that run while sitting at
               * the destination thread's tail. */}
              {treeConversationId != null && (
                <PendingSteers
                  conversationId={treeConversationId}
                  index={index}
                  fullWidth={maximizeChatSpace}
                />
              )}
              <div id="messages-end" className="group h-0 w-full shrink-0" ref={messagesEndRef} />
            </div>
          </div>

          <ScrollButton
            conversationId={overlayConversationId}
            enabled={showScrollButton}
            maximizeChatSpace={maximizeChatSpace}
            scrollableRef={scrollableRef}
            messagesEndRef={messagesEndRef}
            scrollHandler={handleSmoothToRef}
            onNearBottomChange={handleNearBottom}
          />

          <MessageNav
            scrollableRef={scrollableRef}
            virtualRows={FLAT_THREAD ? (threadRows ?? undefined) : undefined}
            navigateToMessage={(messageId) =>
              navigateToVirtualMessageRef.current?.(messageId) ?? false
            }
          />
        </div>
      </div>
    </>
  );
}

export default function MessagesView({
  messagesTree,
  messages,
  olderMessages,
}: {
  messagesTree?: TMessage[] | null;
  messages?: TMessage[] | null;
  olderMessages?: OlderMessages;
}) {
  return (
    <MessagesViewProvider>
      <MessagePartsHostProvider host={appMessagePartsHost}>
        <MessagesViewContent
          messagesTree={messagesTree}
          messages={messages}
          olderMessages={olderMessages}
        />
      </MessagePartsHostProvider>
    </MessagesViewProvider>
  );
}

type OlderMessages = {
  hasOlder: boolean;
  hasLoadedOlder?: boolean;
  canLoadLatest?: boolean;
  isLoadingOlder: boolean;
  completedOlderRequest?: number;
  completedNewerRequest?: number;
  loadOlderError: boolean;
  loadOlder: () => boolean;
  hasNewer?: boolean;
  isLoadingNewer?: boolean;
  loadNewerError?: boolean;
  loadNewer?: () => boolean;
  isLoadingLatest?: boolean;
  loadLatestError?: boolean;
  loadLatest?: (canReplace?: () => boolean) => boolean;
};
