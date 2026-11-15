import { ContentTypes, dataService } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';

type ReadMessage = (conversationId: string, messageId: string) => Promise<TMessage[]>;

/** Checks server-persisted messages after the caller has observed a completed run. */
export async function verifyPaneTurn({
  conversationId,
  userMessageId,
  responseMessageId,
  terminal,
  isCurrent,
  readMessage = dataService.getMessageById,
}: {
  conversationId: string;
  userMessageId: string;
  responseMessageId: string;
  terminal: { conversationId: string | null; responseMessageId?: string; outcome: string };
  isCurrent: () => boolean;
  readMessage?: ReadMessage;
}): Promise<{ userMessage: TMessage; responseMessage: TMessage } | null> {
  if (
    !conversationId ||
    !userMessageId ||
    !responseMessageId ||
    terminal.conversationId !== conversationId ||
    terminal.responseMessageId !== responseMessageId ||
    terminal.outcome !== 'completed' ||
    !isCurrent()
  )
    return null;
  const [users, responses] = await Promise.all([
    readMessage(conversationId, userMessageId),
    readMessage(conversationId, responseMessageId),
  ]);
  if (!isCurrent()) return null;
  const user = users.find((message) => message.messageId === userMessageId);
  const response = responses.find((message) => message.messageId === responseMessageId);
  if (
    !user ||
    !response ||
    user.conversationId !== conversationId ||
    response.conversationId !== conversationId ||
    user.isCreatedByUser !== true ||
    response.isCreatedByUser !== false ||
    response.parentMessageId !== userMessageId ||
    response.unfinished === true ||
    response.error === true ||
    response.content?.some((part) => part.type === ContentTypes.ERROR)
  )
    return null;
  return { userMessage: user, responseMessage: response };
}
