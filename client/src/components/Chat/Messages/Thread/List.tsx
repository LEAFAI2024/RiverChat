import { memo, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { MutableRefObject, RefObject } from 'react';
import type { ThreadRow } from '~/utils/thread';
import type { TMessageProps } from '~/common';
import { registerVirtualizedRowCapture } from '~/hooks/Messages/useProgressiveRowMount';
import Row from './Row';

type ListProps = {
  rows: ThreadRow[];
  currentEditId: TMessageProps['currentEditId'];
  setCurrentEditId: TMessageProps['setCurrentEditId'];
  scrollableRef: RefObject<HTMLDivElement | null>;
  navigationRef: MutableRefObject<((messageId: string) => boolean) | null>;
};

/**
 * Flat thread renderer. The virtualizer keys by message identity so prepending older
 * history preserves the existing viewport rows and their measured heights.
 */
function List({ rows, currentEditId, setCurrentEditId, scrollableRef, navigationRef }: ListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [captureAll, setCaptureAll] = useState(false);
  const getScrollElement = useCallback(() => scrollableRef.current, [scrollableRef]);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement,
    estimateSize: () => 320,
    getItemKey: (index) => rows[index]?.message.messageId ?? index,
    measureElement: (element) => element.getBoundingClientRect().height,
    overscan: 6,
    scrollMargin,
  });
  const navigateToMessage = useCallback(
    (messageId: string) => {
      const index = rows.findIndex((row) => row.message.messageId === messageId);
      if (index < 0) return false;
      virtualizer.scrollToIndex(index, { align: 'start' });
      return true;
    },
    [rows, virtualizer],
  );

  useLayoutEffect(() => {
    navigationRef.current = navigateToMessage;
    return () => {
      if (navigationRef.current === navigateToMessage) navigationRef.current = null;
    };
  }, [navigationRef, navigateToMessage]);

  useLayoutEffect(() => {
    const updateMargin = () => {
      const list = listRef.current;
      const scrollable = scrollableRef.current;
      if (!list || !scrollable) return;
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
