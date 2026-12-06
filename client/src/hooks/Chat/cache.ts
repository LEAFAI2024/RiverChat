import { Constants, QueryKeys } from 'librechat-data-provider';
import type { QueryClient } from '@tanstack/react-query';
import type { TMessage } from 'librechat-data-provider';

type MessageCacheIdsParams = {
  queryParam: string;
  conversationId?: string | null;
  messages: TMessage[];
};

export type MessageSnapshotCommit = {
  /** The conversation cache key this stream belongs to. */
  conversationId: string;
  /** Immutable history captured when the stream was submitted. */
  baseMessages: TMessage[];
  /** Temporary response row replaced by a later stream snapshot. */
  ephemeralMessageId?: string;
};

/** Reconcile a stream snapshot with messages committed after the stream began. */
export function reconcileMessageSnapshot(
  baseMessages: TMessage[],
  currentMessages: TMessage[] | undefined,
  nextMessages: TMessage[],
  ephemeralMessageId?: string,
): TMessage[] {
  if (!currentMessages?.length) {
    return nextMessages;
  }

  const baseIds = new Set(baseMessages.map(({ messageId }) => messageId));
  const seen = new Set(nextMessages.map(({ messageId }) => messageId));
  const concurrent = currentMessages.filter(({ messageId }) => {
    if (baseIds.has(messageId) || seen.has(messageId) || messageId === ephemeralMessageId) {
      return false;
    }
    seen.add(messageId);
    return true;
  });

  return concurrent.length ? [...nextMessages, ...concurrent] : nextMessages;
}

export function commitMessageSnapshot(
  queryClient: QueryClient,
  commit: MessageSnapshotCommit,
  messages: TMessage[],
): void {
  queryClient.setQueryData<TMessage[]>([QueryKeys.messages, commit.conversationId], (current) =>
    reconcileMessageSnapshot(commit.baseMessages, current, messages, commit.ephemeralMessageId),
  );
}

function isConcreteConversationId(conversationId?: string | null): conversationId is string {
  return (
    !!conversationId &&
    conversationId !== Constants.NEW_CONVO &&
    conversationId !== Constants.PENDING_CONVO
  );
}

export function getMessagesConversationId(messages: TMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const conversationId = messages[i]?.conversationId;
    if (isConcreteConversationId(conversationId)) {
      return conversationId;
    }
  }
}

export function getMessageCacheIds({
  queryParam,
  conversationId,
  messages,
}: MessageCacheIdsParams): string[] {
  const ids = [queryParam];
  const messageConversationId = getMessagesConversationId(messages);

  if (queryParam === Constants.NEW_CONVO && isConcreteConversationId(conversationId)) {
    ids.push(conversationId);
  }

  if (isConcreteConversationId(messageConversationId) && !ids.includes(messageConversationId)) {
    ids.push(messageConversationId);
  }

  return ids;
}
