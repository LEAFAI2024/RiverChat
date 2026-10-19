import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import ToolsDropdown from '~/components/Chat/Input/ToolsDropdown';
import mockTranslations from '~/locales/en/translation.json';

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: keyof typeof mockTranslations) => mockTranslations[key],
  useAuthContext: () => ({ user: {} }),
  useHasAccess: () => true,
  useHasMemoryAccess: () => false,
  useAgentCapabilities: () => ({ skillsEnabled: true }),
}));
jest.mock('~/data-provider', () => ({ useGetStartupConfig: () => ({ data: {} }) }));
jest.mock('~/Providers', () => ({ useBadgeRowContext: () => ({}) }));

describe('Natural voice composer menu', () => {
  it('opens the real dropdown in voice-only mode without exposing Skills', async () => {
    render(
      <main>
        <ToolsDropdown voiceOnly />
      </main>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tools Options' }));
    expect(await screen.findByText('Natural Voice Conversation')).toBeVisible();
    expect(screen.getByRole('switch')).toBeDisabled();
    expect(screen.queryByTestId('tools-menu-skills')).not.toBeInTheDocument();
  });

  it('retains existing Skills alongside the unavailable voice entry', async () => {
    render(
      <main>
        <ToolsDropdown />
      </main>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tools Options' }));
    expect(await screen.findByTestId('tools-menu-skills')).toBeVisible();
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
  });
});
