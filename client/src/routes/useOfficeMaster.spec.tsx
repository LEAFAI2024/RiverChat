import { dataService } from 'librechat-data-provider';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useOfficeMaster } from './useOfficeMaster';

let mockSessionCurrent = true;
let mockSessionListener: (() => void) | undefined;
const mockBootstrap = jest.fn();
let mockStartupConfig: Record<string, unknown>;
jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: mockStartupConfig }),
}));
jest.mock('~/data-provider/Leaf/masterBootstrap', () => ({
  bootstrapMasterConversation: (...args: unknown[]) => mockBootstrap(...args),
}));
jest.mock('~/data-provider/Leaf/session', () => ({
  captureLeafSession: (accountId: string) => ({ accountId }),
  isLeafSessionCurrent: () => mockSessionCurrent,
  subscribeLeafSession: (listener: () => void) => {
    mockSessionListener = listener;
    return () => {
      mockSessionListener = undefined;
    };
  },
}));

beforeEach(() => {
  mockSessionCurrent = true;
  mockSessionListener = undefined;
  mockBootstrap.mockReset();
  mockStartupConfig = {
    modelSpecs: {
      enforce: true,
      list: [{ name: 'master', preset: { endpoint: 'openAI', model: 'gpt-6-luna' } }],
    },
  };
  jest.restoreAllMocks();
});

it('clears the binding when the authenticated session is locked', async () => {
  jest.spyOn(dataService, 'resolveLeafMasterConversation').mockResolvedValue({
    conversationId: 'master-764',
  });
  const { result } = renderHook(() => useOfficeMaster('764', 'user-1', true));
  await waitFor(() => expect(result.current).toBe('master-764'));

  act(() => {
    mockSessionCurrent = false;
    mockSessionListener?.();
  });
  expect(result.current).toBeNull();
});

it('resolves the existing Master for the FileX source Group', async () => {
  const resolve = jest
    .spyOn(dataService, 'resolveLeafMasterConversation')
    .mockResolvedValue({ conversationId: 'master-764' });
  const { result } = renderHook(() => useOfficeMaster('764', 'user-1', true));

  await waitFor(() => expect(result.current).toBe('master-764'));
  expect(resolve).toHaveBeenCalledWith({ type: 'single', groupIds: ['764'] });
});

it('creates and claims the source Group Master when none exists', async () => {
  const resolve = jest
    .spyOn(dataService, 'resolveLeafMasterConversation')
    .mockResolvedValue({ conversationId: null });
  mockBootstrap.mockResolvedValue({
    conversationId: 'new-master-764',
    endpoint: 'openAI',
    model: 'gpt-6-luna',
  });
  const claim = jest
    .spyOn(dataService, 'claimLeafMasterConversation')
    .mockResolvedValue({ conversationId: 'new-master-764' });
  const { result } = renderHook(() => useOfficeMaster('764', 'user-1', true));

  await waitFor(() => expect(result.current).toBe('new-master-764'));
  expect(resolve).toHaveBeenCalledWith({ type: 'single', groupIds: ['764'] });
  expect(mockBootstrap).toHaveBeenCalledWith(
    { type: 'single', groupIds: ['764'] },
    'gpt-6-luna',
  );
  expect(claim).toHaveBeenCalledWith(
    { type: 'single', groupIds: ['764'] },
    'new-master-764',
  );
});

it('does not create a Master without one enforced platform model', async () => {
  mockStartupConfig = { modelSpecs: { enforce: true, list: [] } };
  jest.spyOn(dataService, 'resolveLeafMasterConversation').mockResolvedValue({
    conversationId: null,
  });
  const { result } = renderHook(() => useOfficeMaster('764', 'user-1', true));

  await waitFor(() => expect(dataService.resolveLeafMasterConversation).toHaveBeenCalled());
  expect(mockBootstrap).not.toHaveBeenCalled();
  expect(result.current).toBeNull();
});

it('leaves the assistant unavailable when the server rejects the lookup', async () => {
  const resolve = jest
    .spyOn(dataService, 'resolveLeafMasterConversation')
    .mockRejectedValue(new Error('lookup failed'));
  const { result } = renderHook(() => useOfficeMaster('764', 'user-1', true));

  await waitFor(() => expect(resolve).toHaveBeenCalled());
  expect(result.current).toBeNull();
});

it('discards a delayed result after the Group changes', async () => {
  let finishOld: ((value: { conversationId: string | null }) => void) | undefined;
  jest.spyOn(dataService, 'resolveLeafMasterConversation').mockImplementation(({ groupIds }) => {
    if (groupIds[0] === '764') return new Promise((resolve) => (finishOld = resolve));
    return Promise.resolve({ conversationId: 'master-765' });
  });
  const { result, rerender } = renderHook(({ group }) => useOfficeMaster(group, 'user-1', true), {
    initialProps: { group: '764' },
  });
  rerender({ group: '765' });
  await waitFor(() => expect(result.current).toBe('master-765'));
  await act(async () => finishOld?.({ conversationId: 'master-764' }));
  expect(result.current).toBe('master-765');
});

it('discards a delayed result after the account changes', async () => {
  let finishOld: ((value: { conversationId: string | null }) => void) | undefined;
  jest
    .spyOn(dataService, 'resolveLeafMasterConversation')
    .mockImplementationOnce(() => new Promise((resolve) => (finishOld = resolve)))
    .mockResolvedValueOnce({ conversationId: 'master-user-2' });
  const { result, rerender } = renderHook(({ account }) => useOfficeMaster('764', account, true), {
    initialProps: { account: 'user-1' },
  });
  rerender({ account: 'user-2' });
  await waitFor(() => expect(result.current).toBe('master-user-2'));
  await act(async () => finishOld?.({ conversationId: 'master-user-1' }));
  expect(result.current).toBe('master-user-2');
});

it('discards a delayed lookup after the session is locked', async () => {
  let finish: ((value: { conversationId: string | null }) => void) | undefined;
  jest
    .spyOn(dataService, 'resolveLeafMasterConversation')
    .mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  const { result } = renderHook(() => useOfficeMaster('764', 'user-1', true));

  await act(async () => {
    mockSessionCurrent = false;
    mockSessionListener?.();
    finish?.({ conversationId: 'master-764' });
  });
  expect(result.current).toBeNull();
});

it('does not reuse a binding when the Office assistant is re-enabled', async () => {
  jest
    .spyOn(dataService, 'resolveLeafMasterConversation')
    .mockResolvedValueOnce({ conversationId: 'master-764' })
    .mockImplementationOnce(() => new Promise(() => undefined));
  const { result, rerender } = renderHook(
    ({ enabled }) => useOfficeMaster('764', 'user-1', enabled),
    {
      initialProps: { enabled: true },
    },
  );
  await waitFor(() => expect(result.current).toBe('master-764'));
  rerender({ enabled: false });
  expect(result.current).toBeNull();
  rerender({ enabled: true });
  expect(result.current).toBeNull();
});
