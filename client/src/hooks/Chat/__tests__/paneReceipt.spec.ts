import type { TMessage } from 'librechat-data-provider';
import { createPaneReceipt } from '../paneReceipt';

const response = {
  conversationId: 'c1',
  messageId: 'a1',
  parentMessageId: 'u1',
  isCreatedByUser: false,
} as TMessage;
const user = { conversationId: 'c1', messageId: 'u1', isCreatedByUser: true } as TMessage;

it('verifies matching server frames once before confirming a reply', async () => {
  const onConfirmed = jest.fn();
  const onFailure = jest.fn();
  const verify = jest.fn().mockResolvedValue({ userMessage: user, responseMessage: response });
  const observe = createPaneReceipt({
    conversationId: 'c1',
    userMessageId: 'u1',
    isCurrent: () => true,
    onConfirmed,
    onFailure,
    verify,
  });
  observe({
    type: 'created',
    data: { created: true, message: { conversationId: 'c1', messageId: 'u1' } },
  });
  const final = {
    type: 'final',
    data: { final: true, conversation: { conversationId: 'c1' }, responseMessage: response },
  } as const;
  observe(final);
  observe(final);
  await Promise.resolve();
  expect(verify).toHaveBeenCalledTimes(1);
  expect(onConfirmed).toHaveBeenCalledWith(response);
  expect(onFailure).not.toHaveBeenCalled();
});

it('does not accept another conversation or a final without a matching created event', () => {
  const verify = jest.fn();
  const observe = createPaneReceipt({
    conversationId: 'c1',
    userMessageId: 'u1',
    isCurrent: () => true,
    onConfirmed: jest.fn(),
    onFailure: jest.fn(),
    verify,
  });
  observe({
    type: 'created',
    data: { created: true, message: { conversationId: 'other', messageId: 'u1' } },
  });
  observe({
    type: 'final',
    data: { final: true, conversation: { conversationId: 'c1' }, responseMessage: response },
  });
  expect(verify).not.toHaveBeenCalled();
});

it('accepts matching server sync evidence after reconnect', async () => {
  const onConfirmed = jest.fn();
  const verify = jest.fn().mockResolvedValue({ userMessage: user, responseMessage: response });
  const observe = createPaneReceipt({
    conversationId: 'c1',
    userMessageId: 'u1',
    isCurrent: () => true,
    onConfirmed,
    onFailure: jest.fn(),
    verify,
  });
  observe({ type: 'sync', data: { sync: true, conversationId: 'c1', requestMessage: user } });
  observe({
    type: 'final',
    data: { final: true, conversation: { conversationId: 'c1' }, responseMessage: response },
  });
  await Promise.resolve();
  expect(onConfirmed).toHaveBeenCalledWith(response);
});

it('does not deliver a reply after the session becomes stale during verification', async () => {
  let current = true;
  const onConfirmed = jest.fn();
  const verify = jest.fn().mockImplementation(async () => {
    current = false;
    return { userMessage: user, responseMessage: response };
  });
  const observe = createPaneReceipt({
    conversationId: 'c1',
    userMessageId: 'u1',
    isCurrent: () => current,
    onConfirmed,
    onFailure: jest.fn(),
    verify,
  });
  observe({
    type: 'created',
    data: { created: true, message: { conversationId: 'c1', messageId: 'u1' } },
  });
  observe({
    type: 'final',
    data: { final: true, conversation: { conversationId: 'c1' }, responseMessage: response },
  });
  await Promise.resolve();
  expect(onConfirmed).not.toHaveBeenCalled();
});

it('reports a failed terminal event without confirming a reply', () => {
  const onFailure = jest.fn();
  const verify = jest.fn();
  const observe = createPaneReceipt({
    conversationId: 'c1',
    userMessageId: 'u1',
    isCurrent: () => true,
    onConfirmed: jest.fn(),
    onFailure,
    verify,
  });
  observe({
    type: 'created',
    data: { created: true, message: { conversationId: 'c1', messageId: 'u1' } },
  });
  observe({
    type: 'final',
    data: {
      final: true,
      terminalStatus: 'error',
      conversation: { conversationId: 'c1' },
      responseMessage: response,
    },
  });
  expect(onFailure).toHaveBeenCalledTimes(1);
  expect(verify).not.toHaveBeenCalled();
});
