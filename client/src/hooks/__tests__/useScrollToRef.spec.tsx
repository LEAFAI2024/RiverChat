import { StrictMode, createRef, useRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { RefObject } from 'react';
import useScrollToRef from '../useScrollToRef';

const followLabel = 'Follow';
const jumpLabel = 'Jump';
const interruptLabel = 'Interrupt';
const scrollActions = [
  { label: followLabel, behavior: 'instant', interval: 145 },
  { label: jumpLabel, behavior: 'smooth', interval: 750 },
];

function Harness({
  callback,
  smoothCallback,
  targetRef: suppliedRef,
  useScrollable = false,
}: {
  callback: () => void;
  smoothCallback: () => void;
  targetRef?: RefObject<HTMLDivElement>;
  useScrollable?: boolean;
}) {
  const localRef = useRef<HTMLDivElement>(null);
  const scrollableRef = useRef<HTMLDivElement>(null);
  const targetRef = suppliedRef ?? localRef;
  const { scrollToRef, handleSmoothToRef, cancelSmoothToRef } = useScrollToRef({
    targetRef,
    ...(useScrollable ? { scrollableRef } : {}),
    callback,
    smoothCallback,
  });
  return (
    <div>
      <button onClick={() => scrollToRef?.()}>{followLabel}</button>
      <button onClick={handleSmoothToRef}>{jumpLabel}</button>
      <button onClick={cancelSmoothToRef}>{interruptLabel}</button>
      <div ref={useScrollable ? scrollableRef : undefined} data-testid="scrollable">
        <div ref={targetRef} data-testid="end" />
      </div>
    </div>
  );
}

describe('useScrollToRef lifecycle', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it.each(['Follow', 'Jump'])('cancels trailing %s work when the chat unmounts', (button) => {
    const callback = jest.fn();
    const smoothCallback = jest.fn();
    const { unmount } = render(<Harness callback={callback} smoothCallback={smoothCallback} />, {
      wrapper: StrictMode,
    });
    const scroll = jest.fn();
    screen.getByTestId('end').scrollIntoView = scroll;
    fireEvent.click(screen.getByText(button));
    fireEvent.click(screen.getByText(button));
    expect(callback.mock.calls.length + smoothCallback.mock.calls.length).toBe(1);

    unmount();
    act(() => jest.advanceTimersByTime(1000));
    expect(callback.mock.calls.length + smoothCallback.mock.calls.length).toBe(1);
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it('cancels queued smooth scrolling when the reader interrupts it', () => {
    const callback = jest.fn();
    const smoothCallback = jest.fn();
    render(<Harness callback={callback} smoothCallback={smoothCallback} />);
    const scroll = jest.fn();
    screen.getByTestId('end').scrollIntoView = scroll;

    fireEvent.click(screen.getByText(jumpLabel));
    fireEvent.click(screen.getByText(jumpLabel));
    fireEvent.click(screen.getByText(interruptLabel));
    act(() => jest.advanceTimersByTime(1000));

    expect(scroll).toHaveBeenCalledTimes(1);
    expect(smoothCallback).toHaveBeenCalledTimes(1);
  });

  it('moves only the chat scroll container to its exact end when one is supplied', () => {
    const callback = jest.fn();
    const smoothCallback = jest.fn();
    render(<Harness callback={callback} smoothCallback={smoothCallback} useScrollable />);
    const scrollable = screen.getByTestId('scrollable');
    const end = screen.getByTestId('end');
    Object.defineProperty(scrollable, 'scrollHeight', { configurable: true, value: 1200 });
    Object.defineProperty(scrollable, 'clientHeight', { configurable: true, value: 400 });
    const scrollTo = jest.fn();
    scrollable.scrollTo = scrollTo;
    const scrollIntoView = jest.fn();
    end.scrollIntoView = scrollIntoView;

    fireEvent.click(screen.getByText(jumpLabel));

    expect(scrollTo).toHaveBeenCalledWith({ top: 800, behavior: 'smooth' });
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(smoothCallback).toHaveBeenCalledTimes(1);
  });

  it('sets only the chat scroll container to the latest end for an immediate follow', () => {
    const callback = jest.fn();
    const smoothCallback = jest.fn();
    render(<Harness callback={callback} smoothCallback={smoothCallback} useScrollable />);
    const scrollable = screen.getByTestId('scrollable');
    const end = screen.getByTestId('end');
    Object.defineProperty(scrollable, 'scrollHeight', { configurable: true, value: 1200 });
    Object.defineProperty(scrollable, 'clientHeight', { configurable: true, value: 400 });
    const scrollIntoView = jest.fn();
    end.scrollIntoView = scrollIntoView;

    fireEvent.click(screen.getByText(followLabel));

    expect(scrollable.scrollTop).toBe(800);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it.each(['Follow', 'Jump'])('uses the latest callback for pending %s work', (button) => {
    const previous = jest.fn();
    const latest = jest.fn();
    const { rerender } = render(<Harness callback={previous} smoothCallback={previous} />, {
      wrapper: StrictMode,
    });
    const scroll = jest.fn();
    screen.getByTestId('end').scrollIntoView = scroll;
    fireEvent.click(screen.getByText(button));
    fireEvent.click(screen.getByText(button));
    rerender(<Harness callback={latest} smoothCallback={latest} />);
    act(() => jest.advanceTimersByTime(1000));

    expect(previous).toHaveBeenCalledTimes(1);
    expect(latest).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  it.each(scrollActions)(
    'preserves leading and trailing $label timing',
    ({ label, behavior, interval }) => {
      const callback = jest.fn();
      render(<Harness callback={callback} smoothCallback={callback} />, { wrapper: StrictMode });
      const scroll = jest.fn();
      screen.getByTestId('end').scrollIntoView = scroll;

      fireEvent.click(screen.getByText(label));
      expect(scroll).toHaveBeenLastCalledWith({ behavior });
      expect(callback).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByText(label));
      act(() => jest.advanceTimersByTime(interval - 1));
      expect(callback).toHaveBeenCalledTimes(1);
      act(() => jest.advanceTimersByTime(1));
      expect(callback).toHaveBeenCalledTimes(2);
      expect(scroll).toHaveBeenLastCalledWith({ behavior });
    },
  );

  it.each(scrollActions)('cancels queued $label work when the target ref changes', ({ label }) => {
    const callback = jest.fn();
    const previousRef = createRef<HTMLDivElement>();
    const nextRef = createRef<HTMLDivElement>();
    const { rerender } = render(
      <Harness callback={callback} smoothCallback={callback} targetRef={previousRef} />,
      { wrapper: StrictMode },
    );
    const scroll = jest.fn();
    screen.getByTestId('end').scrollIntoView = scroll;
    fireEvent.click(screen.getByText(label));
    fireEvent.click(screen.getByText(label));

    rerender(<Harness callback={callback} smoothCallback={callback} targetRef={nextRef} />);
    act(() => jest.advanceTimersByTime(1000));
    expect(callback).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText(label));
    expect(callback).toHaveBeenCalledTimes(2);
    expect(scroll).toHaveBeenCalledTimes(2);
  });
});
