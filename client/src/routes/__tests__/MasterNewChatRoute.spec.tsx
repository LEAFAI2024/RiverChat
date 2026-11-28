import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import MasterNewChatRoute from '../MasterNewChatRoute';

let mockMasterAgentId: string | null | undefined = 'master-agent';
let mockProvider: 'leaf' | 'openai' = 'leaf';
let mockContextSource: 'server' | 'cache' = 'server';
let mockContextRefetch: jest.Mock;
let mockContextFetching = false;
const mockOpenSpecialAgent = jest.fn();

jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () => ({
    context: {
      data: { masterAgentId: mockMasterAgentId, source: mockContextSource },
      refetch: mockContextRefetch,
      isFetching: mockContextFetching,
    },
  }),
}));
jest.mock('~/data-provider/Leaf/useSpecialAgent', () => ({
  __esModule: true,
  default: () => mockOpenSpecialAgent,
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'test-user', provider: mockProvider } }),
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('@librechat/client', () => ({
  Button: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
  Spinner: () => <span data-testid="spinner" />,
}));
jest.mock('../ChatRoute', () => ({
  __esModule: true,
  default: function MockChatRoute({ defaultAgentId }: { defaultAgentId?: string }) {
    const { useLocation, useNavigate, useParams } = jest.requireActual('react-router-dom');
    const location = useLocation();
    const navigate = useNavigate();
    const { conversationId } = useParams();
    return (
      <div
        data-testid="chat-route"
        data-path={location.pathname}
        data-conversation-id={conversationId}
        data-search={location.search}
        data-hash={location.hash}
        data-default-agent-id={defaultAgentId}
      >
        <button
          type="button"
          onClick={() => {
            mockMasterAgentId = 'updated-master-agent';
            navigate('/c/new?projectId=bbbbbbbbbbbbbbbbbbbbbbbb');
          }}
        >
          switch-project-context
        </button>
      </div>
    );
  },
}));

function routeElement(entry: string) {
  return (
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/c/:conversationId" element={<MasterNewChatRoute />} />
        <Route path="/assistant" element={<div data-testid="master-workspace" />} />
        <Route path="/agents" element={<div data-testid="agent-marketplace" />} />
        <Route path="/social/rooms" element={<div data-testid="social-rooms-page" />} />
      </Routes>
    </MemoryRouter>
  );
}

function renderRoute(entry: string) {
  return render(routeElement(entry));
}

beforeEach(() => {
  mockMasterAgentId = 'master-agent';
  mockProvider = 'leaf';
  mockContextSource = 'server';
  mockContextRefetch = jest.fn().mockResolvedValue({ data: { masterAgentId: 'master-agent' } });
  mockContextFetching = false;
  mockOpenSpecialAgent.mockReset().mockResolvedValue(true);
});

it('routes a bare Leaf new-chat URL to the Master Agent chat route', () => {
  renderRoute('/c/new');

  expect(screen.getByTestId('chat-route')).toHaveAttribute('data-conversation-id', 'new');
  expect(screen.getByTestId('chat-route')).toHaveAttribute('data-default-agent-id', 'master-agent');
  expect(screen.queryByTestId('social-rooms-page')).not.toBeInTheDocument();
});

it.each([
  ['764', 'aaaaaaaaaaaaaaaaaaaaaaaa'],
  ['765', 'bbbbbbbbbbbbbbbbbbbbbbbb'],
])('binds the server Master to a new chat in Project %s', (_projectLabel, expectedProjectId) => {
  renderRoute(`/c/new?projectId=${expectedProjectId}`);

  expect(screen.getByTestId('chat-route')).toHaveAttribute('data-default-agent-id', 'master-agent');
  expect(screen.getByTestId('chat-route')).toHaveAttribute(
    'data-search',
    `?projectId=${expectedProjectId}`,
  );
});

