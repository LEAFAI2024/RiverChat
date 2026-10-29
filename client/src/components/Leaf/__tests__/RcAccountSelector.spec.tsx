import { fireEvent, render, screen } from '@testing-library/react';
import type { RcSelectionState } from '../rcAccountChoice';
import { RcAccountSelector } from '../RcAccountSelector';

const state: RcSelectionState = {
  status: 'ready',
  session: { accountId: 'user', generation: 1 },
  accounts: [
    { id: 'internal-a', projectId: 'site-a', projectName: 'Hillcrest', version: 1 },
    { id: 'internal-b', projectId: 'site-a', projectName: 'Hillcrest', version: 2 },
    { id: 'internal-c', projectId: 'site-b', projectName: 'Vista', version: 1 },
  ],
};

it('blocks indistinguishable options without blocking uniquely labeled projects', () => {
  const onSelect = jest.fn();
  render(
    <RcAccountSelector
      state={state}
      selection={null}
      currentSession={{ accountId: 'user', generation: 1 }}
      labels={{
        title: 'RC account',
        placeholder: 'Choose an RC account',
        empty: 'No RC accounts',
        retry: 'Retry',
        loading: 'Loading',
        unauthenticated: 'Sign in',
        forbidden: 'Forbidden',
        unavailable: 'Unavailable',
        conflict: 'Assignments changed',
        selectionUnavailable: 'Selection unavailable',
        ambiguous: 'A distinct account label is required.',
        unlabeled: 'RC account name unavailable',
      }}
      onSelect={onSelect}
      onRetry={jest.fn()}
      onSelectionValidityChange={jest.fn()}
    />,
  );

  const matchingOptions = screen.getAllByRole('option', { name: 'Hillcrest' });
  expect(matchingOptions).toHaveLength(2);
  expect(matchingOptions.every((option) => (option as HTMLOptionElement).disabled)).toBe(true);
  expect(screen.getByRole('option', { name: 'Vista' })).not.toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent('A distinct account label is required.');
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'internal-c' } });
  expect(onSelect).toHaveBeenCalledWith({
    rcId: 'internal-c',
    assignmentVersion: 1,
    session: { accountId: 'user', generation: 1 },
  });
});
