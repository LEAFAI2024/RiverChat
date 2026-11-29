import { Provider, createStore } from 'jotai';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { dataService, type LeafRoomRequest } from 'librechat-data-provider';
import useMasterConversation from './useMasterConversation';

const mockNavigate = jest.fn();
const mockBootstrap = jest.fn();
let mockRoom: LeafRoomRequest = {
  type: 'single',
  groupIds: ['764'],
  rcSelection: { id: 'assignment-764', version: 3 },
};

jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'employee', provider: 'leaf' } }),
}));
jest.mock('~/hooks/Conversations/useNavigateToConvo', () => ({
  __esModule: true,
  default: () => ({ navigateToConvo: mockNavigate }),
}));
jest.mock('./requestRoom', () => ({ getLeafRequestRoom: () => mockRoom }));
jest.mock('./session', () => ({
  captureLeafSession: () => ({ accountId: 'employee', generation: 1 }),
  isLeafSessionCurrent: () => true,
}));
jest.mock('~/utils', () => ({ getNewConversationDraftToken: () => 1 }));
jest.mock('./masterBootstrap', () => ({
  masterConversationKey: jest.fn(() => ['master']),
  bootstrapMasterConversation: (...args: unknown[]) => mockBootstrap(...args),
}));
jest.mock('./useSpecialAgent', () => {
  const actual = jest.requireActual('./useSpecialAgent');
  return {
    ...actual,
    cancelSpecialAgentOpening: jest.fn(() => 1),
    isAssistantOpeningCurrent: jest.fn(() => true),
  };
});

const conversation = {
  conversationId: 'a0000000-0000-4000-8000-000000000001',
  endpoint: 'agents',
  agent_id: 'master-agent',
  model: 'gpt-4o',
};

function setup() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const store = createStore();
  const hook = renderHook(() => useMasterConversation(jest.fn()), {
    wrapper: ({ children }) => (
      <Provider store={store}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </Provider>
    ),
  });
  return { ...hook, store };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRoom = {
    type: 'single',
    groupIds: ['764'],
    rcSelection: { id: 'assignment-764', version: 3 },
  };
  jest.spyOn(dataService, 'resolveLeafMasterConversation').mockResolvedValue({
    conversationId: null,
  });
  mockBootstrap.mockResolvedValue(conversation);
});

afterEach(() => jest.restoreAllMocks());

it('uses Group-only scope for lookup and forwards the validated tab selection to bootstrap', async () => {
  const { result } = setup();

  await act(async () => {
    await result.current.open();
  });

  expect(dataService.resolveLeafMasterConversation).toHaveBeenCalledWith({
    type: 'single',
    groupIds: ['764'],
  });
  expect(mockBootstrap).toHaveBeenCalledWith(mockRoom);
  expect(mockNavigate).toHaveBeenCalledWith(conversation);
});
