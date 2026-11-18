import { createHash } from 'node:crypto';

type ChatMessage = {
  _id?: { toString(): string } | string;
  messageId?: string;
  conversationId?: string;
  tenantId?: string;
  user?: { toString(): string } | string;
  parentMessageId?: string | null;
  isCreatedByUser?: boolean;
  text?: string;
  sender?: string;
};

/**
 * The caller must authorize the exact room and serialize this operation against other
 * conversation writes. getParent must return the selected authoritative branch head.
 * Storage operations are supplied by the host's existing conversation and message methods.
 */
export function createSocialChatMessageWriter(deps: {
  getMessage: (input: { user: string; messageId: string }) => Promise<ChatMessage | null>;
  getParent: (userId: string, conversationId: string) => Promise<string | null>;
  saveMessage: (
    context: { userId: string },
    input: Pick<
      ChatMessage,
      | 'messageId'
      | 'conversationId'
      | 'tenantId'
      | 'parentMessageId'
      | 'isCreatedByUser'
      | 'text'
      | 'sender'
    >,
    options: { insertOnly: true },
  ) => Promise<ChatMessage | null | undefined>;
  appendReference: (userId: string, conversationId: string, id: string) => Promise<unknown>;
}) {
  return async (input: {
    tenantId: string;
    userId: string;
    conversationId: string;
    hubMessageId: string;
    body: string;
    sender: string;
    nativeDataScope?: { kind: 'absent' } | { kind: 'tenant'; tenantId: string };
  }): Promise<void> => {
    if (
      [
        input.tenantId,
        input.userId,
        input.conversationId,
        input.hubMessageId,
        input.body,
        input.sender,
      ].some((value) => typeof value !== 'string' || !value.trim())
    ) {
      throw new Error('SOCIAL_CHAT_MESSAGE_INVALID');
    }
    const hash = createHash('sha256')
      .update(JSON.stringify([input.tenantId, input.userId, input.hubMessageId]))
      .digest('hex');
    const messageId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20, 32)}`;
    const existing = await deps.getMessage({ user: input.userId, messageId });
    const parentMessageId = existing
      ? (existing.parentMessageId ?? null)
      : await deps.getParent(input.userId, input.conversationId);
    let storedTenantId: string | undefined = input.tenantId;
    if (input.nativeDataScope?.kind === 'tenant') {
      storedTenantId = input.nativeDataScope.tenantId;
    } else if (input.nativeDataScope?.kind === 'absent') {
      storedTenantId = undefined;
    }
    const message = {
      messageId,
      conversationId: input.conversationId,
      ...(storedTenantId !== undefined && { tenantId: storedTenantId }),
      parentMessageId,
      isCreatedByUser: false,
      sender: input.sender,
      text: input.body,
    };
    const saved = await deps.saveMessage({ userId: input.userId }, message, { insertOnly: true });
    if (
      !saved?._id ||
      saved.messageId !== messageId ||
      saved.conversationId !== input.conversationId ||
      saved.tenantId !== storedTenantId ||
      String(saved.user) !== input.userId ||
      saved.parentMessageId !== parentMessageId ||
      saved.isCreatedByUser !== false ||
      saved.sender !== input.sender ||
      saved.text !== input.body
    )
      throw new Error('SOCIAL_CHAT_MESSAGE_CONFLICT');
    const appended = await deps.appendReference(
      input.userId,
      input.conversationId,
      String(saved._id),
    );
    if (!appended) throw new Error('SOCIAL_CHAT_CONVERSATION_UNAVAILABLE');
  };
}
