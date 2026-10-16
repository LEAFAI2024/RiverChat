import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { TError } from 'librechat-data-provider';
import { ApiErrorBoundaryProvider, useApiErrorBoundary } from '../ApiErrorBoundaryContext';

const first: TError = { message: 'Unauthorized', response: { status: 401 } };
const second: TError = { message: 'Unavailable', response: { status: 503 } };
const labels = { publish: 'Publish', replace: 'Replace', clear: 'Clear', retain: 'Retain' };
let observed: ReturnType<typeof useApiErrorBoundary>;
function Probe() {
  observed = useApiErrorBoundary();
  return (
    <>
      <span data-testid="error">{observed.error?.message ?? 'no-error'}</span>
      <button onClick={() => observed.setError(first)}>{labels.publish}</button>
      <button onClick={() => observed.setError(second)}>{labels.replace}</button>
      <button onClick={() => observed.setError(undefined)}>{labels.clear}</button>
      <button onClick={() => observed.setError((current) => current)}>{labels.retain}</button>
    </>
  );
}

it('starts with no error, preserves the actual object, and supports replacement and clearing', () => {
  render(
    <ApiErrorBoundaryProvider>
      <Probe />
    </ApiErrorBoundaryProvider>,
  );
  expect(observed.error).toBeUndefined();
  expect(screen.getByTestId('error')).toHaveTextContent('no-error');
  fireEvent.click(screen.getByText('Publish'));
  expect(observed.error).toBe(first);
  expect(screen.getByTestId('error')).toHaveTextContent('Unauthorized');
  fireEvent.click(screen.getByText('Retain'));
  expect(observed.error).toBe(first);
  fireEvent.click(screen.getByText('Replace'));
  expect(observed.error).toBe(second);
  fireEvent.click(screen.getByText('Clear'));
  expect(observed.error).toBeUndefined();
});

it('preserves the setter identity as error state changes', () => {
  render(
    <ApiErrorBoundaryProvider>
      <Probe />
    </ApiErrorBoundaryProvider>,
  );
  const setter = observed.setError;
  act(() => setter(first));
  expect(observed.setError).toBe(setter);
  act(() => setter(undefined));
  expect(observed.setError).toBe(setter);
});

it('honors an explicit provider value without converting it to internal state', () => {
  const setError: ReturnType<typeof useApiErrorBoundary>['setError'] = jest.fn();
  const view = render(
    <ApiErrorBoundaryProvider value={{ error: first, setError }}>
      <Probe />
    </ApiErrorBoundaryProvider>,
  );
  expect(observed.error).toBe(first);
  fireEvent.click(screen.getByText('Clear'));
  expect(setError).toHaveBeenCalledWith(undefined);
  expect(observed.error).toBe(first);
  view.rerender(
    <ApiErrorBoundaryProvider value={{ error: second, setError }}>
      <Probe />
    </ApiErrorBoundaryProvider>,
  );
  expect(observed.error).toBe(second);
});

it('fails explicitly when there is no provider', () => {
  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    expect(() => render(<Probe />)).toThrow(
      'useApiErrorBoundary must be used inside ApiErrorBoundaryProvider',
    );
  } finally {
    consoleError.mockRestore();
  }
});
