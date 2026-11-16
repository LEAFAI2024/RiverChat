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
  mockAgents = { staff: { id: 'staff-agent-1', name: 'Staff Agent' } };
  jest.restoreAllMocks();
});

it('resolves only one visible Staff Agent and fails closed when absent or ambiguous', () => {
  expect(resolveStaffAgentId(mockAgents as never)).toBe('staff-agent-1');
  expect(resolveStaffAgentId(undefined)).toBeNull();
  expect(
    resolveStaffAgentId({
      first: { id: 'one', name: 'Staff Agent' },
      second: { id: 'two', name: 'staff agent' },
    } as never),
  ).toBeNull();
});

it('resolves the existing Staff Agent conversation for the FileX source Group', async () => {
  const resolve = jest
    .spyOn(dataService, 'resolveLeafSpecialConversation')
    .mockResolvedValue({ conversationId: 'staff-764' });
  const { result } = renderHook(() => useOfficeStaff('764', 'user-1', true));

  await waitFor(() =>
    expect(result.current).toEqual({ agentId: 'staff-agent-1', conversationId: 'staff-764' }),
  );
  expect(resolve).toHaveBeenCalledWith({
    agentId: 'staff-agent-1',
    room: { type: 'single', groupIds: ['764'] },
  });
});

it('does not call the resolver when Staff Agent is not uniquely available', () => {
  mockAgents = {
    staff: { id: 'staff-agent-1', name: 'Staff Agent' },
    duplicate: { id: 'other', name: 'Staff Agent' },
  };
  const resolve = jest.spyOn(dataService, 'resolveLeafSpecialConversation');
  const { result } = renderHook(() => useOfficeStaff('764', 'user-1', true));
  expect(result.current).toBeNull();
  expect(resolve).not.toHaveBeenCalled();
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
