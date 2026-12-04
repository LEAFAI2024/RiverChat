import { dataService } from 'librechat-data-provider';
import { act, renderHook, waitFor } from '@testing-library/react';
import { resolveStaffAgentId, useOfficeStaff } from './useOfficeStaff';

let mockSessionCurrent = true;
let mockSessionListener: (() => void) | undefined;
let mockAgents: Record<string, { id: string; name: string } | undefined> | undefined;
jest.mock('~/Providers/AgentsMapContext', () => ({
  useAgentsMapContext: () => mockAgents,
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
  mockAgents = {
    'agent-visible-test-id': { id: 'agent-visible-test-id', name: 'Graphic Design Assistant' },
    'staff-assistant-test-id': { id: 'staff-assistant-test-id', name: 'Staff Assistant' },
  };
  jest.restoreAllMocks();
});

it('resolves one visible Graphic Design Assistant ID and fails closed when absent or ambiguous', () => {
  expect(resolveStaffAgentId(mockAgents as never)).toBe('agent-visible-test-id');
  expect(resolveStaffAgentId(undefined)).toBeNull();
  expect(
    resolveStaffAgentId({
      staff: { id: 'staff', name: 'Staff Assistant' },
    } as never),
  ).toBeNull();
  expect(
    resolveStaffAgentId({
      one: { id: 'one', name: 'Graphic Design Assistant' },
      two: { id: 'two', name: 'graphic design assistant' },
    } as never),
  ).toBeNull();
});

it('uses the visible Graphic Design Assistant ID to resolve the FileX Group conversation', async () => {
  const resolve = jest
    .spyOn(dataService, 'resolveLeafSpecialConversation')
    .mockResolvedValue({ conversationId: 'staff-764' });
  const { result } = renderHook(() => useOfficeStaff('764', 'user-1', true));

  await waitFor(() =>
    expect(result.current).toEqual({
      agentId: 'agent-visible-test-id',
      conversationId: 'staff-764',
    }),
  );
  expect(resolve).toHaveBeenCalledWith({
    agentId: 'agent-visible-test-id',
    room: { type: 'single', groupIds: ['764'] },
  });
});

it('does not call the resolver when Graphic Design Assistant is not uniquely available', () => {
  mockAgents = {
    'agent-visible-test-id': { id: 'agent-visible-test-id', name: 'Graphic Design Assistant' },
    'second-visible-test-id': { id: 'second-visible-test-id', name: 'Graphic Design Assistant' },
  };
  const resolve = jest.spyOn(dataService, 'resolveLeafSpecialConversation');
  const { result } = renderHook(() => useOfficeStaff('764', 'user-1', true));
  expect(result.current).toBeNull();
  expect(resolve).not.toHaveBeenCalled();
});

it('fails closed when the candidate label does not match its catalog ID', () => {
  expect(
    resolveStaffAgentId({
      'catalog-id': { id: 'different-id', name: 'Graphic Design Assistant' },
    } as never),
  ).toBeNull();
});

it('clears the binding when the authenticated session is locked', async () => {
  jest.spyOn(dataService, 'resolveLeafSpecialConversation').mockResolvedValue({
    conversationId: 'staff-764',
  });
  const { result } = renderHook(() => useOfficeStaff('764', 'user-1', true));
  await waitFor(() => expect(result.current?.conversationId).toBe('staff-764'));

  act(() => {
    mockSessionCurrent = false;
    mockSessionListener?.();
  });
  expect(result.current).toBeNull();
});

it('discards a delayed result after the Group changes', async () => {
  let finishOld: ((value: { conversationId: string }) => void) | undefined;
  jest.spyOn(dataService, 'resolveLeafSpecialConversation').mockImplementation(({ room }) => {
    if (room.groupIds[0] === '764') return new Promise((resolve) => (finishOld = resolve));
    return Promise.resolve({ conversationId: 'staff-765' });
  });
  const { result, rerender } = renderHook(({ group }) => useOfficeStaff(group, 'user-1', true), {
    initialProps: { group: '764' },
  });
  rerender({ group: '765' });
  await waitFor(() => expect(result.current?.conversationId).toBe('staff-765'));
  await act(async () => finishOld?.({ conversationId: 'staff-764' }));
  expect(result.current?.conversationId).toBe('staff-765');
});
