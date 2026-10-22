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

describe('composer tools menu', () => {
  it('keeps Live Voice out of the user tools menu while retaining ordinary tools', async () => {
    render(
      <main>
        <ToolsDropdown />
      </main>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    expect(await screen.findByTestId('tools-menu-skills')).toBeVisible();
    expect(screen.queryByText('Natural Voice Conversation')).not.toBeInTheDocument();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('renders additional actions while keeping the old Live Voice switch absent', async () => {
    render(
      <main>
        <ToolsDropdown additionalItems={[{ id: 'artifacts', label: 'Artifacts' }]} />
      </main>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    expect(await screen.findByText('Artifacts')).toBeVisible();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('shows only additional actions when ordinary tools are unavailable', async () => {
    render(
      <main>
        <ToolsDropdown
          showTools={false}
          additionalItems={[{ id: 'artifacts', label: 'Artifacts' }]}
        />
      </main>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }));
    expect(await screen.findByText('Artifacts')).toBeVisible();
    expect(screen.queryByTestId('tools-menu-skills')).not.toBeInTheDocument();
  });
});
