import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { TConversation } from 'librechat-data-provider';
import { QueryKeys, LocalStorageKeys } from 'librechat-data-provider';
import useNavigateToConvo from '../useNavigateToConvo';
import { beginAuthAttempt, finishAuthAttempt } from '~/data-provider/Leaf/session';

const mockFetch = jest.fn();
const mockSetConvo = jest.fn();
const mockNavigate = jest.fn((path: string) => window.history.pushState({}, '', path));
jest.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }));
jest.mock('recoil', () => ({ useSetRecoilState: () => jest.fn() }));
jest.mock('librechat-data-provider', () => ({
  ...jest.requireActual('librechat-data-provider'),
  dataService: { getConversationById: (id: string) => mockFetch(id) },
}));
jest.mock('~/hooks/Agents', () => ({ useApplyModelSpecEffects: () => jest.fn() }));
jest.mock('~/data-provider', () => ({ startupConfigKey: () => ['startup'] }));
jest.mock('~/utils', () => ({
  getDefaultEndpoint: jest.requireActual('~/utils/getDefaultEndpoint').default,
  buildDefaultConvo: jest.requireActual('~/utils/buildDefaultConvo').default,
  clearModelForNonEphemeralAgent: jest.fn(),
  requestChatFocus: jest.fn(),
  logger: { log: jest.fn(), warn: jest.fn() },
}));
jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    useClearConvoState: () => jest.fn(),
    submissionByIndex: () => 'submission',
    useSetConversationAtom: () => ({
      hasSetConversation: { current: false },
      setConversation: mockSetConvo,
    }),
  },
}));

function deferred() {
  let resolve!: (value: TConversation) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<TConversation>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const convo = (id: string, title = id) =>
  ({ conversationId: id, title, endpoint: 'openAI' }) as TConversation;
function setup() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    logger: { log: console.log, warn: console.warn, error: jest.fn() },
  });
  client.setQueryData([QueryKeys.endpoints], { openAI: {} });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const first = renderHook(() => useNavigateToConvo(), { wrapper });
  const second = renderHook(() => useNavigateToConvo(), { wrapper });
  return {
    client,
    first,
    second,
    cleanup: () => {
      first.unmount();
      second.unmount();
      client.clear();
    },
  };
}
beforeEach(() => {
  localStorage.clear();
  mockFetch.mockReset();
  mockSetConvo.mockClear();
  mockNavigate.mockClear();
  finishAuthAttempt(beginAuthAttempt('login'));
  window.history.replaceState({}, '', '/c/current');
});

test('missing endpoint cache with valid stored setup preserves the selected ID and navigates', () => {
  const test = setup();
  mockFetch.mockReturnValue(new Promise(() => undefined));
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    test.client.removeQueries([QueryKeys.endpoints]);
    localStorage.setItem(`${LocalStorageKeys.LAST_CONVO_SETUP}_0`, JSON.stringify(convo('A')));
    act(() => test.first.result.current.navigateToConvo(convo('B')));
    expect(mockSetConvo).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: 'B' }));
    expect(mockNavigate).toHaveBeenCalledWith('/c/B');
  } finally {
    test.cleanup();
    warning.mockRestore();
  }
});

test.each([
  LocalStorageKeys.LAST_MODEL,
  LocalStorageKeys.LAST_TOOLS,
  `${LocalStorageKeys.LAST_CONVO_SETUP}_0`,
])('missing endpoint cache with invalid JSON in %s falls back and still navigates', (key) => {
  const test = setup();
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    test.client.removeQueries([QueryKeys.endpoints]);
    localStorage.setItem(key, '{invalid');
    act(() => test.first.result.current.navigateToConvo(convo('B')));
    expect(mockSetConvo).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: 'B' }));
    expect(mockNavigate).toHaveBeenCalledWith('/c/B');
    expect(localStorage.getItem(key)).toBeNull();
  } finally {
    test.cleanup();
    warning.mockRestore();
    logged.mockRestore();
  }
});

