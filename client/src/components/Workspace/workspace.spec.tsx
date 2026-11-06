import { webcrypto } from 'node:crypto';
import { Provider, createStore } from 'jotai';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { dataService, QueryKeys } from 'librechat-data-provider';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type {
  WorkspaceConversation,
  TAgentQueuedTurnReceipt,
  Agent,
} from 'librechat-data-provider';
import PrimaryAssistant from '~/components/UnifiedSidebar/PrimaryAssistant';
import Workspace from './index';

jest.mock('~/hooks/useLocalize', () => ({
  __esModule: true,
  default: () => (key: string, options?: { id?: string }) =>
    options?.id ? `${key}: ${options.id}` : key,
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
const mockNewChatClick = jest.fn();
jest.mock('~/hooks/Conversations/useNewChat', () => ({
  __esModule: true,
  default: () => ({ handleNewChatClick: mockNewChatClick }),
}));
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'account-1', provider: 'local' } }),
}));
jest.mock('~/components/Chat/Menus/OpenSidebar', () => ({ __esModule: true, default: () => null }));
jest.mock('~/hooks/Nav/useSidebarToggle', () => ({
  __esModule: true,
  default: () => ({ setSidebarOpen: (_open: boolean, after?: () => void) => after?.() }),
}));
jest.mock('~/hooks/Roles/useHasAccess', () => ({ __esModule: true, default: () => true }));
jest.mock('librechat-data-provider', () => {
  const actual = jest.requireActual('librechat-data-provider');
  return {
    ...actual,
    dataService: {
      ...actual.dataService,
      listAgents: jest.fn(),
      getWorkspaceSettings: jest.fn(),
      ensureWorkspaceMaster: jest.fn(),
      listWorkspaceWindows: jest.fn(),
      updateWorkspaceDescription: jest.fn(),
      dispatchWorkspaceWork: jest.fn(),
    },
  };
});

Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
const api = jest.mocked(dataService);
const savedAgent: Agent = {
  id: 'agent_saved',
  name: 'Coordinator',
  description: 'Coordinates work',
  created_at: 1,
  avatar: null,
  provider: 'openAI',
  model: 'test-model',
  model_parameters: {
    temperature: null,
    maxContextTokens: null,
    max_context_tokens: null,
    max_output_tokens: null,
    top_p: null,
    frequency_penalty: null,
    presence_penalty: null,
  },
};
const target: WorkspaceConversation = {
  conversationId: 'target-1',
  title: 'Maintenance',
  description: 'Inspect pumps',
  descriptionRevision: 3,
  projectId: 'project-1',
  isMaster: false,
};
const master: WorkspaceConversation = {
  conversationId: 'master-1',
  title: 'Master',
  description: 'Coordinate work',
  descriptionRevision: 1,
  isMaster: true,
};
const receipt: TAgentQueuedTurnReceipt = {
  conversationId: 'target-1',
  parentMessageId: 'root',
  clientRequestId: 'request-1',
  text: 'Inspect pump A',
  queuedTurnId: 'queued-1',
  status: 'queued',
  revision: 1,
  createdAt: '2026-10-26T00:00:00Z',
  updatedAt: '2026-10-26T00:00:00Z',
};

function Location() {
  return <output aria-label="location">{useLocation().pathname}</output>;
}

function setup(sidebar = false) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => {} },
  });
  queryClient.setQueryData([QueryKeys.endpoints], { agents: {} });
  const onNavigate = jest.fn();
  const result = render(
    <Provider store={createStore()}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/workspace']}>
          {sidebar ? <PrimaryAssistant onNavigate={onNavigate} /> : <Workspace />}
          <Location />
        </MemoryRouter>
      </QueryClientProvider>
    </Provider>,
  );
  return { ...result, onNavigate, queryClient };
}

beforeEach(() => {
  jest.resetAllMocks();
  localStorage.clear();
  api.listAgents.mockResolvedValue({
    object: 'list',
    data: [],
    has_more: false,
    first_id: '',
    last_id: '',
  });
  api.getWorkspaceSettings.mockResolvedValue({
    enabled: true,
    todoWakeEnabled: false,
    masterAgentConfigured: true,
    maxDescriptionLength: 4000,
    maxDispatchLength: 8000,
  });
  api.ensureWorkspaceMaster.mockResolvedValue({ conversation: master });
  api.listWorkspaceWindows.mockResolvedValue({ items: [target] });
  api.updateWorkspaceDescription.mockImplementation(
    async (conversationId, { description, revision }) => ({
      conversation: { ...target, conversationId, description, descriptionRevision: revision + 1 },
    }),
  );
  api.dispatchWorkspaceWork.mockResolvedValue({ conversationId: target.conversationId, receipt });
  jest.spyOn(crypto, 'randomUUID').mockReturnValue('00000000-0000-4000-8000-000000000001');
});

