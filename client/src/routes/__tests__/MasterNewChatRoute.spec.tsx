import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import MasterNewChatRoute from '../MasterNewChatRoute';

let mockLifecycleEnabled = true;
let mockMasterAgentId: string | undefined = 'master-agent';
const mockRefetch = jest.fn();

jest.mock('~/data-provider/Leaf/provider', () => ({
  useOptionalLeafLifecycle: () =>
    mockLifecycleEnabled
      ? { context: { data: { masterAgentId: mockMasterAgentId }, refetch: mockRefetch } }
      : null,
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('@librechat/client', () => ({
  Button: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
}));
jest.mock('../ChatRoute', () => ({
  __esModule: true,
  default: function MockChatRoute({ defaultAgentId }: { defaultAgentId?: string }) {
    const { useLocation, useParams } = jest.requireActual('react-router-dom');
    const location = useLocation();
    const { conversationId } = useParams();
    return (
      <div
        data-testid="chat-route"
        data-path={location.pathname}
        data-conversation-id={conversationId}
        data-default-agent-id={defaultAgentId}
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
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mockLifecycleEnabled = true;
  mockMasterAgentId = 'master-agent';
  mockRefetch.mockReset();
});

it('redirects bare new-chat URLs to the configured Master and preserves URL context', () => {
  renderRoute('/c/new?prompt=hello+world&q=one&q=two&submit=true&projectId=p1#anchor');

  const chatRoute = screen.getByTestId('chat-route');
  expect(chatRoute).toHaveAttribute('data-path', '/c/new');
  expect(chatRoute).toHaveAttribute('data-conversation-id', 'new');
  expect(chatRoute).toHaveAttribute('data-default-agent-id', 'master-agent');
  expect(chatRoute).toHaveAttribute('data-hash', '#anchor');
  const params = new URLSearchParams(chatRoute.getAttribute('data-search') ?? '');
  expect(params.get('endpoint')).toBe('agents');
  expect(params.get('agent_id')).toBe('master-agent');
  expect(params.get('prompt')).toBe('hello world');
  expect(params.getAll('q')).toEqual(['one', 'two']);
  expect(params.get('submit')).toBe('true');
  expect(params.get('projectId')).toBe('p1');
});

it('redirects an unqualified /c/new URL directly to the configured Master', () => {
  renderRoute('/c/new');

  const chatRoute = screen.getByTestId('chat-route');
  expect(chatRoute).toHaveAttribute('data-search', '?endpoint=agents&agent_id=master-agent');
  expect(chatRoute).toHaveAttribute('data-default-agent-id', 'master-agent');
});

it('normalizes an old provider selection to Master and preserves URL context', () => {
  renderRoute(
    '/c/new?endpoint=chatgpt&model=gpt-test&prompt=hello+world&q=one&q=two&submit=true&projectId=p1#anchor',
  );

  const chatRoute = screen.getByTestId('chat-route');
  expect(chatRoute).toHaveAttribute('data-default-agent-id', 'master-agent');
  expect(chatRoute).toHaveAttribute('data-search');
  const params = new URLSearchParams(chatRoute.getAttribute('data-search') ?? '');
  expect(params.get('endpoint')).toBe('agents');
  expect(params.get('agent_id')).toBe('master-agent');
  expect(params.get('prompt')).toBe('hello world');
  expect(params.getAll('q')).toEqual(['one', 'two']);
  expect(params.get('submit')).toBe('true');
  expect(params.get('projectId')).toBe('p1');
  expect(params.has('model')).toBe(false);
  expect(chatRoute).toHaveAttribute('data-hash', '#anchor');
});

it('keeps an explicitly selected marketplace agent', () => {
  mockMasterAgentId = undefined;
  const search = '?endpoint=agents&agent_id=staff-agent&prompt=keep';
  renderRoute(`/c/new${search}#marketplace`);

  const chatRoute = screen.getByTestId('chat-route');
  expect(chatRoute).toHaveAttribute('data-conversation-id', 'new');
  expect(chatRoute).not.toHaveAttribute('data-default-agent-id');
  expect(chatRoute).toHaveAttribute('data-search', search);
  expect(chatRoute).toHaveAttribute('data-hash', '#marketplace');
});

it('passes the configured Master to ChatRoute when the URL already selects it', () => {
  const search = '?endpoint=agents&agent_id=master-agent';
  renderRoute(`/c/new${search}`);

  const chatRoute = screen.getByTestId('chat-route');
  expect(chatRoute).toHaveAttribute('data-search', search);
  expect(chatRoute).toHaveAttribute('data-default-agent-id', 'master-agent');
});

it('preserves existing conversation route parameters without redirecting', () => {
  const search = '?endpoint=agents&agent_id=staff-agent';
  renderRoute(`/c/conversation-123${search}`);

  const chatRoute = screen.getByTestId('chat-route');
  expect(chatRoute).toHaveAttribute('data-conversation-id', 'conversation-123');
  expect(chatRoute).toHaveAttribute('data-search', search);
});

it('leaves non-Leaf new-chat behavior unchanged', () => {
  mockLifecycleEnabled = false;
  const search = '?endpoint=chatgpt&prompt=unchanged';
  renderRoute(`/c/new${search}`);

  expect(screen.getByTestId('chat-route')).toHaveAttribute('data-search', search);
});

it('shows a retryable error when Leaf has no configured Master agent', () => {
  mockMasterAgentId = undefined;
  renderRoute('/c/new');

  expect(screen.getByRole('alert')).toHaveTextContent('com_ui_workspace_master_error');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_retry' }));
  expect(mockRefetch).toHaveBeenCalledTimes(1);
});