it('uses the latest server Master identity after Project context changes', () => {
  renderRoute('/c/new?projectId=aaaaaaaaaaaaaaaaaaaaaaaa');

  expect(screen.getByTestId('chat-route')).toHaveAttribute('data-default-agent-id', 'master-agent');
  fireEvent.click(screen.getByRole('button', { name: 'switch-project-context' }));

  expect(screen.getByTestId('chat-route')).toHaveAttribute(
    'data-default-agent-id',
    'updated-master-agent',
  );
  expect(screen.getByTestId('chat-route')).toHaveAttribute(
    'data-search',
    '?projectId=bbbbbbbbbbbbbbbbbbbbbbbb',
  );
});

it('does not choose a default assistant when the server confirms no Master is configured', () => {
  mockMasterAgentId = null;
  renderRoute('/c/new');

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_master_not_configured');
  expect(screen.queryByTestId('chat-route')).not.toBeInTheDocument();
});

it('requires a fresh server identity instead of using the cached Master ID', () => {
  mockContextSource = 'cache';
  renderRoute('/c/new');

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_leaf_master_identity_unverified');
  expect(screen.queryByTestId('chat-route')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
  expect(mockContextRefetch).toHaveBeenCalledTimes(1);
});

it('keeps the configured Master Agent on its persistent workspace', async () => {
  renderRoute('/c/new?endpoint=agents&agent_id=master-agent');

  expect(await screen.findByTestId('master-workspace')).toBeInTheDocument();
  expect(mockOpenSpecialAgent).not.toHaveBeenCalled();
});

it('opens a selected Special Agent in its saved conversation', async () => {
  renderRoute('/c/new?endpoint=agents&agent_id=staff-agent');

  expect(screen.getByRole('status')).toHaveTextContent('com_social_special_agent_opening');
  await waitFor(() => expect(mockOpenSpecialAgent).toHaveBeenCalledWith('staff-agent'));
});

it('preserves an explicitly selected different agent instead of replacing it with the Master', async () => {
  mockContextSource = 'cache';
  renderRoute('/c/new?endpoint=agents&agent_id=staff-agent');

  expect(screen.getByRole('status')).toHaveTextContent('com_social_special_agent_opening');
  await waitFor(() => expect(mockOpenSpecialAgent).toHaveBeenCalledWith('staff-agent'));
  expect(screen.queryByTestId('chat-route')).not.toBeInTheDocument();
});

it('offers a retry when a selected Special Agent cannot be opened', async () => {
  mockOpenSpecialAgent.mockRejectedValueOnce(new Error('resolution failed'));
  renderRoute('/c/new?endpoint=agents&agent_id=staff-agent');

  expect(await screen.findByRole('alert')).toHaveTextContent('com_social_special_agent_open_error');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
  await waitFor(() => expect(mockOpenSpecialAgent).toHaveBeenCalledTimes(2));
});

it('preserves selected non-agent endpoint on Leaf new-chat URLs', () => {
  renderRoute('/c/new?endpoint=chatgpt&model=gpt-test');

  expect(screen.getByTestId('chat-route')).toHaveAttribute(
    'data-search',
    '?endpoint=chatgpt&model=gpt-test',
  );
  expect(screen.queryByTestId('social-rooms-page')).not.toBeInTheDocument();
  expect(mockOpenSpecialAgent).not.toHaveBeenCalled();
});

it('keeps non-Leaf new-chat behavior unchanged', () => {
  mockProvider = 'openai';
  const search = '?endpoint=chatgpt&prompt=unchanged';
  renderRoute(`/c/new${search}`);

  expect(screen.getByTestId('chat-route')).toHaveAttribute('data-search', search);
});

it('preserves existing conversations without redirecting', () => {
  const search = '?endpoint=agents&agent_id=staff-agent';
  renderRoute(`/c/conversation-123${search}`);

  expect(screen.getByTestId('chat-route')).toHaveAttribute(
    'data-conversation-id',
    'conversation-123',
  );
  expect(screen.getByTestId('chat-route')).toHaveAttribute('data-search', search);
  expect(mockOpenSpecialAgent).not.toHaveBeenCalled();
});