it('opens the server Master only, reports a failure inline, and retries without navigating to a new room', async () => {
  api.ensureWorkspaceMaster.mockRejectedValueOnce(new Error('private provider diagnostic'));
  const { onNavigate } = setup(true);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_leaf_assistant' })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_assistant' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_workspace_master_error');
  expect(screen.queryByText('private provider diagnostic')).not.toBeInTheDocument();
  expect(screen.getByLabelText('location')).toHaveTextContent('/workspace');
  expect(onNavigate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_retry' }));
  await waitFor(() => expect(screen.getByLabelText('location')).toHaveTextContent('/c/master-1'));
  expect(api.ensureWorkspaceMaster).toHaveBeenCalledWith({ leafRoom: undefined });
  expect(onNavigate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('link', { name: 'com_ui_workspace_title' })).toHaveAttribute(
    'href',
    '/workspace',
  );
});

it('preserves renaming and focus restoration', () => {
  setup(true);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_rename_leaf_assistant' }));
  fireEvent.change(
    screen.getByRole('textbox', { name: 'com_ui_leaf_assistant_name_placeholder' }),
    { target: { value: 'Facilities helper' } },
  );
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_leaf_assistant_save_name' }));
  expect(screen.getByRole('button', { name: 'Facilities helper' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_rename_leaf_assistant' })).toHaveFocus();
});

it('searches from the first page and loads the server cursor', async () => {
  api.listWorkspaceWindows
    .mockResolvedValueOnce({ items: [target], nextCursor: 'page-2' })
    .mockResolvedValueOnce({
      items: [{ ...target, conversationId: 'target-2', title: 'Plumbing' }],
    });
  setup();
  expect(await screen.findByText('Maintenance')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_more' }));
  await waitFor(() =>
    expect(api.listWorkspaceWindows).toHaveBeenCalledWith({ search: '', cursor: 'page-2' }),
  );
  fireEvent.change(screen.getByLabelText('com_ui_workspace_search'), {
    target: { value: 'pumps' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_search' }));
  await waitFor(() =>
    expect(api.listWorkspaceWindows).toHaveBeenCalledWith({ search: 'pumps', cursor: undefined }),
  );
});

it('retains an unsaved purpose after CAS rejection and uses the new revision only after reopening', async () => {
  api.updateWorkspaceDescription.mockRejectedValueOnce({ response: { status: 409 } });
  setup();
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_workspace_edit' }));
  fireEvent.change(screen.getByLabelText('com_ui_workspace_description'), {
    target: { value: 'My purpose' },
  });
  api.listWorkspaceWindows.mockResolvedValue({
    items: [{ ...target, description: 'Other editor', descriptionRevision: 4 }],
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_workspace_save_error');
  expect(api.updateWorkspaceDescription).toHaveBeenCalledWith('target-1', {
    description: 'My purpose',
    revision: 3,
  });
  expect(screen.getByLabelText('com_ui_workspace_description')).toHaveValue('My purpose');
  await waitFor(() => expect(api.listWorkspaceWindows).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_cancel' }));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_edit' }));
  expect(screen.getByLabelText('com_ui_workspace_description')).toHaveValue('Other editor');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_save' }));
  await waitFor(() =>
    expect(api.updateWorkspaceDescription).toHaveBeenLastCalledWith('target-1', {
      description: 'Other editor',
      revision: 4,
    }),
  );
});

it('blocks dispatch when Master fails and preserves the request identity across dispatch retries', async () => {
  api.ensureWorkspaceMaster.mockRejectedValueOnce(new Error('configuration missing'));
  api.dispatchWorkspaceWork.mockRejectedValueOnce(new Error('connection interrupted'));
  setup();
  await screen.findByText('Maintenance');
  fireEvent.change(screen.getByLabelText('com_ui_workspace_instruction'), {
    target: { value: 'Inspect pump A' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_dispatch' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_workspace_master_error');
  expect(api.dispatchWorkspaceWork).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_retry' }));
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('com_ui_workspace_dispatch_error'),
  );
  const request = api.dispatchWorkspaceWork.mock.calls[0][0];
  expect(request).toEqual({
    sourceConversationId: 'master-1',
    targetConversationId: 'target-1',
    descriptionRevision: 3,
    instruction: 'Inspect pump A',
    clientRequestId: expect.any(String),
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_retry' }));
  expect(await screen.findByText('com_ui_workspace_receipt: queued-1')).toBeInTheDocument();
  expect(api.dispatchWorkspaceWork.mock.calls[1][0]).toEqual(request);
  expect(api.ensureWorkspaceMaster).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('link', { name: 'com_ui_workspace_open_target' })).toHaveAttribute(
    'href',
    '/c/target-1',
  );
});

it('shows list failure and an empty result only after a successful retry', async () => {
  api.listWorkspaceWindows
    .mockRejectedValueOnce(new Error('unavailable'))
    .mockResolvedValue({ items: [] });
  setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_workspace_list_error');
  expect(screen.queryByText('com_ui_workspace_empty')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_retry' }));
  expect(await screen.findByText('com_ui_workspace_empty')).toBeInTheDocument();
});

it('uses the existing new-chat entry only after explicit disabled settings', async () => {
  api.getWorkspaceSettings.mockResolvedValue({
    enabled: false,
    todoWakeEnabled: false,
    masterAgentConfigured: false,
    maxDescriptionLength: 4000,
    maxDispatchLength: 8000,
  });
  setup(true);
  const entry = await screen.findByRole('link', { name: 'com_ui_leaf_assistant' });
  expect(entry).toHaveAttribute('href', '/c/new');
  fireEvent.click(entry);
  expect(mockNewChatClick).toHaveBeenCalledTimes(1);
  expect(api.ensureWorkspaceMaster).not.toHaveBeenCalled();
});

it('does not switch to new chat when settings fail and recovers after Retry', async () => {
  api.getWorkspaceSettings.mockRejectedValueOnce(new Error('offline'));
  setup(true);
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_workspace_settings_error');
  expect(screen.queryByRole('link', { name: 'com_ui_leaf_assistant' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_leaf_assistant' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_retry' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'com_ui_leaf_assistant' })).toBeEnabled(),
  );
  expect(mockNewChatClick).not.toHaveBeenCalled();
});

it('does not list windows when disabled, and explains missing agent configuration', async () => {
  api.getWorkspaceSettings.mockResolvedValue({
    enabled: false,
    todoWakeEnabled: false,
    masterAgentConfigured: false,
    maxDescriptionLength: 4000,
    maxDispatchLength: 8000,
  });
  const disabled = setup();
  expect(await screen.findByText('com_ui_workspace_disabled')).toBeInTheDocument();
  expect(api.listWorkspaceWindows).not.toHaveBeenCalled();
  disabled.unmount();
  api.getWorkspaceSettings.mockResolvedValue({
    enabled: true,
    todoWakeEnabled: false,
    masterAgentConfigured: false,
    maxDescriptionLength: 4000,
    maxDispatchLength: 8000,
  });
  setup();
  expect(
    await screen.findByRole('heading', { name: 'com_ui_workspace_setup' }),
  ).toBeInTheDocument();
  await screen.findByText('Maintenance');
  fireEvent.change(screen.getByLabelText('com_ui_workspace_instruction'), {
    target: { value: 'Inspect pump A' },
  });
  expect(screen.getByRole('button', { name: 'com_ui_workspace_dispatch' })).toBeDisabled();
  expect(api.dispatchWorkspaceWork).not.toHaveBeenCalled();
});

it('uses the configured server limits without replacing drafts after a dispatch failure', async () => {
  api.getWorkspaceSettings.mockResolvedValue({
    enabled: true,
    todoWakeEnabled: false,
    masterAgentConfigured: true,
    maxDescriptionLength: 20,
    maxDispatchLength: 30,
  });
  api.dispatchWorkspaceWork.mockRejectedValueOnce(new Error('offline'));
  setup();
  fireEvent.click(await screen.findByRole('button', { name: 'com_ui_workspace_edit' }));
  expect(screen.getByLabelText('com_ui_workspace_description')).toHaveAttribute('maxlength', '20');
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_cancel' }));
  const input = screen.getByLabelText('com_ui_workspace_instruction');
  expect(input).toHaveAttribute('maxlength', '30');
  fireEvent.change(input, { target: { value: 'Inspect pump A' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_dispatch' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_workspace_dispatch_error');
  expect(input).toHaveValue('Inspect pump A');
  expect(screen.queryByText('com_ui_workspace_receipt: queued-1')).not.toBeInTheDocument();
});

it('requires an explicit saved-agent choice, filters ephemeral agents, and retains selection on setup failure', async () => {
  api.getWorkspaceSettings.mockResolvedValue({
    enabled: true,
    todoWakeEnabled: false,
    masterAgentConfigured: false,
    maxDescriptionLength: 2000,
    maxDispatchLength: 8000,
  });
  api.listAgents.mockResolvedValue({
    object: 'list',
    data: [savedAgent, { ...savedAgent, id: 'openAI_ephemeral', name: 'Unsaved' }],
    has_more: false,
    first_id: savedAgent.id,
    last_id: 'openAI_ephemeral',
  });
  api.ensureWorkspaceMaster.mockRejectedValueOnce(new Error('private agent error'));
  setup();
  const select = await screen.findByRole('combobox', { name: 'com_ui_workspace_saved_agent' });
  expect(select).toHaveValue('');
  expect(screen.queryByRole('option', { name: 'Unsaved' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_workspace_setup' })).toBeDisabled();
  expect(api.ensureWorkspaceMaster).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: savedAgent.id } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_setup' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_workspace_master_error');
  expect(select).toHaveValue(savedAgent.id);
  expect(screen.queryByText('private agent error')).not.toBeInTheDocument();
  expect(api.ensureWorkspaceMaster).toHaveBeenCalledWith({
    agentId: savedAgent.id,
    leafRoom: undefined,
  });
  api.getWorkspaceSettings.mockResolvedValue({
    enabled: true,
    todoWakeEnabled: false,
    masterAgentConfigured: true,
    maxDescriptionLength: 2000,
    maxDispatchLength: 8000,
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_setup' }));
  expect(await screen.findByText('com_ui_workspace_master_ready')).toBeInTheDocument();
  expect(
    screen.queryByRole('combobox', { name: 'com_ui_workspace_saved_agent' }),
  ).not.toBeInTheDocument();
});

it('offers the existing Agent Builder when no saved agent is available', async () => {
  api.getWorkspaceSettings.mockResolvedValue({
    enabled: true,
    todoWakeEnabled: false,
    masterAgentConfigured: false,
    maxDescriptionLength: 2000,
    maxDispatchLength: 8000,
  });
  api.listAgents.mockResolvedValue({
    object: 'list',
    data: [{ ...savedAgent, id: 'ephemeral', name: 'Unsaved' }],
    has_more: false,
    first_id: 'ephemeral',
    last_id: 'ephemeral',
  });
  setup();
  const openBuilder = jest.fn();
  const target = document.createElement('button');
  target.dataset.testid = 'nav-panel-agents';
  target.setAttribute('aria-pressed', 'false');
  target.addEventListener('click', openBuilder);
  document.body.appendChild(target);
  try {
    fireEvent.click(await screen.findByRole('button', { name: 'com_ui_workspace_builder' }));
    expect(openBuilder).toHaveBeenCalledTimes(1);
    expect(api.ensureWorkspaceMaster).not.toHaveBeenCalled();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  } finally {
    target.remove();
  }
});

it('directs users to their administrator when agent creation is managed in the back office', async () => {
  api.getWorkspaceSettings.mockResolvedValue({
    enabled: true,
    todoWakeEnabled: false,
    masterAgentConfigured: false,
    maxDescriptionLength: 2000,
    maxDispatchLength: 8000,
  });
  const { queryClient } = setup();
  act(() => {
    queryClient.setQueryData([QueryKeys.endpoints], { agents: { disableBuilder: true } });
  });
  expect(await screen.findByText('com_ui_workspace_admin_managed_agents')).toBeInTheDocument();
  expect(screen.queryByText('com_ui_workspace_no_agents')).not.toBeInTheDocument();
  expect(screen.queryByText('com_ui_workspace_builder_access')).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: 'com_ui_workspace_builder' }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'com_ui_workspace_refresh_agents' })).toBeEnabled();
});

it('retries an agent-list failure without pretending that no saved agents exist', async () => {
  api.getWorkspaceSettings.mockResolvedValue({
    enabled: true,
    todoWakeEnabled: false,
    masterAgentConfigured: false,
    maxDescriptionLength: 2000,
    maxDispatchLength: 8000,
  });
  api.listAgents.mockRejectedValueOnce({ isAxiosError: true, response: { status: 403 } });
  setup();
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_workspace_agents_error');
  expect(screen.queryByText('com_ui_workspace_no_agents')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_retry' }));
  expect(await screen.findByText('com_ui_workspace_no_agents')).toBeInTheDocument();
});

it('allows purpose editing after queue acceptance without treating it as task cancellation', async () => {
  api.updateWorkspaceDescription.mockResolvedValue({
    conversation: { ...target, description: 'Inspect valves', descriptionRevision: 4 },
  });
  setup();
  await screen.findByText('Maintenance');
  fireEvent.change(screen.getByLabelText('com_ui_workspace_instruction'), {
    target: { value: 'Inspect pump A' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_dispatch' }));
  expect(await screen.findByText('com_ui_workspace_receipt: queued-1')).toBeInTheDocument();
  const edit = screen.getByRole('button', { name: 'com_ui_workspace_edit' });
  expect(edit).toBeEnabled();
  fireEvent.click(edit);
  expect(screen.getByLabelText('com_ui_workspace_description')).toHaveAttribute(
    'aria-describedby',
    'purpose-help-target-1',
  );
  expect(screen.getByText('com_ui_workspace_purpose_help')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('com_ui_workspace_description'), {
    target: { value: 'Inspect valves' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_save' }));
  await waitFor(() =>
    expect(api.updateWorkspaceDescription).toHaveBeenCalledWith('target-1', {
      description: 'Inspect valves',
      revision: 3,
    }),
  );
  expect(screen.getByLabelText('com_ui_workspace_instruction')).toHaveValue('Inspect pump A');
  expect(screen.getByText('com_ui_workspace_receipt: queued-1')).toBeInTheDocument();
});

it.each([
  ['WINDOW_DESCRIPTION_CHANGED', 409],
  ['WINDOW_NOT_STARTED', 409],
  ['WINDOW_AGENT_UNSUPPORTED', 501],
  ['WINDOW_AGENT_FORBIDDEN', 403],
  ['INVALID_WORKSPACE_DISPATCH', 400],
])(
  'allows explicit preparation after %s without losing text or reusing the rejected ID',
  async (code, status) => {
    api.dispatchWorkspaceWork.mockRejectedValueOnce({
      isAxiosError: true,
      response: { status, data: { code } },
    });
    jest
      .mocked(crypto.randomUUID)
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000001')
      .mockReturnValueOnce('00000000-0000-4000-8000-000000000002');
    setup();
    await screen.findByText('Maintenance');
    const input = screen.getByLabelText('com_ui_workspace_instruction');
    fireEvent.change(input, { target: { value: 'Inspect pump A' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_dispatch' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'com_ui_workspace_dispatch_rejected',
    );
    const failedRequest = api.dispatchWorkspaceWork.mock.calls[0][0];
    api.listWorkspaceWindows.mockResolvedValue({
      items: [{ ...target, description: 'Inspect valves', descriptionRevision: 4 }],
    });
    expect(input).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_reprepare' }));
    await waitFor(() => expect(input).toBeEnabled());
    expect(input).toHaveValue('Inspect pump A');
    expect(api.dispatchWorkspaceWork).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: 'Inspect valve B' } });
    fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_dispatch' }));
    expect(await screen.findByText('com_ui_workspace_receipt: queued-1')).toBeInTheDocument();
    expect(api.dispatchWorkspaceWork.mock.calls[1][0]).toEqual({
      ...failedRequest,
      clientRequestId: '00000000-0000-4000-8000-000000000002',
      descriptionRevision: 4,
      instruction: 'Inspect valve B',
    });
  },
);

it.each([
  new Error('connection interrupted'),
  { isAxiosError: true, response: { status: 503, data: { code: 'WORKSPACE_UNAVAILABLE' } } },
  { isAxiosError: true, response: { status: 503, data: { code: 'WINDOW_DESCRIPTION_CHANGED' } } },
  {
    isAxiosError: true,
    response: { status: 503, data: { code: 'QUEUED_TURN_SCHEDULING_PENDING' } },
  },
  {
    isAxiosError: true,
    response: { status: 409, data: { code: 'QUEUED_TURN_SCHEDULING_PENDING' } },
  },
  {
    isAxiosError: true,
    response: { status: 502, data: { code: 'WORKSPACE_QUEUE_RESPONSE_INVALID' } },
  },
  { isAxiosError: true, response: { status: 400, data: { code: 'UNRECOGNIZED_REJECTION' } } },
])('keeps the exact dispatch identity for an uncertain outcome %#', async (error) => {
  api.dispatchWorkspaceWork.mockRejectedValueOnce(error);
  setup();
  await screen.findByText('Maintenance');
  const input = screen.getByLabelText('com_ui_workspace_instruction');
  fireEvent.change(input, { target: { value: 'Inspect pump A' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_dispatch' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_workspace_dispatch_error');
  expect(
    screen.queryByRole('button', { name: 'com_ui_workspace_reprepare' }),
  ).not.toBeInTheDocument();
  expect(input).toBeDisabled();
  expect(input).toHaveValue('Inspect pump A');
  const originalRequest = api.dispatchWorkspaceWork.mock.calls[0][0];
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_retry' }));
  expect(await screen.findByText('com_ui_workspace_receipt: queued-1')).toBeInTheDocument();
  expect(api.dispatchWorkspaceWork.mock.calls[1][0]).toEqual(originalRequest);
  expect(api.ensureWorkspaceMaster).toHaveBeenCalledTimes(1);
  expect(crypto.randomUUID).toHaveBeenCalledTimes(1);
});

it('keeps the rejected request when refresh fails and reads later pages before unlocking', async () => {
  api.dispatchWorkspaceWork.mockRejectedValueOnce({
    isAxiosError: true,
    response: { status: 409, data: { code: 'WINDOW_DESCRIPTION_CHANGED' } },
  });
  setup();
  await screen.findByText('Maintenance');
  const input = screen.getByLabelText('com_ui_workspace_instruction');
  fireEvent.change(input, { target: { value: 'Inspect pump A' } });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_dispatch' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_workspace_dispatch_rejected');
  api.listWorkspaceWindows
    .mockImplementation(async ({ cursor, search } = {}) => {
      if (search !== undefined) return { items: [target] };
      if (!cursor) return { items: [], nextCursor: 'next-target-page' };
      return { items: [{ ...target, descriptionRevision: 6 }] };
    })
    .mockRejectedValueOnce(new Error('offline'));
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_reprepare' }));
  expect(await screen.findByText('com_ui_workspace_reprepare_error')).toBeInTheDocument();
  expect(input).toBeDisabled();
  expect(input).toHaveValue('Inspect pump A');
  expect(api.dispatchWorkspaceWork).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_reprepare' }));
  await waitFor(() => expect(input).toBeEnabled());
  expect(api.listWorkspaceWindows).toHaveBeenCalledWith({ cursor: 'next-target-page' });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_dispatch' }));
  expect(await screen.findByText('com_ui_workspace_receipt: queued-1')).toBeInTheDocument();
  expect(api.dispatchWorkspaceWork.mock.calls[1][0].descriptionRevision).toBe(6);
});

it('does not unlock a rejected request when the refreshed target is absent', async () => {
  api.dispatchWorkspaceWork.mockRejectedValueOnce({
    isAxiosError: true,
    response: { status: 409, data: { code: 'WINDOW_NOT_STARTED' } },
  });
  setup();
  await screen.findByText('Maintenance');
  fireEvent.change(screen.getByLabelText('com_ui_workspace_instruction'), {
    target: { value: 'Inspect pump A' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_dispatch' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('com_ui_workspace_dispatch_rejected');
  api.listWorkspaceWindows.mockResolvedValue({ items: [] });
  fireEvent.click(screen.getByRole('button', { name: 'com_ui_workspace_reprepare' }));
  expect(await screen.findByText('com_ui_workspace_reprepare_error')).toBeInTheDocument();
  expect(screen.getByLabelText('com_ui_workspace_instruction')).toBeDisabled();
  expect(screen.getByLabelText('com_ui_workspace_instruction')).toHaveValue('Inspect pump A');
  expect(api.dispatchWorkspaceWork).toHaveBeenCalledTimes(1);
});
