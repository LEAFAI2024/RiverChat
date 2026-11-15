import React, { useLayoutEffect } from 'react';
import { RecoilRoot } from 'recoil';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  roleDefaults,
  SystemRoles,
  EModelEndpoint,
  dataService,
  QueryKeys,
} from 'librechat-data-provider';
import {
  MemoryRouter,
  createMemoryRouter,
  RouterProvider,
  Routes,
  Route,
  useNavigate,
  useLocation,
  useNavigationType,
} from 'react-router-dom';
import type { TConversation, TModelsConfig, TRole, TMessage } from 'librechat-data-provider';
import type { ReactNode } from 'react';
import { SetConvoProvider } from '~/Providers/SetConvoContext';
import ChatRoute from '../ChatRoute';
import store from '~/store';

const mockReadRole = jest.fn<Promise<TRole>, []>();
const mockReadModels = jest.fn<Promise<TModelsConfig>, []>();
const mockNewConversation = jest.fn();
const mockHasSetConversation = { current: false };
const mockRefreshContext = React.createContext(0);
let mockConversation: TConversation | undefined;
let mockAuthenticated = true;
let mockIntegratedConversation = false;
let mockDepartDuringLayout = false;
let mockAwaitAgents = false;
let mockAgentsFailed = false;
const mockProject = {
  data: undefined as { _id: string } | undefined,
  isLoading: false,
  isError: false,
  isSuccess: false,
  error: undefined as Error | undefined,
  refetch: jest.fn(),
};
const mockStartup = { data: {}, isError: false, refetch: jest.fn() };
const mockEndpoints = {
  data: { openAI: {} },
  isLoading: false,
  isError: false,
  refetch: jest.fn(),
};
const mockInitialConvo: {
  data: TConversation | undefined;
  isError: boolean;
  error: Error | undefined;
  refetch: jest.Mock;
} = { data: undefined, isError: false, error: undefined, refetch: jest.fn() };

