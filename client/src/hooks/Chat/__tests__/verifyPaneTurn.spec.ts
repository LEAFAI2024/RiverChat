import { ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { verifyPaneTurn } from '../verifyPaneTurn';

const user = { conversationId: 'c1', messageId: 'u1', isCreatedByUser: true } as TMessage;
const answer = {
  conversationId: 'c1',
  messageId: 'a1',
  parentMessageId: 'u1',
  isCreatedByUser: false,
} as TMessage;
const input = {
  conversationId: 'c1',
  userMessageId: 'u1',
  responseMessageId: 'a1',
  terminal: { conversationId: 'c1', responseMessageId: 'a1', outcome: 'completed' },
};

it('confirms the exact persisted user and assistant messages', async () => {
  const readMessage = jest.fn(async (_conversation: string, id: string) =>
    id === 'u1' ? [user] : [answer],
  );
  await expect(verifyPaneTurn({ ...input, isCurrent: () => true, readMessage })).resolves.toEqual({
    userMessage: user,
    responseMessage: answer,
  });
});

it.each([
  { ...answer, parentMessageId: 'another-user' },
  { ...answer, conversationId: 'other-conversation' },
  { ...answer, unfinished: true },
  { ...answer, error: true },
  { ...answer, content: [{ type: ContentTypes.ERROR, error: 'failed' }] } as TMessage,
])('does not confirm the wrong or unfinished reply', async (badAnswer) => {
  const readMessage = jest.fn(async (_conversation: string, id: string) =>
    id === 'u1' ? [user] : [badAnswer],
  );
  await expect(
    verifyPaneTurn({ ...input, isCurrent: () => true, readMessage }),
  ).resolves.toBeNull();
});

it('does not confirm an empty server result', async () => {
  const readMessage = jest.fn(async () => []);
  await expect(
    verifyPaneTurn({ ...input, isCurrent: () => true, readMessage }),
  ).resolves.toBeNull();
});

it('does not confirm before a matching successful terminal event', async () => {
  const readMessage = jest.fn(async () => [user, answer]);
  await expect(
    verifyPaneTurn({
      ...input,
      terminal: { ...input.terminal, outcome: 'error' },
      isCurrent: () => true,
      readMessage,
    }),
  ).resolves.toBeNull();
  expect(readMessage).not.toHaveBeenCalled();
});

it('discards a result if the session changes while the server reads are in flight', async () => {
  let current = true;
  const readMessage = jest.fn(async (_conversation: string, id: string) => {
    current = false;
    return id === 'u1' ? [user] : [answer];
  });
  await expect(
    verifyPaneTurn({ ...input, isCurrent: () => current, readMessage }),
  ).resolves.toBeNull();
});

it('does not convert a server failure into confirmation', async () => {
  const readMessage = jest.fn(async () => {
    throw new Error('read failed');
  });
  await expect(verifyPaneTurn({ ...input, isCurrent: () => true, readMessage })).rejects.toThrow(
    'read failed',
  );
});
