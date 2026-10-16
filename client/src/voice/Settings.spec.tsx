import React from 'react';
import { render, screen } from '@testing-library/react';
import mockTranslations from '~/locales/en/translation.json';
import Settings from './Settings';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: keyof typeof mockTranslations) => mockTranslations[key],
}));

it('keeps engine configuration read-only and explains native Speech separation', () => {
  render(<Settings />);
  expect(screen.getByRole('switch')).toBeDisabled();
  expect(screen.getByText(mockTranslations.com_ui_voice_engine_separate)).toBeVisible();
  expect(screen.getByText(mockTranslations.com_ui_voice_engine_locked)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
});