jest.mock('@librechat/client', () => ({
  Button: ({ children, onClick }: { children: ReactNode; onClick: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
  Spinner: () => <span />,
  useToastContext: () => ({ showToast: jest.fn() }),
}));
jest.mock('librechat-data-provider/react-query', () => ({
  useGetModelsQuery: () => {
    const { useQuery } = jest.requireActual('@tanstack/react-query');
    return useQuery(['fixture-models'], () => mockReadModels(), {
      initialData: { initial: [] },
      retry: false,
    });
  },
}));
jest.mock('../useAuthRedirect', () => ({
  __esModule: true,
  default: function useFixtureAuthRedirect() {
    jest.requireActual('react').useContext(mockRefreshContext);
    const { useQuery } = jest.requireActual('@tanstack/react-query');
    const role = useQuery(['fixture-role'], () => mockReadRole(), { retry: false });
    return { isAuthenticated: mockAuthenticated, user: undefined, roles: { USER: role.data } };
  },
}));
jest.mock('~/hooks/AuthContext', () => ({
  AuthPending: () => <div role="status" />,
  useAuthContext: () => {
    const { useQuery, useQueryClient } = jest.requireActual('@tanstack/react-query');
    const client = useQueryClient();
    const role = useQuery(['fixture-role'], () => mockReadRole(), { retry: false });
    return {
      roleLoadFailed: role.isError,
      retryRoles: () => void client.invalidateQueries(['fixture-role']),
    };
  },
}));
jest.mock('~/hooks', () => ({
  useAssistantListMap: () => ({}),
  useIdChangeEffect: jest.fn(),
  useAppStartup: jest.fn(),
  useNewConvo: function useFixtureNewConvo() {
    const fixtureStore = jest.requireMock('~/store').default;
    const { setConversation } = fixtureStore.useCreateConversationAtom(0);
    const { useNavigate } = jest.requireActual('react-router-dom');
    const navigate = useNavigate();
    return {
      newConversation: (options: { template?: TConversation }) => {
        mockNewConversation(options);
        if (!mockIntegratedConversation) return;
        // Real router/Recoil/shared ref; useNewConvo's model/file side effects remain substituted.
        const next = options.template;
        if (!next) throw new Error('EXISTING_CONVERSATION_TEMPLATE_REQUIRED');
        setConversation(next);
        navigate(`/c/${next.conversationId}`, { replace: true });
      },
    };
  },
  useLocalize: () => (key: string) => key,
}));
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => mockStartup,
  useGetEndpointsQuery: () => mockEndpoints,
  useGetConvoIdQuery: (id: string, config: { enabled: boolean }) => {
    const query = jest.requireActual('~/data-provider/queries').useGetConvoIdQuery(id, {
      ...config,
      enabled: mockIntegratedConversation && config.enabled,
      retry: false,
    });
    return mockIntegratedConversation ? query : mockInitialConvo;
  },
  useListAgentsQuery: () => ({ isError: mockAgentsFailed }),
  useProjectQuery: () => mockProject,
  useGetMessagesByConvoId: jest.requireActual('~/data-provider/Messages/queries')
    .useGetMessagesByConvoId,
  useOlderMessages: () => ({}),
}));
jest.mock('~/Providers', () => ({
  ToolCallsMapProvider: ({ children }: { children: ReactNode }) => children,
  useAgentsMapContext: () => (mockAwaitAgents ? undefined : {}),
}));
jest.mock(
  '~/components/Chat/ChatView',
  () =>
    function FixtureChatView({
      messagesQuery,
    }: {
      messagesQuery: { data?: TMessage[]; isFetching: boolean };
    }) {
      const fixtureStore = jest.requireMock('~/store').default;
      const { conversation: selected } = fixtureStore.useCreateConversationAtom(0);
      return (
        <div data-testid="chat-view" data-fetching={String(messagesQuery.isFetching)}>
          {mockIntegratedConversation && (
            <output data-testid="heading-id">{selected?.conversationId}</output>
          )}
          {mockIntegratedConversation && <input data-testid="composer" />}
          {messagesQuery.data?.map((message) => message.text).join('|')}
        </div>
      );
    },
);
jest.mock('~/store', () => {
  const { atom } = jest.requireActual('recoil');
  const submitting = atom({ key: 'readiness-submitting', default: false });
  const selected = atom({ key: 'readiness-selected', default: undefined });
  function useFixtureConversation() {
    const { useRecoilState } = jest.requireActual('recoil');
    const { useSetConvoContext } = jest.requireActual('~/Providers/SetConvoContext');
    const [conversation, setConversation] = useRecoilState(selected);
    const hasSetConversation = useSetConvoContext();
    return {
      conversation: mockIntegratedConversation ? conversation : mockConversation,
      hasSetConversation: mockIntegratedConversation ? hasSetConversation : mockHasSetConversation,
      setConversation,
    };
  }
  return {
    __esModule: true,
    default: {
      isSubmittingFamily: () => submitting,
      useCreateConversationAtom: useFixtureConversation,
    },
  };
});
jest.mock('~/store/temporary', () => {
  const { atom } = jest.requireActual('recoil');
  return {
    __esModule: true,
    default: {
      defaultTemporaryChat: atom({ key: 'readiness-temporary-default', default: false }),
      isTemporary: atom({ key: 'readiness-temporary-current', default: false }),
    },
  };
});
jest.mock('~/utils', () => ({
  beginMessagesReplyFetch: jest.requireActual('~/utils/convos').beginMessagesReplyFetch,
  completeMessagesReplyFetch: jest.requireActual('~/utils/convos').completeMessagesReplyFetch,
  findConvoInAllQueries: jest.requireActual('~/utils/convos').findConvoInAllQueries,
  mergeQuerySettingsWithSpec: jest.requireActual('~/utils/endpoints').mergeQuerySettingsWithSpec,
  defaultSpecAwaitsAgents: () => mockAwaitAgents,
  hasModelSelection: () => false,
  processValidSettings: jest.requireActual('~/utils/createChatSearchParams').processValidSettings,
  getDefaultModelSpec: () => undefined,
  isNotFoundError: () => false,
  isTemporaryConversation: () => false,
  clearMessagesCache: jest.fn(),
  findConversationInInfinite: () => undefined,
  logger: { log: jest.fn(), warn: jest.fn() },
}));

