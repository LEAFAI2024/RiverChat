import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import ShowPersonalMatter from './ShowPersonal';
import { showPersonalMatterAtom } from '~/components/Leaf/Matter/preferences';

let mockId = 'settings-a';
jest.mock('~/hooks', () => ({ useAuthContext: () => ({ user: { id: mockId } }) }));
jest.mock('../ToggleSwitch', () => ({
  __esModule: true,
  default: ({ stateAtom }: { stateAtom: ReturnType<typeof showPersonalMatterAtom> }) => {
    const [checked, setChecked] = jest.requireActual('jotai').useAtom(stateAtom);
    return (
      <button type="button" aria-pressed={checked} onClick={() => setChecked(!checked)}>
        Show Personal
      </button>
    );
  },
}));

test('Show Personal defaults off and remains isolated for each account', () => {
  mockId = 'settings-a';
  const view = render(<ShowPersonalMatter />);
  const button = screen.getByRole('button', { name: 'Show Personal' });
  expect(button).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-pressed', 'true');
  expect(localStorage.getItem('leaf.matter.showPersonal.settings-a')).toBe('true');
  mockId = 'settings-b';
  view.rerender(<ShowPersonalMatter />);
  expect(button).toHaveAttribute('aria-pressed', 'false');
  mockId = 'settings-a';
  view.rerender(<ShowPersonalMatter />);
  expect(button).toHaveAttribute('aria-pressed', 'true');
});
