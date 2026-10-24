import type {
  OwnedActionSourceInput,
  OwnedActionSourceReader,
  OwnedActionSourceResult,
} from 'librechat-data-provider';
import type { Model } from 'mongoose';

interface SourceMessage {
  messageId: string;
  conversationId: string;
  user: string;
  tenantId?: string;
  parentMessageId?: string;
  text?: string;
  isCreatedByUser: boolean;
  unfinished?: boolean;
  error?: boolean;
}
interface SourceConversation {
  conversationId: string;
  user?: string;
  tenantId?: string;
}

const sourceText = (text: string | undefined): text is string =>
  typeof text === 'string' && text.trim().length > 0;
const sourceId = (id: string): boolean =>
  typeof id === 'string' && id.length > 0 && id.trim() === id && !id.includes('\0');

/** Models and the configured traversal bound arrive from the composition owner. No global connection is read. */
export function createOwnedActionSourceResolver<
  Message extends SourceMessage,
  Conversation extends SourceConversation,
>(models: {
  messages: Model<Message>;
  conversations: Model<Conversation>;
}): OwnedActionSourceReader {
  async function resolveOwnedActionSource(
    input: OwnedActionSourceInput,
  ): Promise<OwnedActionSourceResult> {
    if (
      !Number.isInteger(input.maxChainLength) ||
      input.maxChainLength < 1 ||
      input.maxChainLength > 10000 ||
      ![input.tenantId, input.userId, input.conversationId, input.assistantMessageId].every(
        sourceId,
      )
    )
      return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
    const scope = {
      tenantId: input.tenantId,
      user: input.userId,
      conversationId: input.conversationId,
    };
    const conversation = await models.conversations
      .findOne(scope)
      .select({ conversationId: 1 })
      .lean()
      .exec();
    if (!conversation) return { ok: false, error: { code: 'SOURCE_NOT_FOUND' } };
    const read = (messageId: string) =>
      models.messages
        .findOne({ ...scope, messageId })
        .select({
          messageId: 1,
          parentMessageId: 1,
          text: 1,
          isCreatedByUser: 1,
          unfinished: 1,
          error: 1,
        })
        .lean<SourceMessage>()
        .exec();
    const assistant = await read(input.assistantMessageId);
    if (!assistant) return { ok: false, error: { code: 'SOURCE_NOT_FOUND' } };
    if (assistant.isCreatedByUser !== false)
      return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
    if (
      assistant.unfinished !== false ||
      assistant.error !== false ||
      !sourceText(assistant.text) ||
      !assistant.parentMessageId
    )
      return { ok: false, error: { code: 'SOURCE_INCOMPLETE' } };
    const chainMessageIds = [assistant.messageId];
    const visited = new Set(chainMessageIds);
    let parentMessageId = assistant.parentMessageId;
    for (let depth = 1; depth < input.maxChainLength; depth++) {
      if (!sourceId(parentMessageId) || visited.has(parentMessageId))
        return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      visited.add(parentMessageId);
      const parent = await read(parentMessageId);
      if (!parent) return { ok: false, error: { code: 'SOURCE_INCOMPLETE' } };
      chainMessageIds.push(parent.messageId);
      if (parent.isCreatedByUser === true) {
        if (!sourceText(parent.text)) return { ok: false, error: { code: 'SOURCE_INCOMPLETE' } };
        return {
          ok: true,
          assistant: {
            messageId: assistant.messageId,
            text: assistant.text,
            parentMessageId: assistant.parentMessageId,
          },
          instruction: { messageId: parent.messageId, text: parent.text },
          chainMessageIds,
        };
      }
      if (
        parent.isCreatedByUser !== false ||
        parent.unfinished !== false ||
        parent.error !== false ||
        !parent.parentMessageId
      )
        return { ok: false, error: { code: 'SOURCE_INCOMPLETE' } };
      parentMessageId = parent.parentMessageId;
    }
    return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
  }
  return { resolveOwnedActionSource };
}

/** Pure composition over models already registered on the caller's Mongoose instance. */
export function createOwnedActionSourceMethods(
  mongoose: typeof import('mongoose'),
): OwnedActionSourceReader {
  return createOwnedActionSourceResolver({
    messages: mongoose.model<SourceMessage>('Message'),
    conversations: mongoose.model<SourceConversation>('Conversation'),
  });
}
