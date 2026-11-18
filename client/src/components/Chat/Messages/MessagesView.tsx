import { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useAtomValue } from 'jotai';
import { Button } from '@librechat/client';
import { Constants } from 'librechat-data-provider';
import { useIsSubmitting } from '@librechat/chat/react';
import type { TMessage } from 'librechat-data-provider';
import type { CSSProperties } from 'react';
import type { ThreadScrollControl } from '~/hooks/Messages/useVirtualMessageScrolling';
import {
  useLocalize,
  useScreenshot,
  useScrollbarGutter,
  useMessageScrolling,
  useConversationSeen,
} from '~/hooks';
import { MessagePartsHostProvider, appMessagePartsHost } from '~/Providers/MessagePartsHostContext';
import { MessagesViewProvider, useChatContext, useFileMapContext } from '~/Providers';
import useVirtualMessageScrolling from '~/hooks/Messages/useVirtualMessageScrolling';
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
  initialMessagesReady = true,
}: {
  messagesTree?: TMessage[] | null;
  messages?: TMessage[] | null;
  olderMessages?: OlderMessages;
  initialMessagesReady?: boolean;
}) {
  const localize = useLocalize();
  const fontSize = useAtomValue(fontSizeAtom);
  const { screenshotTargetRef } = useScreenshot();
  const [currentEditId, setCurrentEditId] = useState<number | string | null>(-1);
  const isEditing = currentEditId != null && currentEditId !== -1;
  const isEditingRef = useRef(isEditing);
  isEditingRef.current = isEditing;
  const [isPrepending, setIsPrepending] = useState(false);
  const pointerScrollingRef = useRef(false);
  const previousScrollTopRef = useRef(0);
  const touchYRef = useRef<number | null>(null);
  const readerDirectionRef = useRef<-1 | 0 | 1>(0);
  const lastInputAt = useRef(0);
  const readerScrollIntentVersionRef = useRef(0);
  const virtualScrollControl = useRef<ThreadScrollControl | null>(null);
  const latestWanted = useRef(false);
  const explicitLatestRetry = useRef(false);
  const latestFollowRef = useRef<number | null>(null);
  const [latestRequest, setLatestRequest] = useState(0);
  const pendingPage = useRef<{
    direction: 'older' | 'newer';
    completed: number;
    messages: TMessage[] | null | undefined;
    height: number;
    conversationId: string | null | undefined;
    anchors: Array<{ id: string; top: number }>;
  } | null>(null);
  // The renderer flag is fixed for the lifetime of the page.
  const useThreadScrolling = FLAT_THREAD ? useVirtualMessageScrolling : useMessageScrolling;
  const {
    conversation,
    contentRef,
    scrollableRef,
    messagesEndRef,
    scrollToBottom: scrollToLatest,
    debouncedHandleScroll,
    handleNearBottomChange,
  } = useThreadScrolling(_messagesTree, virtualScrollControl);
  useScrollbarGutter(scrollableRef);
  const { conversationId } = conversation ?? {};
  const { index, latestMessageId, latestMessageDepth, messagesKey } = useChatContext();
  const renderedConversationId =
    _messagesTree?.[0]?.conversationId ?? (messagesKey || conversationId);
  const hasNewer = olderMessages?.hasNewer;
  const recordReaderScrollIntent = useCallback((direction: -1 | 1) => {
    ++readerScrollIntentVersionRef.current;
    readerDirectionRef.current = direction;
    lastInputAt.current = Date.now();
    latestWanted.current = false;
    explicitLatestRetry.current = false;
    latestFollowRef.current = null;
    virtualScrollControl.current?.cancel();
  }, []);
  const followPendingTurn = useCallback(() => virtualScrollControl.current?.followIfPinned(), []);
  useEffect(() => {
    if (olderMessages?.loadLatestError) latestFollowRef.current = null;
  }, [olderMessages?.loadLatestError]);

  const loadPage = useCallback(
    (direction: 'older' | 'newer') => {
      const scrollable = scrollableRef.current;
      if (isEditingRef.current || pendingPage.current || !scrollable || !initialMessagesReady)
        return false;
      const loader = direction === 'older' ? olderMessages?.loadOlder : olderMessages?.loadNewer;
      const anchors = FLAT_THREAD
        ? []
        : Array.from(scrollable.querySelectorAll<HTMLElement>('.message-render[id]'))
            .filter(
              (row) => row.getBoundingClientRect().bottom > scrollable.getBoundingClientRect().top,
            )
            .map((row) => ({ id: row.id, top: row.getBoundingClientRect().top }));
      if (!loader?.()) return false;
      pendingPage.current = {
        direction,
        completed:
          (direction === 'older'
            ? olderMessages?.completedOlderRequest
            : olderMessages?.completedNewerRequest) ?? 0,
        messages,
        conversationId: renderedConversationId,
        height: scrollable.scrollHeight,
        anchors,
      };
      readerDirectionRef.current = 0;
      setIsPrepending(true);
      return true;
    },
    [initialMessagesReady, messages, olderMessages, renderedConversationId, scrollableRef],
  );
  const loadOlder = useCallback(() => loadPage('older'), [loadPage]);
  const loadNewer = useCallback(() => loadPage('newer'), [loadPage]);
  const loadLatest = olderMessages?.loadLatest;

  useLayoutEffect(() => {
    const pending = pendingPage.current;
    if (!pending) return;
    if (pending.conversationId !== renderedConversationId) {
      pendingPage.current = null;
      setIsPrepending(false);
      return;
    }
    const completed =
      pending.direction === 'older'
        ? olderMessages?.completedOlderRequest
        : olderMessages?.completedNewerRequest;
    const failed =
      pending.direction === 'older' ? olderMessages?.loadOlderError : olderMessages?.loadNewerError;
    const boundaryUnchanged =
      pending.direction === 'older'
        ? messages?.[0]?.messageId === pending.messages?.[0]?.messageId
        : messages?.at(-1)?.messageId === pending.messages?.at(-1)?.messageId;
    if (!failed && (completed == null ? boundaryUnchanged : completed <= pending.completed)) return;
    if (!failed && !FLAT_THREAD) {
      const scrollable = scrollableRef.current;
      for (const anchor of pending.anchors) {
        const row = document.getElementById(anchor.id);
        if (row && scrollable?.contains(row)) {
          scrollable.scrollTop += row.getBoundingClientRect().top - anchor.top;
          break;
        }
      }
      if (scrollable && pending.direction === 'older' && pending.anchors.length === 0) {
        scrollable.scrollTop += scrollable.scrollHeight - pending.height;
      }
    }
    pendingPage.current = null;
    setIsPrepending(false);
  }, [
    messages,
    olderMessages?.completedOlderRequest,
    olderMessages?.completedNewerRequest,
    olderMessages?.loadOlderError,
    olderMessages?.loadNewerError,
    scrollableRef,
    renderedConversationId,
  ]);

  const loadLatestAndFollow = useCallback(
    (explicit = true) => {
      latestWanted.current = true;
      if (explicit) explicitLatestRetry.current = true;
      const intent = readerScrollIntentVersionRef.current;
      if (!loadLatest?.(() => readerScrollIntentVersionRef.current === intent)) return false;
      latestFollowRef.current = intent;
      explicitLatestRetry.current = false;
      return true;
    },
    [loadLatest],
  );

  useEffect(() => {
    // A restored history cache is not the latest page. Go directly to the latest page,
    // rather than repeatedly appending 20 rows or landing on an intermediate page.
    if (
      FLAT_THREAD &&
      initialMessagesReady &&
      hasNewer &&
      readerScrollIntentVersionRef.current === 0 &&
      !olderMessages?.loadLatestError
    ) {
      latestWanted.current = true;
    }
    if (!latestWanted.current || !initialMessagesReady || isEditing) return;
    if (
      olderMessages?.isLoadingOlder ||
      olderMessages?.isLoadingNewer ||
      olderMessages?.isLoadingLatest
    )
      return;
    if (olderMessages?.loadLatestError && !explicitLatestRetry.current) {
      latestWanted.current = false;
      return;
    }
    if (hasNewer) {
      loadLatestAndFollow(false);
      return;
    }
    latestWanted.current = false;
    if (latestFollowRef.current == null) scrollToLatest();
  }, [
    hasNewer,
    initialMessagesReady,
    isEditing,
    loadLatestAndFollow,
    scrollToLatest,
    olderMessages?.isLoadingOlder,
    olderMessages?.isLoadingNewer,
    olderMessages?.isLoadingLatest,
    olderMessages?.loadLatestError,
  ]);

  useEffect(() => {
    if (!olderMessages?.acceptedLatestRequest) return;
    if (latestFollowRef.current === readerScrollIntentVersionRef.current) {
      if (FLAT_THREAD) setLatestRequest((value) => value + 1);
      else scrollToLatest();
    }
    latestFollowRef.current = null;
    latestWanted.current = false;
  }, [olderMessages?.acceptedLatestRequest, scrollToLatest]);

  const loadOlderFromInput = useCallback(
    (distance: number) => {
      const scrollable = scrollableRef.current;
      if (scrollable && scrollable.scrollTop - distance <= 48 && olderMessages?.hasOlder)
        loadOlder();
    },
    [loadOlder, olderMessages?.hasOlder, scrollableRef],
  );
  const loadNewerFromInput = useCallback(() => {
    const scrollable = scrollableRef.current;
    if (
      scrollable &&
      scrollable.scrollHeight - scrollable.clientHeight - scrollable.scrollTop <= 8
    ) {
      if (hasNewer) loadNewer();
      else virtualScrollControl.current?.resume();
    }
  }, [hasNewer, loadNewer, scrollableRef]);
  const handleMessageScroll = useCallback(() => {
    debouncedHandleScroll?.();
    const scrollable = scrollableRef.current;
    if (!scrollable) return;
    if (!FLAT_THREAD && pendingPage.current) {
      pendingPage.current.anchors = Array.from(
        scrollable.querySelectorAll<HTMLElement>('.message-render[id]'),
      )
        .filter(
          (row) => row.getBoundingClientRect().bottom > scrollable.getBoundingClientRect().top,
        )
        .map((row) => ({ id: row.id, top: row.getBoundingClientRect().top }));
    }
    const previous = previousScrollTopRef.current;
    if (pointerScrollingRef.current && scrollable.scrollTop !== previousScrollTopRef.current) {
      recordReaderScrollIntent(scrollable.scrollTop > previousScrollTopRef.current ? 1 : -1);
    }
    previousScrollTopRef.current = scrollable.scrollTop;
    if (scrollable.scrollTop < previous && readerDirectionRef.current > 0)
      readerDirectionRef.current = 0;
    if (pointerScrollingRef.current && readerDirectionRef.current < 0) loadOlderFromInput(0);
    else if (readerDirectionRef.current > 0 && scrollable.scrollTop > previous) {
      if (
        !hasNewer &&
        scrollable.scrollHeight - scrollable.clientHeight - scrollable.scrollTop <= 8
      )
        virtualScrollControl.current?.resume();
      if (Date.now() - lastInputAt.current <= 250) loadNewerFromInput();
    }
  }, [
    debouncedHandleScroll,
    loadNewerFromInput,
    loadOlderFromInput,
    recordReaderScrollIntent,
    scrollableRef,
    hasNewer,
  ]);
  const handleTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    touchYRef.current = event.touches[0]?.clientY ?? null;
  }, []);
  const handleTouchMove = useCallback(
    (event: React.TouchEvent<HTMLDivElement>) => {
      const y = event.touches[0]?.clientY;
      const previous = touchYRef.current;
      if (y == null || previous == null || y === previous) return;
      recordReaderScrollIntent(y < previous ? 1 : -1);
      if (y > previous) loadOlderFromInput(y - previous);
      else loadNewerFromInput();
      touchYRef.current = y;
    },
    [recordReaderScrollIntent, loadOlderFromInput, loadNewerFromInput],
  );
  const handleScrollKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const target = event.target;
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        (target instanceof HTMLElement &&
          (target.isContentEditable ||
            target.matches('button, a, input, textarea, select, [role="button"]')))
      )
        return;
      const upward =
        ['Home', 'PageUp', 'ArrowUp'].includes(event.key) || (event.key === ' ' && event.shiftKey);
      const downward =
        ['End', 'PageDown', 'ArrowDown'].includes(event.key) ||
        (event.key === ' ' && !event.shiftKey);
      if (!upward && !downward) return;
      recordReaderScrollIntent(upward ? -1 : 1);
      if (upward) {
        let distance = scrollableRef.current?.clientHeight ?? 0;
        if (event.key === 'Home') distance = Infinity;
        else if (event.key === 'ArrowUp') distance = 40;
        loadOlderFromInput(distance);
      } else {
        loadNewerFromInput();
      }
    },
    [recordReaderScrollIntent, loadOlderFromInput, loadNewerFromInput, scrollableRef],
  );
  const handleScrollToBottom = useCallback(() => {
    readerDirectionRef.current = 0;
    latestWanted.current = true;
    if (hasNewer || olderMessages?.isLoadingOlder || olderMessages?.isLoadingNewer) {
      loadLatestAndFollow();
      return;
    }
    latestWanted.current = false;
    scrollToLatest();
  }, [
    hasNewer,
    olderMessages?.isLoadingOlder,
    olderMessages?.isLoadingNewer,
    loadLatestAndFollow,
    scrollToLatest,
  ]);
  useEffect(() => {
    const release = () => {
      pointerScrollingRef.current = false;
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, []);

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
      handleNearBottomChange?.(isNearBottom);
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
      <div className="relative flex-1 overflow-hidden">
        <div className="relative h-full">
          {/* Progressive mounting pins a row itself; disable native anchoring to avoid double correction. */}
          <div
            className="scrollbar-gutter-stable overflow-y-auto"
            data-message-scroll-anchor
            onScroll={handleMessageScroll}
            onWheel={(event) => {
              if (event.deltaY !== 0) {
                recordReaderScrollIntent(event.deltaY > 0 ? 1 : -1);
              }
              if (event.deltaY > 0) {
                loadNewerFromInput();
              }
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
                '--message-scroll-anchor':
                  FLAT_THREAD || mountWindow != null || isPrepending ? 'none' : 'auto',
              } as CSSProperties
            }
          >
            <div ref={contentRef} className="flex flex-col px-4 pt-14 pb-9 md:pr-20">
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
                        onClick={() => loadNewer()}
                        disabled={olderMessages.isLoadingNewer || isEditing}
                      >
                        {localize('com_ui_retry')}
                      </Button>
                    )}
                    {olderMessages.loadLatestError && olderMessages.loadLatest && (
                      <Button
                        variant="outline"
                        aria-label={localize('com_ui_back_to_latest_messages')}
                        onClick={() => loadLatestAndFollow()}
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
                          scrollControlRef={virtualScrollControl}
                          initialMessagesReady={
                            initialMessagesReady && !hasNewer && !olderMessages?.isLoadingLatest
                          }
                          latestRequest={latestRequest}
                          readerIntent={readerScrollIntentVersionRef}
                          followOutput={!hasNewer}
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
                    onFollow={FLAT_THREAD ? followPendingTurn : undefined}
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
            scrollHandler={handleScrollToBottom}
            onNearBottomChange={handleNearBottom}
          />

          <MessageNav
            scrollableRef={scrollableRef}
            virtualRows={FLAT_THREAD ? (threadRows ?? undefined) : undefined}
            navigateToMessage={(messageId) => {
              recordReaderScrollIntent(-1);
              if (messageId === 'messages-end') {
                handleScrollToBottom();
                return true;
              }
              return navigateToVirtualMessageRef.current?.(messageId) ?? false;
            }}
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
  initialMessagesReady,
}: {
  messagesTree?: TMessage[] | null;
  messages?: TMessage[] | null;
  olderMessages?: OlderMessages;
  initialMessagesReady?: boolean;
}) {
  return (
    <MessagesViewProvider>
      <MessagePartsHostProvider host={appMessagePartsHost}>
        <MessagesViewContent
          messagesTree={messagesTree}
          messages={messages}
          olderMessages={olderMessages}
          initialMessagesReady={initialMessagesReady}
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
  acceptedLatestRequest?: number;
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
