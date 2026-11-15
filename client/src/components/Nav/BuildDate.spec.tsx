import { render, screen } from '@testing-library/react';
import BuildDate from './BuildDate';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) =>
    ({ com_nav_about_build_date: 'Built', com_nav_release_unavailable: 'Not provided' })[key],
}));

it('shows the provided build date', () => {
  render(<BuildDate value="2026-11-13T12:34:56Z" />);
  expect(screen.getByRole('note')).toHaveTextContent('Built: 2026-11-13T12:34:56Z');
});

it('states when the build date is not provided', () => {
  render(<BuildDate />);
  expect(screen.getByRole('note')).toHaveTextContent('Built: Not provided');
});
