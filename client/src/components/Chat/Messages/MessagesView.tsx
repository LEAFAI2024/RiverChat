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
  const newerBootstrapAttemptedRef = useRef<string | null>(null);
  const lastHandledReaderScrollIntentRef = useRef(0);
  const readerScrollDirectionRef = useRef<-1 | 0 | 1>(0);
  const readerScrollIntentTimeoutRef = useRef<number | null>(null);
  const beforePrepend = useRef<{
    height: number;
    firstId?: string;
    conversationId?: string;
    completedOlderRequest: number;
    anchors: Array<{ element: HTMLElement; documentOffset: number }>;
  } | null>(null);
  const readerScrollIntentVersionRef = useRef(0);
  const beforeNewerPage = useRef<{
    scrollIntentVersion: number;
    followToEnd: boolean;
    conversationId: string | null;
    completedRequest: number;
    anchors: Array<{ element: HTMLElement; documentOffset: number }>;
  } | null>(null);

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

  const consumeReaderScrollIntent = useCallback(() => {
    lastHandledReaderScrollIntentRef.current = readerScrollIntentVersionRef.current;
    readerScrollDirectionRef.current = 0;
    if (readerScrollIntentTimeoutRef.current != null) {
      window.clearTimeout(readerScrollIntentTimeoutRef.current);
      readerScrollIntentTimeoutRef.current = null;
    }
  }, []);

  const recordReaderScrollIntent = useCallback((direction: -1 | 1) => {
    const version = ++readerScrollIntentVersionRef.current;
    readerScrollDirectionRef.current = direction;
    if (readerScrollIntentTimeoutRef.current != null) {
      window.clearTimeout(readerScrollIntentTimeoutRef.current);
    }
    readerScrollIntentTimeoutRef.current = window.setTimeout(() => {
      if (readerScrollIntentVersionRef.current === version) {
        lastHandledReaderScrollIntentRef.current = version;
        readerScrollDirectionRef.current = 0;
      }
      readerScrollIntentTimeoutRef.current = null;
    }, 250);
  }, []);

  useEffect(() => {
    underfilledAttemptRef.current = null;
    newerBootstrapAttemptedRef.current = null;
    readerScrollIntentVersionRef.current = 0;
    lastHandledReaderScrollIntentRef.current = 0;
    readerScrollDirectionRef.current = 0;
    if (readerScrollIntentTimeoutRef.current != null) {
      window.clearTimeout(readerScrollIntentTimeoutRef.current);
      readerScrollIntentTimeoutRef.current = null;
    }
    previousScrollTopRef.current = null;
    pointerScrollingRef.current = false;
    touchYRef.current = null;
    beforeNewerPage.current = null;
    setIsPrepending(false);
  }, [conversationId, renderedConversationId]);

  const captureVisibleAnchors = useCallback((scrollable: HTMLDivElement) => {
    const viewport = scrollable.getBoundingClientRect();
    const anchors: Array<{ element: HTMLElement; documentOffset: number }> = [];
    for (const element of scrollable.querySelectorAll<HTMLElement>('.message-render[id]')) {
      const row = element.getBoundingClientRect();
      if (row.bottom <= viewport.top || row.top >= viewport.bottom) continue;
      anchors.push({ element, documentOffset: row.top + scrollable.scrollTop });
    }
    return anchors;
  }, []);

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
    beforePrepend.current = {
      height: scrollable.scrollHeight,
      firstId: messages?.[0]?.messageId,
      conversationId: messages?.[0]?.conversationId ?? undefined,
      completedOlderRequest,
      anchors: captureVisibleAnchors(scrollable),
    };
    setIsPrepending(true);
    return true;
  }, [captureVisibleAnchors, completedOlderRequest, loadOlderPage, messages, scrollableRef]);

  const loadNewerPage = olderMessages?.loadNewer;
  const completedNewerRequest = olderMessages?.completedNewerRequest ?? 0;
  const loadNewer = useCallback(
    (followToEnd = false): boolean => {
      const scrollable = scrollableRef.current;
      if (
        isEditingRef.current ||
        isPrepending ||
        beforePrepend.current ||
        beforeNewerPage.current ||
        !scrollable ||
        !loadNewerPage?.()
      ) {
        return false;
      }
      beforeNewerPage.current = {
        scrollIntentVersion: readerScrollIntentVersionRef.current,
        followToEnd,
        conversationId: renderedConversationId ?? null,
        completedRequest: completedNewerRequest,
        anchors: captureVisibleAnchors(scrollable),
      };
      setIsPrepending(true);
      return true;
    },
    [
      captureVisibleAnchors,
      completedNewerRequest,
      isPrepending,
      loadNewerPage,
      renderedConversationId,
      scrollableRef,
    ],
  );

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
  const loadNewerFromInput = useCallback(() => {
    const scrollable = scrollableRef.current;
    if (
      scrollable &&
      scrollable.scrollHeight - scrollable.clientHeight - scrollable.scrollTop <= 8 &&
      hasNewer &&
      !isLoadingNewer
    ) {
      if (loadNewer(false)) {
        consumeReaderScrollIntent();
      }
    }
  }, [consumeReaderScrollIntent, hasNewer, isLoadingNewer, loadNewer, scrollableRef]);
  const handleTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    touchYRef.current = event.touches[0]?.clientY ?? null;
  }, []);
  const handleTouchMove = useCallback(
    (event: React.TouchEvent<HTMLDivElement>) => {
      const touchY = event.touches[0]?.clientY;
      if (touchY == null || touchYRef.current == null) return;
      if (touchY !== touchYRef.current) {
        recordReaderScrollIntent(touchY < touchYRef.current ? 1 : -1);
      }
      if (touchY > touchYRef.current) {
        loadOlderFromInput(touchY - touchYRef.current);
      } else if (touchY < touchYRef.current) {
        loadNewerFromInput();
      }
      touchYRef.current = touchY;
    },
    [loadNewerFromInput, loadOlderFromInput, recordReaderScrollIntent],
  );
  const handleScrollKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const scrollable = scrollableRef.current;
      const target = event.target;
      const isInteractiveTarget =
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.matches('button, a, input, textarea, select, [role="button"]'));
      if (
        event.key === ' ' &&
        event.shiftKey &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey
      ) {
        recordReaderScrollIntent(-1);
        if (scrollable && !isInteractiveTarget && !event.defaultPrevented) {
          loadOlderFromInput(scrollable.clientHeight);
        }
        return;
      }
      if (
        !scrollable ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        isInteractiveTarget
      ) {
        return;
      }
      if (event.key === 'Home') {
        recordReaderScrollIntent(-1);
        loadOlderFromInput(Number.POSITIVE_INFINITY);
      } else if (event.key === 'PageUp') {
        recordReaderScrollIntent(-1);
        loadOlderFromInput(scrollable.clientHeight);
      } else if (event.key === 'ArrowUp') {
        recordReaderScrollIntent(-1);
        loadOlderFromInput(40);
      } else if (event.key === 'End') {
        recordReaderScrollIntent(1);
        loadNewerFromInput();
      } else if (event.key === 'PageDown') {
        recordReaderScrollIntent(1);
        loadNewerFromInput();
      } else if (event.key === 'ArrowDown') {
        recordReaderScrollIntent(1);
        loadNewerFromInput();
      }
    },
    [loadNewerFromInput, loadOlderFromInput, recordReaderScrollIntent, scrollableRef],
  );
  const handleInitialLayout = useCallback(() => {
    debouncedHandleScroll();
    const scrollable = scrollableRef.current;
    if (scrollable && beforePrepend.current) {
      /** Keep the restore point current while the request is in flight. Restoring
       *  the request-start anchor would undo scrolling done while waiting. */
      beforePrepend.current.anchors = captureVisibleAnchors(scrollable);
    }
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
    if (
      hasNewer &&
      !isLoadingNewer &&
      newerBootstrapAttemptedRef.current !== renderedConversationId
    ) {
      const distanceFromBottom =
        scrollable.scrollHeight - scrollable.clientHeight - scrollable.scrollTop;
      if (readerScrollIntentVersionRef.current === 0 && distanceFromBottom <= 8) {
        if (loadNewer(true)) {
          newerBootstrapAttemptedRef.current = renderedConversationId ?? null;
          return;
        }
      } else {
        newerBootstrapAttemptedRef.current = renderedConversationId ?? null;
      }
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
    captureVisibleAnchors,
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
    if (beforePrepend.current) {
      /** Older rows remain mounted while the request is pending. Follow the
       *  reader's latest visible rows rather than the position at request start. */
      beforePrepend.current.anchors = captureVisibleAnchors(scrollable);
    }
    if (beforeNewerPage.current) {
      /** A reader gesture during a newer-page request replaces the old anchor;
       *  completion must preserve this viewport, not follow the request start. */
      beforeNewerPage.current.anchors = captureVisibleAnchors(scrollable);
    }
    const previousScrollTop = previousScrollTopRef.current;
    previousScrollTopRef.current = scrollable.scrollTop;
    if (pointerScrollingRef.current && previousScrollTop !== scrollable.scrollTop) {
      recordReaderScrollIntent(
        scrollable.scrollTop > (previousScrollTop ?? scrollable.scrollTop) ? 1 : -1,
      );
    }
    const movedTowardOlder = previousScrollTop != null && scrollable.scrollTop < previousScrollTop;
    const movedTowardNewer = previousScrollTop != null && scrollable.scrollTop > previousScrollTop;
    if (movedTowardOlder && readerScrollDirectionRef.current === 1) {
      consumeReaderScrollIntent();
    }
    const hasDownwardReaderIntent =
      readerScrollIntentVersionRef.current > lastHandledReaderScrollIntentRef.current &&
      readerScrollDirectionRef.current === 1;
    if (isEditingRef.current || isPrepending) return;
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
    if (
      movedTowardNewer &&
      remaining <= 8 &&
      hasNewer &&
      !isLoadingNewer &&
      (pointerScrollingRef.current || hasDownwardReaderIntent)
    ) {
      if (loadNewer(false)) {
        consumeReaderScrollIntent();
      }
    }
  }, [
    debouncedHandleScroll,
    captureVisibleAnchors,
    consumeReaderScrollIntent,
    hasNewer,
    hasOlder,
    isLoadingNewer,
    isLoadingOlder,
    isPrepending,
    loadNewer,
    loadOlder,
    recordReaderScrollIntent,
    scrollableRef,
  ]);

  const handleScrollToBottom = useCallback<React.MouseEventHandler<HTMLButtonElement>>(
    (event) => {
      consumeReaderScrollIntent();
      const pendingNewerPage = beforeNewerPage.current;
      if (pendingNewerPage) {
        /** An explicit bottom request wins over the anchor captured when this
         *  page started. Keep following newer pages until the reader moves away. */
        pendingNewerPage.followToEnd = true;
        pendingNewerPage.scrollIntentVersion = readerScrollIntentVersionRef.current;
      }
      handleSmoothToRef(event);
    },
    [consumeReaderScrollIntent, handleSmoothToRef],
  );

  useEffect(() => {
    const stopPointerScroll = () => {
      pointerScrollingRef.current = false;
    };
    window.addEventListener('pointerup', stopPointerScroll);
    window.addEventListener('pointercancel', stopPointerScroll);
    return () => {
      window.removeEventListener('pointerup', stopPointerScroll);
      window.removeEventListener('pointercancel', stopPointerScroll);
      if (readerScrollIntentTimeoutRef.current != null) {
        window.clearTimeout(readerScrollIntentTimeoutRef.current);
        readerScrollIntentTimeoutRef.current = null;
      }
    };
  }, []);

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
    if (!snapshot || !scrollable) return;
    if (snapshot.conversationId !== (renderedConversationId ?? null)) {
      beforeNewerPage.current = null;
      setIsPrepending(false);
      return;
    }
    if (olderMessages?.loadNewerError) {
      beforeNewerPage.current = null;
      setIsPrepending(false);
      return;
    }
    if ((olderMessages?.completedNewerRequest ?? 0) <= snapshot.completedRequest) return;
    beforeNewerPage.current = null;
    /** Newer rows are appended below the reader. Only follow the live end if no
     *  later gesture superseded the initial landing; otherwise restore the most
     *  recently visible row at the position the reader chose. */
    if (
      snapshot.followToEnd &&
      snapshot.scrollIntentVersion === readerScrollIntentVersionRef.current
    ) {
      scrollable.scrollTop = Math.max(0, scrollable.scrollHeight - scrollable.clientHeight);
    } else {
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
      }
    }
    /** Re-baseline after React/browser layout changes without interpreting the
     *  append itself as another user gesture that can request yet another page. */
    previousScrollTopRef.current = scrollable.scrollTop;
    debouncedHandleScroll();
    setIsPrepending(false);
  }, [
    debouncedHandleScroll,
    messages,
    scrollableRef,
    olderMessages?.completedNewerRequest,
    olderMessages?.loadNewerError,
    renderedConversationId,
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
            scrollHandler={handleScrollToBottom}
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
