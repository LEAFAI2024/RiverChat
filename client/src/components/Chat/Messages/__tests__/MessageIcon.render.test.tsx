import React from 'react';
import { render, screen } from '@testing-library/react';
import { EModelEndpoint } from 'librechat-data-provider';
import type { Agent, TMessage } from 'librechat-data-provider';
import type { TMessageIcon } from '~/common';
import { useAuthContext } from '~/hooks/AuthContext';

jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  getEndpointField: jest.fn(() => ''),
}));
jest.mock('~/data-provider', () => ({
  useGetEndpointsQuery: jest.fn(() => ({ data: {} })),
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: jest.fn(() => ({ user: { provider: 'local' } })),
}));
jest.mock('~/components/Agents/Appearance', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    mockIconRenderCount.current += 1;
    const agent = props.agent as { id: string; name: string };
    return (
      <div
        data-testid="agent-appearance"
        data-agent-id={agent.id}
        data-agent-name={agent.name}
        data-size={props.size as string}
      />
    );
  },
}));
jest.mock('~/utils', () => ({
  getIconEndpoint: jest.fn(() => 'agents'),
}));

const mockIconRenderCount = { current: 0 };
const mockAgentsMap: Record<string, Agent> = {};
let mockMasterAgentId: string | undefined;

jest.mock('~/Providers/AgentsMapContext', () => ({
  useAgentsMapContext: () => mockAgentsMap,
}));
jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () =>
    mockMasterAgentId ? { context: { data: { masterAgentId: mockMasterAgentId } } } : null,
}));

jest.mock('~/components/Endpoints/ConvoIconURL', () => {
  const ConvoIconURL = (props: Record<string, unknown>) => {
    mockIconRenderCount.current += 1;
    return <div data-testid="convo-icon-url" data-icon-url={props.iconURL as string} />;
  };
  ConvoIconURL.displayName = 'ConvoIconURL';
  return { __esModule: true, default: ConvoIconURL };
});
jest.mock('~/components/Endpoints/Icon', () => {
  const Icon = (props: Record<string, unknown>) => {
    mockIconRenderCount.current += 1;
    return <div data-testid="icon" data-icon-url={props.iconURL as string} />;
  };
  Icon.displayName = 'Icon';
  return { __esModule: true, default: Icon };
});

import MessageIcon from '../MessageIcon';

const makeAgent = (overrides?: Partial<Agent>): Agent =>
  ({
    id: 'agent_123',
    name: 'GitHub Agent',
    avatar: { filepath: '/images/agent-avatar.png' },
    ...overrides,
  }) as Agent;

const baseIconData: TMessageIcon = {
  endpoint: EModelEndpoint.agents,
  model: 'agent_123',
  iconURL: undefined,
  modelLabel: 'GitHub Agent',
  isCreatedByUser: false,
};