const role: TRole = roleDefaults[SystemRoles.USER];
const conversation: TConversation = {
  conversationId: 'new',
  endpoint: EModelEndpoint.openAI,
  title: 'Synthetic chat',
  createdAt: '2026-10-07T00:00:00Z',
  updatedAt: '2026-10-07T00:00:00Z',
};
const message = (id: string, text: string): TMessage => ({
  messageId: `${id}-message`,
  conversationId: id,
  parentMessageId: '00000000-0000-0000-0000-000000000000',
  sender: 'User',
  text,
  isCreatedByUser: true,
  createdAt: '2026-10-07T00:00:00Z',
  updatedAt: '2026-10-07T00:00:00Z',
});
function SelectionControls() {
  const queryClient = jest.requireActual('@tanstack/react-query').useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();
  const { setConversation, hasSetConversation } = store.useCreateConversationAtom(0);
  useLayoutEffect(() => {
    if (mockDepartDuringLayout && location.pathname === '/c/A') {
      mockDepartDuringLayout = false;
      navigate('/c/B');
    }
  }, [location.pathname, navigate]);
  const select = (id: string) => {
    navigate(`/c/${id}`);
    if (mockIntegratedConversation) {
      hasSetConversation.current = true;
      const selected = { ...conversation, conversationId: id, title: id };
      queryClient.setQueryData([QueryKeys.conversation, id], selected);
      setConversation(selected);
    }
  };
  return (
    <>
      <button data-testid="select-B" onClick={() => select('B')} />
      <button data-testid="select-A" onClick={() => select('A')} />
      <button data-testid="back" onClick={() => navigate(-1)} />
      <button
        data-testid="back-with-draft"
        onClick={() => {
          setConversation({ ...conversation, title: 'New chat' });
          navigate(-1);
        }}
      />
      <button data-testid="select-tasks" onClick={() => navigate('/tasks')} />
      <output data-testid="route-path">{location.pathname}</output>
      <output data-testid="navigation-type">{navigationType}</output>
    </>
  );
}
function setup(
  models?: TModelsConfig,
  path = '/c/new',
  selectable = false,
  messages?: TMessage[],
  dataRouter = true,
  defaultAgentId?: string,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: () => undefined },
  });
  if (models) client.setQueryData(['fixture-models'], models);
  if (messages) client.setQueryData([QueryKeys.messages, 'A'], messages);
  if (mockDepartDuringLayout) {
    client.setQueryData(['fixture-role'], role);
    client.setQueryData([QueryKeys.conversation, 'A'], { ...conversation, conversationId: 'A' });
  }
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <SetConvoProvider>
            {selectable && <SelectionControls />}
            <Routes>
              <Route
                path="/c/:conversationId"
                element={<ChatRoute defaultAgentId={defaultAgentId} />}
              />
              <Route path="/tasks" element={<div data-testid="tasks" />} />
            </Routes>
          </SetConvoProvider>
        ),
      },
    ],
    { initialEntries: [path] },
  );
  let refreshRevision = 0;
  const tree = () => (
    <QueryClientProvider client={client}>
      <mockRefreshContext.Provider value={refreshRevision++}>
        <RecoilRoot>
          {dataRouter ? (
            <RouterProvider router={router} />
          ) : (
            <MemoryRouter initialEntries={[path]}>
              <SetConvoProvider>
                {selectable && <SelectionControls />}
                <Routes>
                  <Route
                    path="/c/:conversationId"
                    element={<ChatRoute defaultAgentId={defaultAgentId} />}
                  />
                  <Route path="/tasks" element={<div data-testid="tasks" />} />
                </Routes>
              </SetConvoProvider>
            </MemoryRouter>
          )}
        </RecoilRoot>
      </mockRefreshContext.Provider>
    </QueryClientProvider>
  );
  const view = render(tree());
  return { client, view, refresh: () => view.rerender(tree()) };
}

