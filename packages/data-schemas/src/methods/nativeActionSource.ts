import type {
  OwnedNativeUserInstructionInput,
  OwnedNativeUserInstructionReader,
  OwnedNativeUserInstructionResult,
} from 'librechat-data-provider';
import type { Model } from 'mongoose';
import {
  getTenantId,
  getNativeTenantId,
  getUserId,
  SYSTEM_TENANT_ID,
} from '../config/tenantContext';

interface NativeConversation {
  user?: string;
  conversationId: string;
  tenantId?: string;
}
interface NativeMessage extends NativeConversation {
  messageId: string;
  text?: string;
  isCreatedByUser?: boolean;
  unfinished?: boolean;
  error?: boolean;
  isTemporary?: boolean;
  createdAt?: Date;
  subagentTask?: object;
  subagentTriggerProjection?: object;
  privacyRevision?: string;
}
const validId = (value: string): boolean =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && !value.includes('\0');

/** Explicit native namespace only. Never changes ALS, stamps data, or retries another tenant. */
export function createOwnedNativeUserInstructionResolver<
  Message extends NativeMessage,
  Conversation extends NativeConversation,
>(models: {
  messages: Model<Message>;
  conversations: Model<Conversation>;
}): OwnedNativeUserInstructionReader {
  return {
    async resolveOwnedNativeUserInstruction(
      input: OwnedNativeUserInstructionInput,
    ): Promise<OwnedNativeUserInstructionResult> {
      const nativeTenantId = input.nativeTenantId;
      const activeTenant = getNativeTenantId();
      const activeUser = getUserId();
      if (
        ![input.userId, input.conversationId, input.instructionMessageId].every(validId) ||
        (nativeTenantId !== undefined && !validId(nativeTenantId)) ||
        nativeTenantId === SYSTEM_TENANT_ID ||
        activeTenant === SYSTEM_TENANT_ID ||
        getTenantId() === SYSTEM_TENANT_ID ||
        activeTenant !== nativeTenantId ||
        (activeUser !== undefined && activeUser !== input.userId)
      )
        return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      const scope = {
        tenantId: nativeTenantId === undefined ? { $exists: false } : nativeTenantId,
        user: input.userId,
        conversationId: input.conversationId,
      };
      const [conversations, messages] = await Promise.all([
        models.conversations
          .find(scope)
          .limit(2)
          .select({ tenantId: 1, user: 1, conversationId: 1 })
          .lean<NativeConversation[]>()
          .exec(),
        models.messages
          .find({ ...scope, messageId: input.instructionMessageId })
          .limit(2)
          .select({
            tenantId: 1,
            user: 1,
            conversationId: 1,
            messageId: 1,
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
          .lean<NativeMessage[]>()
          .exec(),
      ]);
      if (
        getNativeTenantId() !== nativeTenantId ||
        getTenantId() === SYSTEM_TENANT_ID ||
        (getUserId() !== undefined && getUserId() !== input.userId)
      )
        return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      if (!conversations.length || !messages.length)
        return { ok: false, error: { code: 'SOURCE_NOT_FOUND' } };
      if (conversations.length !== 1 || messages.length !== 1)
        return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      const conversation = conversations[0],
        message = messages[0];
      const exactScope = (record: NativeConversation): boolean =>
        record.user === input.userId &&
        record.conversationId === input.conversationId &&
        (nativeTenantId === undefined
          ? !Object.prototype.hasOwnProperty.call(record, 'tenantId')
          : record.tenantId === nativeTenantId);
      if (
        !exactScope(conversation) ||
        !exactScope(message) ||
        message.messageId !== input.instructionMessageId ||
        message.isCreatedByUser !== true
      )
        return { ok: false, error: { code: 'SOURCE_CHAIN_INVALID' } };
      if (
        typeof message.text !== 'string' ||
        !message.text.trim() ||
        message.unfinished !== false ||
        message.error !== false ||
        message.isTemporary !== false ||
        message.subagentTask != null ||
        message.subagentTriggerProjection != null ||
        message.privacyRevision != null ||
        !(message.createdAt instanceof Date) ||
        !Number.isFinite(message.createdAt.getTime())
      )
        return { ok: false, error: { code: 'SOURCE_INCOMPLETE' } };
      return {
        ok: true,
        instruction: {
          messageId: message.messageId,
          text: message.text,
          createdAt: message.createdAt.toISOString(),
        },
        nativeScope:
          nativeTenantId === undefined
            ? { kind: 'unscoped', tenantId: null }
            : { kind: 'tenant', tenantId: message.tenantId! },
      };
    },
  };
}

/** Uses models already registered on the injected native Mongo connection. */
export function createOwnedNativeUserInstructionMethods(
  mongoose: typeof import('mongoose'),
): OwnedNativeUserInstructionReader {
  return createOwnedNativeUserInstructionResolver({
    messages: mongoose.model<NativeMessage>('Message'),
    conversations: mongoose.model<NativeConversation>('Conversation'),
  });
}
