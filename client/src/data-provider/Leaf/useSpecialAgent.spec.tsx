import { Provider, createStore } from 'jotai';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { dataService, request, tConversationSchema } from 'librechat-data-provider';
import useSpecialAgent, {
  activeSpecialAgentAtom,
  cancelSpecialAgentOpening,
} from './useSpecialAgent';

const mockNavigate = jest.fn();
let mockRoom = { type: 'single', groupIds: ['764'] };
let mockCurrent = true;
jest.mock('~/hooks/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'employee', provider: 'leaf' } }),
}));
jest.mock('~/hooks/Conversations/useNavigateToConvo', () => ({
  __esModule: true,
  supersedeNavigation: jest.fn(),
  default: () => ({ navigateToConvo: mockNavigate }),
}));
jest.mock('./requestRoom', () => ({ getLeafRequestRoom: () => mockRoom }));
jest.mock('./session', () => ({
  captureLeafSession: () => ({ accountId: 'employee', generation: 1 }),
  isLeafSessionCurrent: () => mockCurrent,
}));
jest.mock('~/utils', () => ({ getNewConversationDraftToken: () => 1 }));
const id = 'a0000000-0000-4000-8000-000000000001';
const conversation = tConversationSchema.parse({
  conversationId: id,
  endpoint: 'openAI',
  agent_id: 'staff',
  title: 'Staff Agent',
  createdAt: '2026-11-08T00:00:00Z',
  updatedAt: '2026-11-08T00:00:00Z',
});
function fixture() {
  const store = createStore();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const hook = renderHook(() => useSpecialAgent(), {
    wrapper: ({ children }) => (
      <Provider store={store}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </Provider>
    ),
  });
  return { ...hook, store };
}
beforeEach(() => {
  jest.clearAllMocks();
  mockCurrent = true;
  mockRoom = { type: 'single', groupIds: ['764'] };
  jest.spyOn(request, 'post').mockResolvedValue({ conversationId: id });
  jest.spyOn(dataService, 'getConversationById').mockResolvedValue(conversation);
});
afterEach(() => jest.restoreAllMocks());
it('opens the server fixed conversation and keeps identity separate from model selection', async () => {
  const { result, store } = fixture();
  await act(async () => {
    await result.current('staff');
  });
  expect(request.post).toHaveBeenCalledWith(
    expect.stringContaining('/agents/conversation/resolve'),
    {
      agentId: 'staff',
      room: { type: 'single', groupIds: ['764'] },
    },
  );
  expect(mockNavigate).toHaveBeenCalledWith(expect.objectContaining({ conversationId: id }));
  expect(store.get(activeSpecialAgentAtom)).toEqual({
    accountId: 'employee',
    agentId: 'staff',
    conversationId: id,
  });
});
it('does not navigate an old response after the Group changes', async () => {
  jest.spyOn(dataService, 'getConversationById').mockImplementation(async () => {
    mockRoom = { type: 'single', groupIds: ['999'] };
    return conversation;
  });
  const { result } = fixture();
  await act(async () => {
    await result.current('staff');
  });
  expect(mockNavigate).not.toHaveBeenCalled();
});
it('does not navigate after the account session is revoked', async () => {
  jest.spyOn(request, 'post').mockImplementation(async () => {
    mockCurrent = false;
    return { conversationId: id };
  });
  const { result } = fixture();
  await act(async () => {
    await result.current('staff');
  });
  expect(mockNavigate).not.toHaveBeenCalled();
});
it('a subsequent Master selection cancels pending Special navigation', async () => {
  jest.spyOn(dataService, 'getConversationById').mockImplementation(async () => {
    cancelSpecialAgentOpening();
    return conversation;
  });
  const { result } = fixture();
  await act(async () => {
    await result.current('staff');
  });
  expect(mockNavigate).not.toHaveBeenCalled();
});

describe.each(['resolve', 'conversation'] as const)('failure during %s', (stage) => {
  function failAfter(change: () => void) {
    const reject = async () => {
      change();
      throw new Error('request failed');
    };
    if (stage === 'resolve') jest.spyOn(request, 'post').mockImplementation(reject);
    else jest.spyOn(dataService, 'getConversationById').mockImplementation(reject);
  }

  it.each(['selection', 'group', 'session'] as const)(
    'ignores a late rejection after the %s changes',
    async (reason) => {
      failAfter(() => {
        if (reason === 'selection') cancelSpecialAgentOpening();
        if (reason === 'group') mockRoom = { type: 'single', groupIds: ['999'] };
        if (reason === 'session') mockCurrent = false;
      });
      const { result, store } = fixture();
      await act(async () => {
        await expect(result.current('staff')).resolves.toBe(true);
      });
      expect(mockNavigate).not.toHaveBeenCalled();
      expect(store.get(activeSpecialAgentAtom)).toBeNull();
    },
  );

  it('preserves failures of the current opening attempt', async () => {
    failAfter(() => {});
    const { result, store } = fixture();
    await act(async () => {
      await expect(result.current('staff')).rejects.toThrow('request failed');
    });
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(store.get(activeSpecialAgentAtom)).toBeNull();
  });
});
