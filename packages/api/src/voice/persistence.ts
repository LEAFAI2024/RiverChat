import { messageFilterPiiSchema } from 'librechat-data-provider';
import type {
  MessageMethods,
  ConversationMethods,
  IMessage,
  AppConfig,
} from '@librechat/data-schemas';
import type { VoiceInputRepository, VoiceInputRow } from './input';
import type { AuthContext } from '../leaf/foundation/types';
import { createVoiceInputProtection } from './protection';

type Dependencies = Pick<
  MessageMethods,
  'getMessages' | 'getPrivateMessageTexts' | 'saveVoiceInputMessage'
> &
  Pick<ConversationMethods, 'getConvo' | 'saveConvo'> & {
    getConfig(): Promise<Pick<AppConfig, 'filters' | 'messageFilter' | 'interfaceConfig'>>;
    getKey(): string;
  };

/** The shared native message writer owns encryption, retention and conversation indexing. */
export function createVoiceInputRepository(
  db: Dependencies,
  owner: AuthContext,
): VoiceInputRepository {
  let configPromise: ReturnType<Dependencies['getConfig']> | undefined;
  const config = () => (configPromise ??= db.getConfig());
  let protectionPromise: Promise<ReturnType<typeof createVoiceInputProtection>> | undefined;
  const protection = () =>
    (protectionPromise ??= config().then((value) =>
      createVoiceInputProtection({
        userId: owner.riverUserId,
        tenantId: owner.tenantId,
        filters: value.filters,
        legacyPii:
          value.messageFilter?.pii === undefined
            ? undefined
            : messageFilterPiiSchema.parse(value.messageFilter.pii),
        getKey: db.getKey,
      }),
    ));
  const conversations = new Map<string, ReturnType<ConversationMethods['getConvo']>>();
  const conversation = (userId: string, conversationId: string) => {
    if (userId !== owner.riverUserId) throw new Error('VOICE_INPUT_OWNER_DENIED');
    if (!conversations.has(conversationId))
      conversations.set(conversationId, db.getConvo(userId, conversationId));
    return conversations.get(conversationId)!;
  };
  const row = (
    value: IMessage,
  ): VoiceInputRow & { privateText?: string; privacyRevision?: string } => {
    if (
      typeof value.messageId !== 'string' ||
      typeof value.parentMessageId !== 'string' ||
      typeof value.conversationId !== 'string' ||
      typeof value.text !== 'string' ||
      value.isCreatedByUser !== true
    )
      throw new Error('VOICE_INPUT_SOURCE_INVALID');
    return {
      messageId: value.messageId,
      parentMessageId: value.parentMessageId,
      conversationId: value.conversationId,
      text: value.text,
      isCreatedByUser: true,
      privateText: value.privateText,
      privacyRevision: value.privacyRevision,
    };
  };
  return {
    async read(userId, conversationId, messageId) {
      if (userId !== owner.riverUserId) throw new Error('VOICE_INPUT_OWNER_DENIED');
      const values = await db.getMessages({ user: userId, conversationId, messageId });
      const value = values[0];
      if (!value) return null;
      // The anchor may be an assistant; it is validated as an owned row, never reinserted.
      if (value.isCreatedByUser !== true)
        return {
          messageId: value.messageId,
          conversationId: value.conversationId,
          isCreatedByUser: false,
        };
      const source = row(value);
      if (source.privacyRevision) {
        const privateRows = await db.getPrivateMessageTexts({
          userId,
          tenantId: owner.tenantId,
          conversationId,
          messageIds: [messageId],
        });
        const privateRow = privateRows.find((item) => item.messageId === messageId);
        if (!privateRow) throw new Error('VOICE_INPUT_PRIVATE_TEXT_UNAVAILABLE');
        return (await protection()).decode({ ...source, ...privateRow });
      }
      return (await protection()).decode(source);
    },
    async insert(userId, value) {
      const owned = await conversation(userId, value.conversationId);
      if (!owned) throw new Error('VOICE_INPUT_CONVERSATION_NOT_FOUND');
      const settings = await config();
      const codec = await protection();
      const encoded = codec.encode(value);
      const saved = await db.saveVoiceInputMessage(
        {
          userId,
          isTemporary: owned.isTemporary,
          expiredAt: owned.expiredAt,
          interfaceConfig: settings.interfaceConfig,
        },
        { ...encoded.message, sender: 'User', isUserSubmitted: true },
        encoded.privateText,
      );
      if (!saved) throw new Error('VOICE_INPUT_WRITE_FAILED');
      return codec.decode(row(saved));
    },
    async attach(userId, conversationId, messageIds) {
      const owned = await conversation(userId, conversationId);
      if (!owned) throw new Error('VOICE_INPUT_CONVERSATION_NOT_FOUND');
      const values = await db.getMessages({
        user: userId,
        conversationId,
        messageId: { $in: messageIds },
      });
      if (values.length !== messageIds.length || values.some((item) => !item._id))
        throw new Error('VOICE_INPUT_CHAIN_INCOMPLETE');
      const settings = await config();
      const saved = await db.saveConvo(
        {
          userId,
          isTemporary: owned.isTemporary,
          expiredAt: owned.expiredAt,
          interfaceConfig: settings.interfaceConfig,
        },
        { conversationId },
        {
          context: 'voice input source',
          noUpsert: true,
          appendMessageIds: values.map((item) => item._id),
        },
      );
      if (
        !saved ||
        !('conversationId' in saved) ||
        saved.conversationId !== conversationId ||
        saved.user !== userId ||
        !Array.isArray(saved.messages) ||
        values.some((item) => !saved.messages!.some((id) => String(id) === String(item._id)))
      )
        throw new Error('VOICE_INPUT_INDEX_FAILED');
    },
  };
}
