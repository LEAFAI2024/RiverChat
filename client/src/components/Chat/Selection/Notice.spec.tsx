import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import WorkReadNotice from './Notice';

jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('portals the read failure outside the composer and closes after ten seconds', () => {
  const onClose = jest.fn();
  const view = render(
    <WorkReadNotice message="Read failed" onClose={onClose} onRetry={jest.fn()} />,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Read failed');
  expect(view.container).toBeEmptyDOMElement();
  act(() => jest.advanceTimersByTime(9999));
  expect(onClose).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(1));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('allows retry and manual close without submitting a mutation', () => {
  const onClose = jest.fn();
  const onRetry = jest.fn();
  render(<WorkReadNotice message="Read failed" onClose={onClose} onRetry={onRetry} />);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_close' }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('does not extend the deadline on rerender and clears its timer on unmount', () => {
  const oldClose = jest.fn();
  const nextClose = jest.fn();
  const view = render(
    <WorkReadNotice message="Read failed" onClose={oldClose} onRetry={jest.fn()} />,
  );
  act(() => jest.advanceTimersByTime(5000));
  view.rerender(<WorkReadNotice message="Read failed" onClose={nextClose} onRetry={jest.fn()} />);
  act(() => jest.advanceTimersByTime(5000));
  expect(oldClose).not.toHaveBeenCalled();
  expect(nextClose).toHaveBeenCalledTimes(1);
  view.unmount();
  act(() => jest.runOnlyPendingTimers());
  expect(nextClose).toHaveBeenCalledTimes(1);
});