test('selecting a history entry navigates before its cold detail request completes', async () => {
  const pending = deferred();
  mockFetch.mockReturnValue(pending.promise);
  const test = setup();
  try {
    act(() => test.first.result.current.navigateToConvo(convo('A')));
    expect(mockNavigate).toHaveBeenCalledWith('/c/A');
    expect(mockSetConvo).toHaveBeenLastCalledWith(convo('A'));
    await act(async () => pending.resolve(convo('A', 'Verified A')));
    expect(mockSetConvo).toHaveBeenLastCalledWith(convo('A', 'Verified A'));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
  } finally {
    test.cleanup();
  }
});

test('publishes the target route before the selection atom can notify the departed route', () => {
  const test = setup();
  mockFetch.mockReturnValue(new Promise(() => undefined));
  mockSetConvo.mockImplementationOnce(() => {
    expect(mockNavigate).toHaveBeenCalledWith('/c/B');
    expect(window.location.pathname).toBe('/c/B');
  });
  try {
    act(() => test.first.result.current.navigateToConvo(convo('B')));
    expect(mockSetConvo).toHaveBeenCalledWith(convo('B'));
  } finally {
    test.cleanup();
  }
});

test('a late response from another row cannot overwrite the newest selection', async () => {
  const a = deferred();
  const b = deferred();
  mockFetch.mockImplementation((id: string) => (id === 'A' ? a.promise : b.promise));
  const test = setup();
  try {
    act(() => test.first.result.current.navigateToConvo(convo('A')));
    act(() => test.second.result.current.navigateToConvo(convo('B')));
    await act(async () => b.resolve(convo('B', 'Verified B')));
    await act(async () => a.resolve(convo('A', 'Late A')));
    expect(mockSetConvo).toHaveBeenLastCalledWith(convo('B', 'Verified B'));
    expect(window.location.pathname).toBe('/c/B');
    expect(mockNavigate).toHaveBeenCalledTimes(2);
  } finally {
    test.cleanup();
  }
});

test('rows can unmount before any conversation is selected', () => {
  const test = setup();
  expect(() => test.cleanup()).not.toThrow();
  expect(mockNavigate).not.toHaveBeenCalled();
});

test.each(['route', 'logout', 'unmount'])(
  'a response retired by %s cannot publish',
  async (retirement) => {
    const pending = deferred();
    mockFetch.mockReturnValue(pending.promise);
    const test = setup();
    try {
      act(() => test.first.result.current.navigateToConvo(convo('A')));
      if (retirement === 'route') window.history.pushState({}, '', '/tasks');
      if (retirement === 'logout') beginAuthAttempt('logout');
      if (retirement === 'unmount') test.first.unmount();
      mockSetConvo.mockClear();
      await act(async () => pending.resolve(convo('A', 'Retired A')));
      expect(mockSetConvo).not.toHaveBeenCalled();
      expect(mockNavigate).toHaveBeenCalledTimes(1);
    } finally {
      test.cleanup();
    }
  },
);

test('a current detail failure stays an error, clears message cache and does not redirect', async () => {
  const pending = deferred();
  mockFetch.mockReturnValue(pending.promise);
  const error = new Error('Controlled HTTP failure');
  const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const test = setup();
  try {
    test.client.setQueryData([QueryKeys.messages, 'A'], [{ messageId: 'prior' }]);
    act(() => test.first.result.current.navigateToConvo(convo('A')));
    mockSetConvo.mockClear();
    await act(async () => pending.reject(error));
    expect(test.client.getQueryState([QueryKeys.conversation, 'A'])?.error).toBe(error);
    expect(test.client.getQueryData([QueryKeys.messages, 'A'])).toBeUndefined();
    expect(mockSetConvo).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalled();
  } finally {
    test.cleanup();
    logged.mockRestore();
  }
});
