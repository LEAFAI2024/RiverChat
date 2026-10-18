import React from 'react';
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { EModelEndpoint } from 'librechat-data-provider';
import type {
  Agent,
  Assistant,
  TAssistantsMap,
  TConversation,
  TEndpointsConfig,
} from 'librechat-data-provider';
import EndpointIcon from '../EndpointIcon';

jest.mock('~/components/Endpoints/ConvoIconURL', () => ({
  __esModule: true,
  default: ({
    iconURL,
    modelLabel,
    agentAvatar,
    agentName,
  }: {
    iconURL: string;
    modelLabel?: string;
    agentAvatar?: string;
    agentName?: string;
  }) => (
    <img
      src={iconURL}
      alt={modelLabel || 'Icon'}
      data-testid="convo-url-icon"
      data-agent-avatar={agentAvatar}
      data-agent-name={agentName}
    />
  ),
}));

jest.mock('~/components/Endpoints/MinimalIcon', () => ({
  __esModule: true,
  default: ({ endpoint, iconURL }: { endpoint?: string | null; iconURL?: string }) => (
    <div data-testid="minimal-icon" data-endpoint={endpoint ?? ''} data-icon-url={iconURL ?? ''} />
  ),
}));

const endpointsConfig = {
  [EModelEndpoint.agents]: { order: 0 },
  [EModelEndpoint.assistants]: { order: 1 },
  [EModelEndpoint.google]: { order: 2 },
} as TEndpointsConfig;

const agent = {
  id: 'agent_123',
  name: 'Research Agent',
  avatar: {
    filepath: '/images/agents/agent_123/avatar.png',
    source: 'local',
  },
} as Agent;

const assistant = {
  id: 'assistant_123',
  name: 'Support Assistant',
  metadata: { avatar: '/images/assistants/assistant_123/avatar.png' },
} as unknown as Assistant;

const assistantMap = {
  [EModelEndpoint.assistants]: { [assistant.id]: assistant },
} as TAssistantsMap;

describe('EndpointIcon', () => {
  it('uses the agent avatar when the agents endpoint would otherwise render its default icon', () => {
    const conversation = {
      endpoint: EModelEndpoint.agents,
      agent_id: agent.id,
      iconURL: EModelEndpoint.agents,
    } as TConversation;

    render(
      <EndpointIcon
        conversation={conversation}
        endpointsConfig={endpointsConfig}
        agentsMap={{ [agent.id]: agent }}
        leafBranding
      />,
    );

    const icon = screen.getByTestId('convo-url-icon');
    expect(icon).toHaveAttribute('src', '/images/agents/agent_123/avatar.png');
    expect(icon).toHaveAttribute('alt', 'Research Agent');
  });

  it('uses the assistant avatar before LEAF branding', () => {
    const conversation = {
      endpoint: EModelEndpoint.assistants,
      assistant_id: assistant.id,
      iconURL: EModelEndpoint.assistants,
    } as TConversation;

    render(
      <EndpointIcon
        conversation={conversation}
        endpointsConfig={endpointsConfig}
        assistantMap={assistantMap}
        leafBranding
      />,
    );

    expect(screen.getByTestId('convo-url-icon')).toHaveAttribute(
      'src',
      '/images/assistants/assistant_123/avatar.png',
    );
  });

  it('keeps an explicit model spec icon ahead of the agent avatar', () => {
    const conversation = {
      endpoint: EModelEndpoint.agents,
      agent_id: agent.id,
      spec: 'research-spec',
      iconURL: EModelEndpoint.google,
    } as TConversation;

    render(
      <EndpointIcon
        conversation={conversation}
        endpointsConfig={endpointsConfig}
        agentsMap={{ [agent.id]: agent }}
      />,
    );

    expect(screen.queryByTestId('convo-url-icon')).not.toBeInTheDocument();
    expect(screen.getByTestId('minimal-icon')).toHaveAttribute(
      'data-endpoint',
      EModelEndpoint.google,
    );
  });

  it('resolves provider art when invoked as a plain function, as the mention list does', () => {
    const conversation = { endpoint: EModelEndpoint.google } as TConversation;

    const element = EndpointIcon({
      conversation,
      endpointsConfig,
      context: 'menu-item',
      size: 20,
    });

    render(element);

    expect(screen.getByTestId('minimal-icon')).toHaveAttribute(
      'data-endpoint',
      EModelEndpoint.google,
    );
  });

  it('uses the LEAF logo for generic icons when sidebar branding is enabled', () => {
    const conversation = { endpoint: EModelEndpoint.google } as TConversation;

    render(
      <EndpointIcon
        conversation={conversation}
        endpointsConfig={endpointsConfig}
        leafBranding
        context="menu-item"
      />,
    );

    expect(screen.getByRole('img', { hidden: true })).toHaveAttribute(
      'src',
      '/assets/leaf-chat-logo.jpg',
    );
    expect(screen.queryByTestId('minimal-icon')).not.toBeInTheDocument();
  });

  it('keeps an explicit conversation image ahead of LEAF branding', () => {
    const conversation = {
      endpoint: EModelEndpoint.google,
      iconURL: '/assets/custom-conversation.png',
    } as TConversation;

    render(
      <EndpointIcon
        conversation={conversation}
        endpointsConfig={endpointsConfig}
        leafBranding
        context="menu-item"
      />,
    );

    expect(screen.getByTestId('convo-url-icon')).toHaveAttribute(
      'src',
      '/assets/custom-conversation.png',
    );
  });
});
