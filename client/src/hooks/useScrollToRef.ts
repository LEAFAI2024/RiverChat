import { useEffect, useMemo, useRef } from 'react';
import throttle from 'lodash/throttle';
import type { RefObject } from 'react';

type TUseScrollToRef = {
  targetRef: RefObject<HTMLDivElement>;
  /** When supplied, move only the chat's scroll container instead of allowing
   *  scrollIntoView to scroll every ancestor that contains the end marker. */
  scrollableRef?: RefObject<HTMLDivElement | null>;
  callback: () => void;
  smoothCallback: () => void;
};

type ThrottledFunction = (() => void) & {
  cancel: () => void;
  flush: () => void;
};

type ScrollToRefReturn = {
  scrollToRef?: ThrottledFunction;
  handleSmoothToRef: React.MouseEventHandler<HTMLButtonElement>;
  cancelSmoothToRef: () => void;
};

export default function useScrollToRef({
  targetRef,
  scrollableRef,
  callback,
  smoothCallback,
}: TUseScrollToRef): ScrollToRefReturn {
  const callbacksRef = useRef({ callback, smoothCallback });
  useEffect(() => {
    callbacksRef.current = { callback, smoothCallback };
  }, [callback, smoothCallback]);

  const scrollToRef = useMemo(
    () =>
      throttle(
        () => {
          const scrollable = scrollableRef?.current;
          if (scrollable) {
            scrollable.scrollTop = Math.max(0, scrollable.scrollHeight - scrollable.clientHeight);
          } else {
            targetRef.current?.scrollIntoView({ behavior: 'instant' });
          }
          callbacksRef.current.callback();
        },
        145,
        { leading: true },
      ),
    [scrollableRef, targetRef],
  );

  const scrollToRefSmooth = useMemo(
    () =>
      throttle(
        () => {
          const scrollable = scrollableRef?.current;
          if (scrollable) {
            scrollable.scrollTo({
              top: Math.max(0, scrollable.scrollHeight - scrollable.clientHeight),
              behavior: 'smooth',
            });
          } else {
            targetRef.current?.scrollIntoView({ behavior: 'smooth' });
          }
          callbacksRef.current.smoothCallback();
        },
        750,
        { leading: true },
      ),
    [scrollableRef, targetRef],
  );

  useEffect(
    () => () => {
      scrollToRef.cancel();
      scrollToRefSmooth.cancel();
    },
    [scrollToRef, scrollToRefSmooth],
  );

  const handleSmoothToRef: React.MouseEventHandler<HTMLButtonElement> = (e) => {
    e.preventDefault();
    scrollToRefSmooth();
  };

  return {
    scrollToRef,
    handleSmoothToRef,
    cancelSmoothToRef: scrollToRefSmooth.cancel,
  };
}