describe('ChatRoute required-read readiness', () => {
  const readMessages = jest.fn<Promise<TMessage[]>, [string]>();
  let readPage: jest.SpyInstance;
  beforeEach(() => {
    mockAuthenticated = true;
    mockIntegratedConversation = false;
    readMessages.mockReset().mockResolvedValue([]);
    readPage = jest.spyOn(dataService, 'listMessages').mockImplementation(async (params) => {
      if (!params?.conversationId) throw new Error('Missing fixture conversation identity');
      return { messages: await readMessages(params.conversationId), nextCursor: null };
    });
    mockReadRole.mockReset().mockResolvedValue(role);
    mockReadModels.mockReset().mockResolvedValue({ openAI: ['fixture-model'] });
    mockNewConversation.mockReset();
    mockHasSetConversation.current = false;
    mockConversation = undefined;
    mockInitialConvo.data = undefined;
    mockDepartDuringLayout = false;
    mockAwaitAgents = false;
    mockAgentsFailed = false;
    Object.assign(mockProject, {
      data: undefined,
      isLoading: false,
      isError: false,
      isSuccess: false,
      error: undefined,
    });
    mockProject.refetch.mockReset();
  });
  afterEach(() => readPage.mockRestore());
  test('project read failure blocks unscoped initialization and retry preserves the requested project', async () => {
    const projectId = '0123456789abcdef01234567';
    mockProject.isError = true;
    mockProject.error = new Error('Synthetic project timeout');
    const { client, view, refresh } = setup(undefined, `/c/new?projectId=${projectId}`);
    try {
      await screen.findByRole('alert');
      expect(mockNewConversation).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button'));
      expect(mockProject.refetch).toHaveBeenCalledTimes(1);
      Object.assign(mockProject, {
        data: { _id: projectId },
        isError: false,
        isSuccess: true,
        error: undefined,
      });
      refresh();
      await waitFor(() => expect(mockNewConversation).toHaveBeenCalledTimes(1));
      expect(mockNewConversation).toHaveBeenCalledWith(
        expect.objectContaining({ template: { chatProjectId: projectId } }),
      );
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      view.unmount();
      client.clear();
    }
  });
  test('a failed required agent catalog settles the existing initialization gate', async () => {
    mockAwaitAgents = true;
    const { client, view, refresh } = setup();
    try {
      await waitFor(() => expect(mockReadModels).toHaveBeenCalled());
      expect(mockNewConversation).not.toHaveBeenCalled();
      mockAgentsFailed = true;
      refresh();
      await waitFor(() => expect(mockNewConversation).toHaveBeenCalledTimes(1));
    } finally {
      view.unmount();
      client.clear();
    }
  });
  test('a data-router history selection cannot be overwritten by the departed route initializer', async () => {
    mockIntegratedConversation = true;
    readMessages.mockImplementation(async (id: string) => [message(id, `${id} history`)]);
    const readConversation = jest
      .spyOn(dataService, 'getConversationById')
      .mockImplementation(async (id) => ({ ...conversation, conversationId: id, title: id }));
    const { client, view } = setup({ openAI: ['fixture-model'] }, '/c/A', true, undefined, true);
    try {
      await waitFor(() => expect(screen.getByTestId('heading-id')).toHaveTextContent('A'));
      fireEvent.click(screen.getByTestId('select-B'));
      await waitFor(() => expect(screen.getByTestId('route-path')).toHaveTextContent('/c/B'));
      expect(screen.getByTestId('heading-id')).toHaveTextContent('B');
      await waitFor(() => expect(screen.getByTestId('chat-view')).toHaveTextContent('B history'));
      fireEvent.click(screen.getByTestId('select-A'));
      await waitFor(() => expect(screen.getByTestId('route-path')).toHaveTextContent('/c/A'));
      expect(screen.getByTestId('heading-id')).toHaveTextContent('A');
    } finally {
      view.unmount();
      client.clear();
      readConversation.mockRestore();
    }
  });
  test('old A passive initialization cannot navigate after the data router has committed B', async () => {
    mockIntegratedConversation = true;
    mockDepartDuringLayout = true;
    const readConversation = jest
      .spyOn(dataService, 'getConversationById')
      .mockImplementation(async (id) => ({ ...conversation, conversationId: id, title: id }));
    const { client, view } = setup({ openAI: ['fixture-model'] }, '/c/A', true, undefined, true);
    try {
      await waitFor(() => expect(screen.getByTestId('heading-id')).toHaveTextContent('B'));
      expect(screen.getByTestId('route-path')).toHaveTextContent('/c/B');
      expect(mockNewConversation).not.toHaveBeenCalledWith(
        expect.objectContaining({ template: expect.objectContaining({ conversationId: 'A' }) }),
      );
    } finally {
      view.unmount();
      client.clear();
      readConversation.mockRestore();
    }
  });
  test.each(['back', 'back-with-draft'])(
    'POP restores existing B identity and never admits a mismatched composer: %s',
    async (control) => {
      mockIntegratedConversation = true;
      const b = { ...conversation, conversationId: 'B', title: 'B', model: 'stored-B-model' };
      let completeB!: (value: TConversation) => void;
      const readConversation = jest
        .spyOn(dataService, 'getConversationById')
        .mockResolvedValueOnce(b)
        .mockImplementation(
          () =>
            new Promise((resolve) => {
              completeB = resolve;
            }),
        );
      readMessages.mockImplementation(async (id: string) => [message(id, `${id} history`)]);
      const { client, view } = setup({ openAI: ['fixture-model'] }, '/c/B', true);
      try {
        await waitFor(() => expect(screen.getByTestId('heading-id')).toHaveTextContent('B'));
        fireEvent.click(screen.getByTestId('select-A'));
        await waitFor(() => expect(screen.getByTestId('heading-id')).toHaveTextContent('A'));
        expect(readConversation.mock.calls).toEqual([['B']]);
        client.removeQueries([QueryKeys.conversation, 'B']);
        mockNewConversation.mockClear();
        fireEvent.click(screen.getByTestId(control));
        expect(screen.getByTestId('route-path')).toHaveTextContent('/c/B');
        expect(screen.getByTestId('navigation-type')).toHaveTextContent('POP');
        expect(screen.getByTestId('composer')).not.toBeVisible();
        await waitFor(() => expect(readConversation.mock.calls).toEqual([['B'], ['B']]));
        await act(async () => completeB(b));
        await waitFor(() => expect(screen.getByTestId('heading-id')).toHaveTextContent('B'));
        expect(screen.getByTestId('composer')).toBeEnabled();
        expect(screen.getByTestId('chat-view')).toHaveTextContent('B history');
        expect(screen.getByTestId('heading-id')).not.toHaveTextContent('new');
        expect(screen.getByTestId('route-path')).toHaveTextContent('/c/B');
        expect(mockNewConversation).toHaveBeenCalledTimes(1);
        expect(mockNewConversation).toHaveBeenCalledWith(
          expect.objectContaining({ template: b, preset: b }),
        );
      } finally {
        view.unmount();
        client.clear();
        readConversation.mockRestore();
      }
    },
  );
  test.each(['selection', 'auth'])(
    'a retired POP B detail response cannot publish after %s retirement',
    async (retirement) => {
      mockIntegratedConversation = true;
      const b = { ...conversation, conversationId: 'B', title: 'B' };
      let completeB!: (value: TConversation) => void;
      const readConversation = jest
        .spyOn(dataService, 'getConversationById')
        .mockResolvedValueOnce(b)
        .mockImplementation(
          () =>
            new Promise((resolve) => {
              completeB = resolve;
            }),
        );
      const { client, view, refresh } = setup({ openAI: ['fixture-model'] }, '/c/B', true);
      try {
        await waitFor(() => expect(screen.getByTestId('heading-id')).toHaveTextContent('B'));
        fireEvent.click(screen.getByTestId('select-A'));
        client.removeQueries([QueryKeys.conversation, 'B']);
        fireEvent.click(screen.getByTestId('back'));
        await waitFor(() => expect(readConversation).toHaveBeenCalledTimes(2));
        if (retirement === 'selection') fireEvent.click(screen.getByTestId('select-A'));
        else {
          mockAuthenticated = false;
          refresh();
        }
        mockNewConversation.mockClear();
        await act(async () => completeB(b));
        await waitFor(() => expect(client.getQueryData([QueryKeys.conversation, 'B'])).toEqual(b));
        if (retirement === 'selection') {
          expect(screen.getByTestId('route-path')).toHaveTextContent('/c/A');
          expect(screen.getByTestId('heading-id')).toHaveTextContent('A');
          expect(screen.getByTestId('composer')).toBeEnabled();
        } else {
          expect(screen.getByTestId('route-path')).toHaveTextContent('/c/B');
          expect(screen.queryByTestId('chat-view')).toBeNull();
        }
        expect(mockNewConversation).not.toHaveBeenCalled();
      } finally {
        view.unmount();
        client.clear();
        readConversation.mockRestore();
      }
    },
  );
  test.each(['new', 'search'])(
    'does not request server history for the %s sentinel',
    async (id) => {
      const { client, view } = setup(undefined, `/c/${id}`);
      try {
        await waitFor(() => expect(mockReadModels).toHaveBeenCalled());
        expect(readMessages).not.toHaveBeenCalled();
      } finally {
        view.unmount();
        client.clear();
      }
    },
  );
  test('initializes an ordinary new chat with the configured Master agent', async () => {
    const { client, view } = setup(undefined, '/c/new', false, undefined, true, 'master-agent');
    try {
      await waitFor(() => expect(mockNewConversation).toHaveBeenCalledTimes(1));
      expect(mockNewConversation).toHaveBeenCalledWith(
        expect.objectContaining({
          preset: expect.objectContaining({
            endpoint: EModelEndpoint.agents,
            agent_id: 'master-agent',
          }),
        }),
      );
    } finally {
      view.unmount();
      client.clear();
    }
  });
  test('replaces a stale Operating draft with the configured Master on bare /c/new', async () => {
    mockConversation = {
      ...conversation,
      endpoint: EModelEndpoint.agents,
      agent_id: 'operating-agent',
    };
    mockHasSetConversation.current = true;
    const { client, view } = setup(undefined, '/c/new', false, undefined, true, 'master-agent');
    try {
      await waitFor(() => expect(mockNewConversation).toHaveBeenCalledTimes(1));
      expect(mockNewConversation).toHaveBeenCalledWith(
        expect.objectContaining({
          preset: expect.objectContaining({
            endpoint: EModelEndpoint.agents,
            agent_id: 'master-agent',
          }),
        }),
      );
    } finally {
      view.unmount();
      client.clear();
    }
  });
  test('acquires exact-route messages before roles/models settle without a second read when ChatView mounts', async () => {
    let completeRole!: (value: TRole) => void;
    let completeModels!: (value: TModelsConfig) => void;
    mockReadRole.mockReturnValue(
      new Promise((resolve) => {
        completeRole = resolve;
      }),
    );
    mockReadModels.mockReturnValue(
      new Promise((resolve) => {
        completeModels = resolve;
      }),
    );
    readMessages.mockResolvedValue([message('A', 'Actual fixture history')]);
    mockInitialConvo.data = { ...conversation, conversationId: 'A' };
    const { client, view, refresh } = setup(undefined, '/c/A');
    try {
      await waitFor(() =>
        expect(client.getQueryData([QueryKeys.messages, 'A'])).toEqual([
          message('A', 'Actual fixture history'),
        ]),
      );
      expect(readMessages).toHaveBeenCalledTimes(1);
      expect(readMessages).toHaveBeenCalledWith('A');
      expect(mockNewConversation).not.toHaveBeenCalled();
      expect(screen.queryByTestId('chat-view')).toBeNull();
      await act(async () => {
        completeRole(role);
        completeModels({ openAI: ['fixture-model'] });
      });
      await waitFor(() => expect(mockNewConversation).toHaveBeenCalledTimes(1));
      mockConversation = mockInitialConvo.data;
      refresh();
      await waitFor(() =>
        expect(screen.getByTestId('chat-view')).toHaveTextContent('Actual fixture history'),
      );
      expect(readMessages).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      client.clear();
    }
  });
  test('late A messages after selection of B stay in the A cache and never render under B', async () => {
    let completeA!: (value: TMessage[]) => void;
    readMessages.mockImplementation((id: string) =>
      id === 'A'
        ? new Promise((resolve) => {
            completeA = resolve;
          })
        : Promise.resolve([message('B', 'B history')]),
    );
    mockConversation = { ...conversation, conversationId: 'A' };
    mockHasSetConversation.current = true;
    const { client, view } = setup({ openAI: ['fixture-model'] }, '/c/A', true);
    try {
      await waitFor(() => expect(readMessages).toHaveBeenCalledWith('A'));
      mockConversation = { ...conversation, conversationId: 'B' };
      fireEvent.click(screen.getByTestId('select-B'));
      await waitFor(() => expect(screen.getByTestId('chat-view')).toHaveTextContent('B history'));
      await act(async () => completeA([message('A', 'Late A history')]));
      await waitFor(() =>
        expect(client.getQueryData([QueryKeys.messages, 'A'])).toEqual([
          message('A', 'Late A history'),
        ]),
      );
      expect(screen.getByTestId('chat-view')).not.toHaveTextContent('Late A history');
      expect(screen.getByTestId('route-path')).toHaveTextContent('/c/B');
      expect(mockNewConversation).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      client.clear();
    }
  });
  test('Tasks return reuses exact chat cache while a single background revalidation is pending', async () => {
    const cached = [message('A', 'Cached A history')];
    let complete!: (value: TMessage[]) => void;
    readMessages.mockResolvedValueOnce(cached).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    mockConversation = { ...conversation, conversationId: 'A' };
    mockHasSetConversation.current = true;
    const { client, view } = setup({ openAI: ['fixture-model'] }, '/c/A', true, cached);
    try {
      await waitFor(() =>
        expect(screen.getByTestId('chat-view')).toHaveAttribute('data-fetching', 'false'),
      );
      fireEvent.click(screen.getByTestId('select-tasks'));
      expect(screen.getByTestId('tasks')).toBeTruthy();
      fireEvent.click(screen.getByTestId('select-A'));
      await waitFor(() => expect(readMessages).toHaveBeenCalledTimes(2));
      expect(screen.getByTestId('chat-view')).toHaveTextContent('Cached A history');
      expect(screen.getByTestId('chat-view')).toHaveAttribute('data-fetching', 'true');
      await act(async () => complete([message('A', 'Revalidated A history')]));
      await waitFor(() =>
        expect(screen.getByTestId('chat-view')).toHaveTextContent('Revalidated A history'),
      );
      expect(readMessages).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
      client.clear();
    }
  });
  test('unauthenticated routes do not acquire messages or mount ChatView', async () => {
    mockAuthenticated = false;
    const { client, view } = setup(undefined, '/c/A');
    try {
      await act(async () => {});
      expect(readMessages).not.toHaveBeenCalled();
      expect(screen.queryByTestId('chat-view')).toBeNull();
    } finally {
      view.unmount();
      client.clear();
    }
  });
  test('authentication retirement prevents a pending history response from becoming visible', async () => {
    let complete!: (value: TMessage[]) => void;
    readMessages.mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    mockConversation = { ...conversation, conversationId: 'A' };
    mockHasSetConversation.current = true;
    const { client, view, refresh } = setup({ openAI: ['fixture-model'] }, '/c/A');
    try {
      await waitFor(() => expect(readMessages).toHaveBeenCalledTimes(1));
      mockAuthenticated = false;
      refresh();
      await act(async () => complete([message('A', 'Retired history')]));
      expect(screen.queryByTestId('chat-view')).toBeNull();
      expect(screen.queryByText('Retired history')).toBeNull();
      expect(readMessages).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      client.clear();
    }
  });
  test('late cold-start models cannot initialize prior-route A data after the user selects B', async () => {
    let complete!: (models: TModelsConfig) => void;
    mockReadModels.mockReturnValue(
      new Promise((resolve) => {
        complete = resolve;
      }),
    );
    mockInitialConvo.data = { ...conversation, conversationId: 'A' };
    const { client, view, refresh } = setup(undefined, '/c/A', true);
    try {
      await waitFor(() => expect(mockReadModels).toHaveBeenCalled());
      fireEvent.click(screen.getByTestId('select-B'));
      expect(screen.getByTestId('route-path')).toHaveTextContent('/c/B');
      complete({ openAI: ['fixture-model'] });
      await waitFor(() =>
        expect(client.getQueryData(['fixture-models'])).toEqual({ openAI: ['fixture-model'] }),
      );
      expect(mockNewConversation).not.toHaveBeenCalled();
      expect(mockHasSetConversation.current).toBe(false);
      mockInitialConvo.data = { ...conversation, conversationId: 'B' };
      refresh();
      await waitFor(() => expect(mockNewConversation).toHaveBeenCalledTimes(1));
      expect(mockNewConversation).toHaveBeenCalledWith(
        expect.objectContaining({ template: expect.objectContaining({ conversationId: 'B' }) }),
      );
      expect(screen.getByTestId('route-path')).toHaveTextContent('/c/B');
    } finally {
      view.unmount();
      client.clear();
    }
  });
  test.each(['role', 'models'] as const)(
    'stalled %s read exposes retry when the transport deadline expires',
    async (read) => {
      jest.useFakeTimers();
      const reader = read === 'role' ? mockReadRole : mockReadModels;
      reader.mockImplementationOnce(
        () =>
          new Promise<never>((_resolve, reject) => {
            setTimeout(() => reject(new Error('Synthetic HTTP timeout')), 30_000);
          }),
      );
      const { client, view } = setup();
      try {
        expect(screen.getByRole('status').textContent).toContain('com_ui_loading');
        await act(async () => jest.advanceTimersByTimeAsync(29_999));
        expect(screen.queryByRole('alert')).toBeNull();
        expect(mockNewConversation).not.toHaveBeenCalled();
        expect(screen.queryByTestId('chat-view')).toBeNull();
        await act(async () => jest.advanceTimersByTimeAsync(100));
        expect(screen.getByRole('alert').textContent).toContain('com_agents_error_generic');
        expect(screen.queryByRole('status')).toBeNull();
        fireEvent.click(screen.getByRole('button'));
        await act(async () => jest.advanceTimersByTimeAsync(100));
        expect(reader).toHaveBeenCalledTimes(2);
        expect(read === 'role' ? mockReadModels : mockReadRole).toHaveBeenCalledTimes(1);
        expect(mockNewConversation).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('alert')).toBeNull();
      } finally {
        view.unmount();
        client.clear();
        jest.useRealTimers();
      }
    },
  );
  test.each(['role', 'models'] as const)(
    'failed %s read exposes retry and initializes only after successful retry',
    async (read) => {
      const reader = read === 'role' ? mockReadRole : mockReadModels;
      reader.mockRejectedValueOnce(new Error('Synthetic required read failure'));
      const { client, view } = setup();
      try {
        await waitFor(() =>
          expect(screen.getByRole('alert').textContent).toContain('com_agents_error_generic'),
        );
        expect(mockNewConversation).not.toHaveBeenCalled();
        expect(screen.queryByTestId('chat-view')).toBeNull();
        fireEvent.click(screen.getByRole('button'));
        await waitFor(() => expect(mockNewConversation).toHaveBeenCalledTimes(1));
        expect(reader).toHaveBeenCalledTimes(2);
        expect(read === 'role' ? mockReadModels : mockReadRole).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('alert')).toBeNull();
      } finally {
        view.unmount();
        client.clear();
      }
    },
  );
  test('pending background model revalidation preserves an already initialized authenticated chat', async () => {
    mockConversation = conversation;
    mockHasSetConversation.current = true;
    mockReadModels.mockReturnValue(new Promise<never>(() => undefined));
    const { client, view } = setup({ openAI: ['fixture-model'] });
    try {
      await waitFor(() => expect(screen.getByTestId('chat-view')).toBeTruthy());
      expect(screen.queryByRole('status')).toBeNull();
      expect(mockNewConversation).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      client.clear();
    }
  });
  test('failed background model revalidation retains usable chat and shows an explicit retry alert', async () => {
    mockConversation = conversation;
    mockHasSetConversation.current = true;
    mockReadModels.mockRejectedValue(new Error('Synthetic background models failure'));
    const { client, view } = setup({ openAI: ['fixture-model'] });
    try {
      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toContain('com_agents_error_generic'),
      );
      expect(screen.getByTestId('chat-view')).toBeTruthy();
      expect(screen.getByRole('button')).toBeTruthy();
      expect(mockNewConversation).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      client.clear();
    }
  });
});
