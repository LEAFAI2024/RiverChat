import type {
  OwnedActionSourceInput,
  OwnedActionSourceReader,
  OwnedActionSourceResult,
  OwnedUserInstructionInput,
  OwnedUserInstructionReader,
  OwnedUserInstructionResult,
} from 'librechat-data-provider';
import type { Model } from 'mongoose';

import { getTenantId, SYSTEM_TENANT_ID } from '../config/tenantContext';

interface SourceMessage {
  messageId: string;
  conversationId: string;
  user: string;
  tenantId?: string;
  parentMessageId?: string | null;
  text?: string;
  isCreatedByUser: boolean;
  unfinished?: boolean;
  error?: boolean;
  isTemporary?: boolean;
  createdAt?: Date;
  subagentTask?: object;
  subagentTriggerProjection?: object;
  privacyRevision?: string;
}
interface SourceConversation {
  conversationId: string;
  user?: string;
  tenantId?: string;
}
const sourceText = (value: string | undefined): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const sourceId = (value: string): boolean =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && !value.includes('\0');
const tenantMatches = (tenantId: string): boolean => {
  const active = getTenantId();
  return (
    tenantId !== SYSTEM_TENANT_ID && (!active || active === SYSTEM_TENANT_ID || active === tenantId)
  );
};
const durable = (message: SourceMessage): boolean =>
  message.unfinished === false &&
  message.error === false &&
  message.isTemporary === false &&
  message.subagentTask == null &&
  message.subagentTriggerProjection == null &&
  message.privacyRevision == null &&
  message.createdAt instanceof Date &&
  Number.isFinite(message.createdAt.getTime());

/** Every query binds the caller's verified tenant, owner and conversation. Never search nearby messages. */
export function createOwnedActionSourceResolver<
  Message extends SourceMessage,
  Conversation extends SourceConversation,
>(models: {
  messages: Model<Message>;
  conversations: Model<Conversation>;
}): OwnedActionSourceReader & OwnedUserInstructionReader {
  const read = (
    input: { tenantId: string; userId: string; conversationId: string },
    messageId: string,
  ) =>
    models.messages
      .findOne({
        tenantId: input.tenantId,
        user: input.userId,
        conversationId: input.conversationId,
        messageId,
      })
      .select({
        messageId: 1,
        parentMessageId: 1,
        text: 1,
        isCreatedByUser: 1,
        unfinished: 1,
        error: 1,
        isTemporary: 1,
        createdAt: 1,
        subagentTask: 1,
        subagentTriggerProjection: 1,
        privacyRevision: 1,
      })
      .lean<SourceMessage>()
      .exec();
  const conversation = (input: { tenantId: string; userId: string; conversationId: string }) =>
    models.conversations
      .findOne({
        tenantId: input.tenantId,
        user: input.userId,
        conversationId: input.conversationId,
      })
      .select({ conversationId: 1 })
      .lean()
      .exec();
  async function resolveOwnedUserInstruction(
    input: OwnedUserInstructionInput,
  ): Promise<OwnedUserInstructionResult> {
    if (
      !tenantMatches(input.tenantId) ||
      ![input.tenantId, input.userId, input.conversationId, input.instructionMessageId].every(
        sourceId,
      )
    )
      return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
    const [owned, message] = await Promise.all([
      conversation(input),
      read(input, input.instructionMessageId),
    ]);
    if (!owned || !message) return { ok: false, error: { code: 'SOURCE_NOT_FOUND' } };
    if (message.isCreatedByUser !== true)
      return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
    if (!durable(message) || !sourceText(message.text))
      return { ok: false, error: { code: 'SOURCE_INCOMPLETE' } };
    return {
      ok: true,
      instruction: {
        messageId: message.messageId,
        text: message.text,
        createdAt: message.createdAt!.toISOString(),
      },
    };
  }
  async function resolveOwnedActionSource(
    input: OwnedActionSourceInput,
  ): Promise<OwnedActionSourceResult> {
    if (
      !tenantMatches(input.tenantId) ||
      !Number.isInteger(input.maxChainLength) ||
      input.maxChainLength < 1 ||
      input.maxChainLength > 10000 ||
      ![input.tenantId, input.userId, input.conversationId, input.assistantMessageId].every(
        sourceId,
      )
    )
      return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
    const [owned, assistant] = await Promise.all([
      conversation(input),
      read(input, input.assistantMessageId),
    ]);
    if (!owned || !assistant) return { ok: false, error: { code: 'SOURCE_NOT_FOUND' } };
    if (assistant.isCreatedByUser !== false)
      return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
    if (!durable(assistant) || !sourceText(assistant.text) || !assistant.parentMessageId)
      return { ok: false, error: { code: 'SOURCE_INCOMPLETE' } };
    const chainMessageIds = [assistant.messageId],
      visited = new Set(chainMessageIds);
    let parentMessageId = assistant.parentMessageId;
    for (let depth = 1; depth < input.maxChainLength; depth++) {
      if (!sourceId(parentMessageId) || visited.has(parentMessageId))
        return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      visited.add(parentMessageId);
      const parent = await read(input, parentMessageId);
      if (!parent) return { ok: false, error: { code: 'SOURCE_INCOMPLETE' } };
      chainMessageIds.push(parent.messageId);
      if (!durable(parent)) return { ok: false, error: { code: 'SOURCE_INCOMPLETE' } };
      if (parent.isCreatedByUser === true) {
        if (!sourceText(parent.text)) return { ok: false, error: { code: 'SOURCE_INCOMPLETE' } };
        return {
          ok: true,
          assistant: {
            messageId: assistant.messageId,
            text: assistant.text,
            parentMessageId: assistant.parentMessageId,
            createdAt: assistant.createdAt!.toISOString(),
          },
          instruction: {
            messageId: parent.messageId,
            text: parent.text,
            createdAt: parent.createdAt!.toISOString(),
          },
          chainMessageIds,
        };
      }
      if (parent.isCreatedByUser !== false || !parent.parentMessageId)
        return { ok: false, error: { code: 'SOURCE_INCOMPLETE' } };
      parentMessageId = parent.parentMessageId;
    }
    return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
  }
  return { resolveOwnedActionSource, resolveOwnedUserInstruction };
}
/** Uses only models already registered on the explicitly injected connection. */
export function createOwnedActionSourceMethods(
  mongoose: typeof import('mongoose'),
): OwnedActionSourceReader & OwnedUserInstructionReader {
  return createOwnedActionSourceResolver({
    messages: mongoose.model<SourceMessage>('Message'),
    conversations: mongoose.model<SourceConversation>('Conversation'),
  });
}
