import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import MasterNewChatRoute from '../MasterNewChatRoute';

let mockMasterAgentId: string | undefined = 'master-agent';
let mockProvider: 'leaf' | 'openai' = 'leaf';
const mockOpenSpecialAgent = jest.fn();

jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () => ({ context: { data: { masterAgentId: mockMasterAgentId } } }),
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
  default: function MockChatRoute() {
    const { useLocation, useParams } = jest.requireActual('react-router-dom');
    const location = useLocation();
    const { conversationId } = useParams();
    return (
      <div
        data-testid="chat-route"
        data-path={location.pathname}
        data-conversation-id={conversationId}
        data-search={location.search}
        data-hash={location.hash}
      />
    );
  },
}));

function renderRoute(entry: string) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/c/:conversationId" element={<MasterNewChatRoute />} />
        <Route path="/assistant" element={<div data-testid="master-workspace" />} />
        <Route path="/agents" element={<div data-testid="agent-marketplace" />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mockMasterAgentId = 'master-agent';
  mockProvider = 'leaf';
  mockOpenSpecialAgent.mockReset().mockResolvedValue(true);
});

it('routes the bare Leaf new-chat URL to the Agent marketplace', async () => {
  renderRoute('/c/new');

  expect(await screen.findByTestId('agent-marketplace')).toBeInTheDocument();
  expect(screen.queryByTestId('chat-route')).not.toBeInTheDocument();
});

it('routes the configured Master Agent URL to its persistent workspace', async () => {
  renderRoute('/c/new?endpoint=agents&agent_id=master-agent');

  expect(await screen.findByTestId('master-workspace')).toBeInTheDocument();
  expect(screen.queryByTestId('chat-route')).not.toBeInTheDocument();
  expect(mockOpenSpecialAgent).not.toHaveBeenCalled();
});

it('opens a selected Special Agent in its saved conversation', async () => {
  renderRoute('/c/new?endpoint=agents&agent_id=staff-agent');

  expect(screen.getByRole('status')).toHaveTextContent('com_social_special_agent_opening');
  await waitFor(() => expect(mockOpenSpecialAgent).toHaveBeenCalledWith('staff-agent'));
  expect(screen.queryByTestId('chat-route')).not.toBeInTheDocument();
});

it('shows a retryable error when a selected Special Agent cannot be opened', async () => {
  mockOpenSpecialAgent.mockRejectedValueOnce(new Error('resolution failed'));
  renderRoute('/c/new?endpoint=agents&agent_id=staff-agent');

  expect(await screen.findByRole('alert')).toHaveTextContent('com_social_special_agent_open_error');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
  await waitFor(() => expect(mockOpenSpecialAgent).toHaveBeenCalledTimes(2));
  expect(screen.queryByTestId('chat-route')).not.toBeInTheDocument();
});

it('routes a non-Agent endpoint to the Agent marketplace', async () => {
  renderRoute('/c/new?endpoint=chatgpt&model=gpt-test');

  expect(await screen.findByTestId('agent-marketplace')).toBeInTheDocument();
  expect(screen.queryByTestId('chat-route')).not.toBeInTheDocument();
});

it('preserves non-Leaf new-chat behavior', () => {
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
