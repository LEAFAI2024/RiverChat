import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { MutableRefObject, RefObject } from 'react';
import type { ThreadScrollControl } from '~/hooks/Messages/useVirtualMessageScrolling';
import type { ThreadRow } from '~/utils/thread';
import type { TMessageProps } from '~/common';
import { registerVirtualizedRowCapture } from '~/hooks/Messages/useProgressiveRowMount';
import { autoScrollAtom } from '~/store/autoScroll';
import Row from './Row';

type ListProps = {
  rows: ThreadRow[];
  currentEditId: TMessageProps['currentEditId'];
  setCurrentEditId: TMessageProps['setCurrentEditId'];
  scrollableRef: RefObject<HTMLDivElement | null>;
  navigationRef: MutableRefObject<((messageId: string) => boolean) | null>;
  scrollControlRef: MutableRefObject<ThreadScrollControl | null>;
  initialMessagesReady: boolean;
  latestRequest: number;
  readerIntent: MutableRefObject<number>;
  followOutput?: boolean;
};

/**
 * Flat thread renderer. The virtualizer keys by message identity so prepending older
 * history preserves the existing viewport rows and their measured heights.
 */
function List({
  rows,
  currentEditId,
  setCurrentEditId,
  scrollableRef,
  navigationRef,
  scrollControlRef,
  initialMessagesReady,
  latestRequest,
  readerIntent,
  followOutput = true,
}: ListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [captureAll, setCaptureAll] = useState(false);
  const [scrollElementReady, setScrollElementReady] = useState(false);
  const autoScroll = useAtomValue(autoScrollAtom);
  const followAllowed = useRef(true);
  const landedConversation = useRef<string | null>(null);
  const handledLatestRequest = useRef(latestRequest);
  const latestIntent = useRef({ request: latestRequest, intent: readerIntent.current });
  if (latestIntent.current.request !== latestRequest) {
    latestIntent.current = { request: latestRequest, intent: readerIntent.current };
  }
  const getItemKey = useCallback((index: number) => rows[index].message.messageId, [rows]);
  const getScrollElement = useCallback(() => scrollableRef.current, [scrollableRef]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement,
    estimateSize: () => 320,
    getItemKey,
    overscan: 6,
    anchorTo: 'end',
    followOnAppend: autoScroll && followOutput && followAllowed.current,
    // Core clamps end distance to zero. A negative threshold disables resize-follow
    // when auto-scroll is off without disabling keyed prepend anchoring.
    scrollEndThreshold: autoScroll && followOutput && followAllowed.current ? 8 : -1,
    useAnimationFrameWithResizeObserver: true,
    scrollMargin,
    measureElement: (element, _entry, instance) => {
      // Ref measurements can run before core refreshes the preceding row's cached start.
      // Refresh cached starts before comparing the next row with the adjusted offset.
      instance.getTotalSize();
      return element.getBoundingClientRect().height;
    },
  });
  const setFollowing = useCallback(
    (following: boolean) => {
      followAllowed.current = following;
      virtualizer.setOptions({
        ...virtualizer.options,
        followOnAppend: autoScroll && followOutput && following,
        scrollEndThreshold: autoScroll && followOutput && following ? 8 : -1,
      });
    },
    [autoScroll, followOutput, virtualizer],
  );
  const toLatest = useCallback(() => {
    setFollowing(true);
    virtualizer.scrollToEnd();
  }, [setFollowing, virtualizer]);
  useLayoutEffect(() => {
    const control = {
      toLatest,
      cancel: () => {
        setFollowing(false);
        virtualizer.cancelScroll();
      },
      resume: () => setFollowing(true),
      followIfPinned: () => {
        if (autoScroll && followOutput && followAllowed.current) virtualizer.scrollToEnd();
      },
    };
    scrollControlRef.current = control;
    return () => {
      if (scrollControlRef.current === control) scrollControlRef.current = null;
    };
  }, [autoScroll, followOutput, scrollControlRef, setFollowing, toLatest, virtualizer]);

  const conversationId = rows[0]?.message.conversationId;
  useLayoutEffect(() => {
    if (!conversationId || !scrollElementReady || !initialMessagesReady || !rows.length) return;
    if (landedConversation.current !== conversationId) {
      landedConversation.current = conversationId;
      if (readerIntent.current === 0) toLatest();
    }
    if (handledLatestRequest.current !== latestRequest) {
      handledLatestRequest.current = latestRequest;
      if (latestIntent.current.intent === readerIntent.current) toLatest();
    }
  }, [
    conversationId,
    initialMessagesReady,
    latestRequest,
    readerIntent,
    rows.length,
    scrollElementReady,
    virtualizer,
    toLatest,
  ]);

  useLayoutEffect(() => {
    const retained = new Set(rows.map((row) => row.message.messageId));
    for (const key of virtualizer.itemSizeCache.keys()) {
      if (!retained.has(String(key))) virtualizer.itemSizeCache.delete(key);
    }
  }, [rows, virtualizer]);
  const navigateToMessage = useCallback(
    (messageId: string) => {
      if (messageId === 'messages-start') {
        virtualizer.scrollToIndex(0, { align: 'start' });
        return true;
      }
      const index = rows.findIndex((row) => row.message.messageId === messageId);
      if (index < 0) {
        const element = document.getElementById(messageId);
        const scrollable = scrollableRef.current;
        if (!element || !scrollable?.contains(element)) return false;
        virtualizer.scrollToOffset(
          scrollable.scrollTop +
            element.getBoundingClientRect().top -
            scrollable.getBoundingClientRect().top -
            scrollable.clientTop,
        );
        return true;
      }
      virtualizer.scrollToIndex(index, { align: 'start' });
      return true;
    },
    [rows, scrollableRef, virtualizer],
  );

  useEffect(() => {
    navigationRef.current = navigateToMessage;
    return () => {
      if (navigationRef.current === navigateToMessage) navigationRef.current = null;
    };
  }, [navigationRef, navigateToMessage]);

  useEffect(() => {
    const updateMargin = () => {
      const list = listRef.current;
      const scrollable = scrollableRef.current;
      if (!list || !scrollable) return;
      setScrollElementReady(scrollable.clientHeight > 0);
      const nextMargin =
        list.getBoundingClientRect().top -
        scrollable.getBoundingClientRect().top -
        scrollable.clientTop +
        scrollable.scrollTop;
      setScrollMargin((current) => (current === nextMargin ? current : nextMargin));
    };
    updateMargin();
    const observer = new ResizeObserver(updateMargin);
    if (listRef.current) observer.observe(listRef.current);
    if (scrollableRef.current) observer.observe(scrollableRef.current);
    window.addEventListener('resize', updateMargin);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateMargin);
    };
  }, [scrollableRef]);

  useLayoutEffect(
    () =>
      registerVirtualizedRowCapture(
        () =>
          new Promise((resolve) => {
            setCaptureAll(true);
            requestAnimationFrame(() =>
              requestAnimationFrame(() => resolve(() => setCaptureAll(false))),
            );
          }),
      ),
    [],
  );

  const virtualItems = captureAll
    ? rows.map((row, index) => ({ key: row.message.messageId, index, start: 0 }))
    : virtualizer.getVirtualItems();
  return (
    <div
      ref={listRef}
      className="relative w-full"
      style={captureAll ? undefined : { height: `${virtualizer.getTotalSize()}px` }}
      data-testid="virtualized-message-list"
      data-rendered-rows={virtualItems.length}
      data-total-rows={rows.length}
    >
      {virtualItems.map((virtualItem) => {
        const row = rows[virtualItem.index];
        if (!row) return null;
        return (
          <div
            key={virtualItem.key}
            data-index={virtualItem.index}
            ref={captureAll ? undefined : virtualizer.measureElement}
            className={captureAll ? 'w-full' : 'absolute top-0 left-0 w-full'}
            style={
              captureAll
                ? undefined
                : { transform: `translateY(${virtualItem.start - scrollMargin}px)` }
            }
          >
            <Row row={row} currentEditId={currentEditId} setCurrentEditId={setCurrentEditId} />
          </div>
        );
      })}
    </div>
  );
}

export default memo(List);