describe('MessageIcon render cycles', () => {
  beforeEach(() => {
    mockIconRenderCount.current = 0;
    mockMasterAgentId = undefined;
    Object.keys(mockAgentsMap).forEach((id) => delete mockAgentsMap[id]);
    (useAuthContext as jest.Mock).mockReturnValue({ user: { provider: 'local' } });
  });

  it('uses the LEAF assistant face for messages in a LEAF session', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ user: { provider: 'leaf' } });
    const { container } = render(<MessageIcon iconData={baseIconData} />);
    expect(container.querySelector('svg[data-mood="neutral"]')).toBeInTheDocument();
  });

  it('uses the active Master Agent appearance for agent-authored messages', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ user: { provider: 'local' } });
    const master = makeAgent({ id: 'master-id', name: 'LEAF Assistant' });

    render(<MessageIcon iconData={baseIconData} agent={master} />);

    expect(screen.getByTestId('agent-appearance')).toHaveAttribute('data-agent-id', 'master-id');
    expect(screen.getByTestId('agent-appearance')).toHaveAttribute('data-size', 'icon');
  });

  it('resolves the Master Agent by its lifecycle ID for non-LEAF auth providers', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ user: { provider: 'local' } });
    const master = makeAgent({ id: 'master-id', name: 'LEAF Assistant' });
    mockMasterAgentId = 'master-id';
    mockAgentsMap['master-id'] = master;

    render(
      <MessageIcon
        iconData={{ ...baseIconData, model: 'provider-model' }}
        conversationAgentId="master-id"
      />,
    );

    expect(screen.getByTestId('agent-appearance')).toHaveAttribute('data-agent-id', 'master-id');
    expect(screen.getByTestId('agent-appearance')).toHaveAttribute('data-size', 'icon');
  });

  it('does not guess a Master Agent appearance when the lifecycle ID is not authorized', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ user: { provider: 'local' } });
    mockMasterAgentId = 'master-not-in-view-map';

    const { container } = render(
      <MessageIcon iconData={baseIconData} conversationAgentId="master-not-in-view-map" />,
    );

    expect(screen.queryByTestId('agent-appearance')).not.toBeInTheDocument();
    expect(screen.getByTestId('icon')).toBeInTheDocument();
    expect(container.querySelector('svg[data-mood="neutral"]')).not.toBeInTheDocument();
  });

  it('does not use the Master avatar for a different Agent conversation', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ user: { provider: 'local' } });
    const master = makeAgent({ id: 'master-id', name: 'LEAF Assistant' });
    mockMasterAgentId = 'master-id';
    mockAgentsMap['master-id'] = master;

    render(
      <MessageIcon iconData={baseIconData} conversationAgentId="staff-id" />,
    );

    expect(screen.queryByTestId('agent-appearance')).not.toBeInTheDocument();
    expect(screen.getByTestId('icon')).toBeInTheDocument();
  });

  it('does not replace the user avatar with the LEAF brand', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ user: { provider: 'leaf' } });
    render(<MessageIcon iconData={{ ...baseIconData, isCreatedByUser: true }} />);
    expect(screen.queryByRole('img', { hidden: true })).not.toBeInTheDocument();
    expect(screen.getByTestId('icon')).toBeInTheDocument();
  });

  it('shows the saved sender appearance instead of the active Agent appearance', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ user: { provider: 'local' } });
    const staff = makeAgent({ id: 'staff-id', name: 'Staff Agent' });
    render(
      <MessageIcon
        iconData={{ ...baseIconData, isCreatedByUser: false }}
        agent={makeAgent({ id: 'master-id', name: 'LEAF Assistant' })}
        socialAgent={staff}
        socialSource={
          {
            kind: 'openim',
            agentId: 'staff-id',
            agentName: 'Staff Agent',
          } as TMessage['socialSource']
        }
      />,
    );

    expect(screen.getByTestId('agent-appearance')).toHaveAttribute('data-agent-id', 'staff-id');
    expect(screen.getByTestId('agent-appearance')).toHaveAttribute(
      'data-agent-name',
      'Staff Agent',
    );
  });

  it('uses the active Agent for an OpenIM message only when its ID matches the trusted sender ID', () => {
    const staff = makeAgent({ id: 'staff-id', name: 'Staff Agent' });

    render(
      <MessageIcon
        iconData={{ ...baseIconData, isCreatedByUser: false }}
        agent={staff}
        socialSource={
          {
            kind: 'openim',
            agentId: 'staff-id',
            agentName: 'Staff Agent',
          } as TMessage['socialSource']
        }
      />,
    );

    expect(screen.getByTestId('agent-appearance')).toHaveAttribute('data-agent-id', 'staff-id');
  });

  it('falls back to a neutral face when the social Agent is not in the permitted map', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ user: { provider: 'local' } });

    const { container } = render(
      <MessageIcon
        iconData={{ ...baseIconData, isCreatedByUser: false }}
        agent={makeAgent({ id: 'master-id', name: 'LEAF Assistant' })}
        socialSource={
          {
            kind: 'openim',
            agentId: 'staff-id',
            agentName: 'Staff Agent',
          } as TMessage['socialSource']
        }
      />,
    );

    expect(container.querySelector('svg[data-mood="neutral"]')).toBeInTheDocument();
    expect(screen.queryByTestId('agent-appearance')).not.toBeInTheDocument();
  });

  it('updates the sender appearance after the permitted Agent catalog loads', () => {
    (useAuthContext as jest.Mock).mockReturnValue({ user: { provider: 'local' } });
    const socialSource = {
      kind: 'openim',
      agentId: 'staff-id',
      agentName: 'Staff Agent',
    } as TMessage['socialSource'];
    const iconData = { ...baseIconData, isCreatedByUser: false };
    const { rerender, container } = render(
      <MessageIcon iconData={iconData} socialSource={socialSource} />,
    );
    expect(container.querySelector('svg[data-mood="neutral"]')).toBeInTheDocument();

    rerender(
      <MessageIcon
        iconData={iconData}
        socialAgent={makeAgent({ id: 'staff-id', name: 'Staff Agent' })}
        socialSource={socialSource}
      />,
    );

    expect(screen.getByTestId('agent-appearance')).toHaveAttribute('data-agent-id', 'staff-id');
  });

  it('renders once on initial mount', () => {
    render(<MessageIcon iconData={baseIconData} agent={makeAgent()} />);
    expect(mockIconRenderCount.current).toBe(1);
  });

  it('renders same-origin absolute model spec icon URLs directly', () => {
    render(
      <MessageIcon
        iconData={{
          ...baseIconData,
          iconURL: '/assets/clickhouse-logo.svg',
        }}
      />,
    );

    expect(screen.getByTestId('convo-icon-url')).toHaveAttribute(
      'data-icon-url',
      '/assets/clickhouse-logo.svg',
    );
  });

  it('does not re-render when parent re-renders with same field values but new object references', () => {
    const agent = makeAgent();
    const { rerender } = render(<MessageIcon iconData={baseIconData} agent={agent} />);
    mockIconRenderCount.current = 0;

    rerender(<MessageIcon iconData={{ ...baseIconData }} agent={makeAgent()} />);

    expect(mockIconRenderCount.current).toBe(0);
  });

  it('re-renders when the Agent ID changes because its appearance may differ', () => {
    const agent1 = makeAgent();
    const { rerender } = render(<MessageIcon iconData={baseIconData} agent={agent1} />);
    mockIconRenderCount.current = 0;

    const agent2 = makeAgent({ id: 'agent_456' });
    rerender(<MessageIcon iconData={baseIconData} agent={agent2} />);

    expect(mockIconRenderCount.current).toBe(1);
  });

  it('re-renders when agent avatar filepath changes', () => {
    const agent1 = makeAgent();
    const { rerender } = render(<MessageIcon iconData={baseIconData} agent={agent1} />);
    mockIconRenderCount.current = 0;

    const agent2 = makeAgent({ avatar: { filepath: '/images/new-avatar.png', source: 'local' } });
    rerender(<MessageIcon iconData={baseIconData} agent={agent2} />);

    expect(mockIconRenderCount.current).toBe(1);
  });

  it('re-renders when agent goes from undefined to defined (name changes from undefined to string)', () => {
    const { rerender } = render(<MessageIcon iconData={baseIconData} agent={undefined} />);
    mockIconRenderCount.current = 0;

    rerender(<MessageIcon iconData={baseIconData} agent={makeAgent()} />);

    expect(mockIconRenderCount.current).toBe(1);
  });

  describe('simulates message lifecycle', () => {
    it('renders exactly twice during new message + streaming start: initial render + modelLabel update', () => {
      const initialIconData: TMessageIcon = {
        endpoint: EModelEndpoint.agents,
        model: 'agent_123',
        iconURL: undefined,
        modelLabel: '',
        isCreatedByUser: false,
      };
      const agent = makeAgent();

      const { rerender } = render(<MessageIcon iconData={initialIconData} agent={agent} />);

      const streamingIconData: TMessageIcon = {
        ...initialIconData,
        modelLabel: 'GitHub Agent',
      };

      rerender(<MessageIcon iconData={streamingIconData} agent={agent} />);

      expect(mockIconRenderCount.current).toBe(2);
    });

    it('does NOT re-render on subsequent streaming chunks (content changes, isSubmitting stays true)', () => {
      const iconData: TMessageIcon = {
        endpoint: EModelEndpoint.agents,
        model: 'agent_123',
        iconURL: undefined,
        modelLabel: 'GitHub Agent',
        isCreatedByUser: false,
      };
      const agent = makeAgent();

      const { rerender } = render(<MessageIcon iconData={iconData} agent={agent} />);
      mockIconRenderCount.current = 0;

      for (let i = 0; i < 5; i++) {
        rerender(<MessageIcon iconData={{ ...iconData }} agent={makeAgent()} />);
      }

      expect(mockIconRenderCount.current).toBe(0);
    });

    it('does NOT re-render when agentsMap context updates with same agent data', () => {
      const iconData: TMessageIcon = {
        endpoint: EModelEndpoint.agents,
        model: 'agent_123',
        iconURL: undefined,
        modelLabel: 'GitHub Agent',
        isCreatedByUser: false,
      };

      const agent1 = makeAgent();
      const { rerender } = render(<MessageIcon iconData={iconData} agent={agent1} />);
      mockIconRenderCount.current = 0;

      const agent2 = makeAgent();
      expect(agent1).not.toBe(agent2);
      rerender(<MessageIcon iconData={iconData} agent={agent2} />);

      expect(mockIconRenderCount.current).toBe(0);
    });
  });
});
