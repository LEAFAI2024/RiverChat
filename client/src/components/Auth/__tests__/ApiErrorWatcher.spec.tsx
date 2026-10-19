import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { TError } from 'librechat-data-provider';
import type { ComponentProps } from 'react';
import { ApiErrorBoundaryProvider, useApiErrorBoundary } from '~/hooks/ApiErrorBoundaryContext';
import ApiErrorWatcher from '../ApiErrorWatcher';

jest.mock('@librechat/client', () => ({
  Alert: ({ variant: _variant, ...props }: ComponentProps<'div'> & { variant?: string }) => (
    <div {...props} />
  ),
  Button: ({ variant: _variant, ...props }: ComponentProps<'button'> & { variant?: string }) => (
    <button {...props} />
  ),
}));
jest.mock('~/hooks/useLocalize', () => ({ __esModule: true, default: () => (key: string) => key }));

let context: ReturnType<typeof useApiErrorBoundary>;
const content = 'Existing authenticated content';
function Probe() {
  context = useApiErrorBoundary();
  return <p>{content}</p>;
}
function setup() {
  return render(
    <ApiErrorBoundaryProvider>
      <Probe />
      <ApiErrorWatcher />
    </ApiErrorBoundaryProvider>,
  );
}

it('renders no alert when there is no API error', () => {
  setup();
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([401, 403, 500, 503])(
  'presents status %s without requiring a router or replacing content',
  (status) => {
    setup();
    const error: TError = { message: 'Synthetic API failure', response: { status } };
    act(() => context.setError(error));
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_error');
    expect(screen.getByRole('alert')).not.toHaveTextContent('Synthetic API failure');
    expect(screen.getByText('Existing authenticated content')).toBeVisible();
    expect(context.error).toBe(error);
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_close' }));
    expect(context.error).toBeUndefined();
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

it('preserves newer errors when an older rendered dismissal is invoked', () => {
  const first: TError = { message: 'First', response: { status: 401 } };
  const second: TError = { message: 'Second', response: { status: 503 } };
  let current: TError | undefined = first;
  const setError: ReturnType<typeof useApiErrorBoundary>['setError'] = (next) => {
    current = typeof next === 'function' ? next(current) : next;
  };
  render(
    <ApiErrorBoundaryProvider value={{ error: first, setError }}>
      <ApiErrorWatcher />
    </ApiErrorBoundaryProvider>,
  );
  current = second;
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_close' }));
  expect(current).toBe(second);
});

it('presents transport errors without an HTTP response and never rewrites the error object', () => {
  setup();
  const error = new Error('Synthetic network error');
  act(() => context.setError(error));
  expect(screen.getByRole('alert')).toBeVisible();
  expect(screen.getByRole('alert')).not.toHaveTextContent('Synthetic network error');
  expect(context.error).toBe(error);
});
