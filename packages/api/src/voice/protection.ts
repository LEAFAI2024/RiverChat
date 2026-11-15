import type { FiltersConfig, MessageFilterPiiConfig } from 'librechat-data-provider';
import type { MessageMethods } from '@librechat/data-schemas';
import type { VoiceInputRow } from './input';
import { createPrivateTextCipher } from '../protection/private/crypto';
import { privateTextBinding } from '../protection/private/submission';
import { createPiiTextTransformer } from '../protection/transform';
import { inspectContent } from '../protection/runtime';

type StoredSource = VoiceInputRow & { privateText?: string; privacyRevision?: string };
type PrivateTextWrite = NonNullable<Parameters<MessageMethods['saveVoiceInputMessage']>[2]>;
interface VoiceInputProtection {
  encode(row: VoiceInputRow): {
    message: VoiceInputRow & { tenantId: string };
    privateText?: PrivateTextWrite;
  };
  decode(row: StoredSource): VoiceInputRow;
}

/** Reuses platform PII rules and the existing owner-text credential key and binding. */
export function createVoiceInputProtection(options: {
  userId: string;
  tenantId: string;
  filters?: FiltersConfig;
  legacyPii?: MessageFilterPiiConfig;
  getKey(): string;
}): VoiceInputProtection {
  return {
    encode(row) {
      const fragment = {
        id: 'chat.text',
        path: '/text',
        text: row.text,
        source: 'message',
        field: 'text',
        format: 'plain',
        treatment: 'replaceable',
        provenance: 'user',
      } as const;
      const rule = options.filters?.messages?.pii;
      if (
        inspectContent(
          [fragment],
          rule?.action === 'redact' ? { legacyPii: options.legacyPii } : options,
        )
      )
        throw new Error('VOICE_INPUT_CONTENT_DENIED');
      const message = { ...row, tenantId: options.tenantId };
      if (rule?.action !== 'redact') return { message };
      const result = createPiiTextTransformer(rule).createSession().transform(fragment);
      if (!result.replacements) return { message };
      const cipher = createPrivateTextCipher(options.getKey());
      const revision = cipher.revision([options.userId, options.tenantId, row.messageId, row.text]);
      message.text = result.content.replace(
        /\[(EMAIL|PHONE|NAME|CREDENTIAL|CUSTOM)_(\d+)\]/g,
        (marker, category: string, index: string) =>
          row.text.includes(marker) ? marker : `[${category}_${index}_${revision}]`,
      );
      const envelope = cipher.seal(
        row.text,
        privateTextBinding(options.userId, options.tenantId, {
          ...message,
          privacyRevision: revision,
        }),
      );
      return { message, privateText: { envelope, revision } };
    },
    decode(row) {
      if (row.privacyRevision && !row.privateText)
        throw new Error('VOICE_INPUT_PRIVATE_TEXT_UNAVAILABLE');
      const text = row.privateText
        ? createPrivateTextCipher(options.getKey()).open(
            row.privateText,
            privateTextBinding(options.userId, options.tenantId, row),
          )
        : row.text;
      return {
        messageId: row.messageId,
        parentMessageId: row.parentMessageId,
        conversationId: row.conversationId,
        isCreatedByUser: row.isCreatedByUser,
        text,
      };
    },
  };
}
