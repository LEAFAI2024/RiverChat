import { render, screen } from '@testing-library/react';
import type { TConversation } from 'librechat-data-provider';
import ConversationEndpointIcon from '../ConversationEndpointIcon';

jest.mock('~/Providers', () => ({
  useAgentsMapContext: () => ({}),
  useAssistantsMapContext: () => ({}),
}));

jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: () => ({ data: {} }),
}));

jest.mock('~/components/Endpoints/EndpointIcon', () => ({
  __esModule: true,
  default: ({ leafBranding }: { leafBranding?: boolean }) => (
    <span data-testid="endpoint-icon" data-leaf-branding={String(leafBranding)} />
  ),
}));

describe('ConversationEndpointIcon', () => {
  const conversation = { endpoint: 'openai' } as unknown as TConversation;

  it('enables LEAF branding for sidebar menu items', () => {
    render(<ConversationEndpointIcon conversation={conversation} context="menu-item" />);

    expect(screen.getByTestId('endpoint-icon')).toHaveAttribute('data-leaf-branding', 'true');
  });

  it('keeps provider icons on project landing cards', () => {
    render(<ConversationEndpointIcon conversation={conversation} context="landing" />);

    expect(screen.getByTestId('endpoint-icon')).toHaveAttribute('data-leaf-branding', 'false');
  });
});
