import { renderHook } from '@testing-library/react';
import usePaneRuntime from '../usePaneRuntime';

const mockHelpers = jest.fn();
const mockStream = jest.fn();
const mockResume = jest.fn();
const mockReveal = jest.fn();
const mockDrain = jest.fn();
const mockSubmission = { conversation: { conversationId: 'office-conversation' } };
const mockChat = { getMessages: jest.fn(), ask: jest.fn() };

jest.mock('jotai', () => ({ useAtomValue: () => mockSubmission }));
jest.mock('@librechat/chat/react', () => ({ submissionByIndex: (index: number) => index }));
jest.mock('../useChatHelpers', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockHelpers(...args),
}));
jest.mock('~/hooks/SSE/useAdaptiveSSE', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockStream(...args),
}));
jest.mock('~/hooks/SSE/useResumeOnLoad', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockResume(...args),
}));
jest.mock('../useQueuedTurnReveal', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockReveal(...args),
}));
jest.mock('../useQueueDrain', () => ({
  __esModule: true,
  default: (...args: unknown[]) => mockDrain(...args),
}));

it('connects an independently indexed pane to its stream, resume and queue', () => {
  const reveal = jest.fn();
  const ensureLatest = jest.fn();
  mockHelpers.mockReturnValue(mockChat);
  mockReveal.mockReturnValue(reveal);
  const { result, rerender } = renderHook(
    ({ ready }) =>
      usePaneRuntime({
        index: 2,
        conversationId: 'office-conversation',
        messagesReady: ready,
        ensureLatest,
      }),
    { initialProps: { ready: false } },
  );
  expect(mockHelpers).toHaveBeenCalledWith(2, 'office-conversation', ensureLatest);
  expect(mockStream).toHaveBeenCalledWith(mockSubmission, mockChat, false, 2);
  expect(mockResume).toHaveBeenLastCalledWith(
    'office-conversation',
    mockChat.getMessages,
    2,
    false,
  );
  expect(mockDrain).toHaveBeenCalledWith(2, 'office-conversation', mockChat.ask, reveal);
  expect(result.current.chat).toBe(mockChat);
  rerender({ ready: true });
  expect(mockResume).toHaveBeenLastCalledWith('office-conversation', mockChat.getMessages, 2, true);
});
