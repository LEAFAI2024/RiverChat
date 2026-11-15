import { z } from 'zod';
import { apiBaseUrl, request as http } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import type { TurnRequest } from '../../../vendor/voice/text-bridge/leaf-voice';
import type { TAskProps, TOptions } from '~/common';
import { isVoiceInputContext } from '../../../vendor/voice/text-bridge/input';

const identity = z
  .object({
    messageId: z.string().uuid(),
    parentMessageId: z.string().uuid(),
    source_items: z
      .array(
        z
          .object({
            item_id: z.string(),
            messageId: z.string().uuid(),
            parentMessageId: z.string().uuid(),
          })
          .strict(),
      )
      .min(1)
      .max(16),
  })
  .strict();

/** Session-local provenance; persistence is performed by the authenticated server. */
export type VoiceInputSubmission = Pick<TAskProps, 'overrideUserMessageId' | 'parentMessageId'> &
  Pick<TOptions, 'overrideMessages'>;
export function createVoiceInput(
  getParent: () => string,
  timeoutMs: number,
  getMessages?: () => TMessage[] | undefined,
) {
  const sources = new Map<string, string>();
  const accepted = new Map<string, TurnRequest>();
  return {
    accept(value: TurnRequest) {
      accepted.set(value.request_id, value);
    },
    finish(requestId: string) {
      accepted.delete(requestId);
    },
    async prepare(value: TurnRequest, signal: AbortSignal): Promise<VoiceInputSubmission> {
      const context = value.input_context;
      if (!context) return {};
      if (!isVoiceInputContext(context, value.text)) throw new Error('VOICE_INPUT_CONTEXT_INVALID');
      if (context.revision_of_request_id) {
        const previous = accepted.get(context.revision_of_request_id);
        const items = previous?.input_context?.items;
        if (
          !previous ||
          previous.voice_session_id !== value.voice_session_id ||
          !items ||
          items.length >= context.items.length ||
          items.some(
            (item, i) =>
              item.item_id !== context.items[i].item_id || item.text !== context.items[i].text,
          )
        )
          throw new Error('VOICE_INPUT_REVISION_INVALID');
      }
      for (const item of context.items) {
        const before = sources.get(item.item_id);
        if (before !== undefined && before !== item.text)
          throw new Error('VOICE_INPUT_SOURCE_CONFLICT');
      }
      const result = await http.post(
        `${apiBaseUrl()}/api/auth/leaf/voice/admission/${encodeURIComponent(value.voice_session_id)}/input`,
        {
          conversation_id: value.platform_context_ref,
          parent_message_id: getParent(),
          text: value.text,
          input_context: context,
        },
        { signal, timeout: timeoutMs },
      );
      const saved = identity.parse(result);
      if (
        saved.source_items.length !== context.items.length ||
        saved.source_items.some(
          (item, i) =>
            item.item_id !== context.items[i].item_id ||
            (i > 0 && item.parentMessageId !== saved.source_items[i - 1].messageId),
        ) ||
        saved.source_items.at(-1)?.messageId !== saved.messageId ||
        saved.source_items.at(-1)?.parentMessageId !== saved.parentMessageId
      )
        throw new Error('VOICE_INPUT_PERSISTED_CHAIN_INVALID');
      const cached = getMessages?.();
      if (getMessages && !cached) throw new Error('VOICE_INPUT_HISTORY_UNAVAILABLE');
      const prefix: TMessage[] = saved.source_items.slice(0, -1).map((item, i) => ({
        messageId: item.messageId,
        parentMessageId: item.parentMessageId,
        conversationId: value.platform_context_ref,
        sender: 'User',
        isCreatedByUser: true,
        text: context.items[i].text,
      }));
      const prefixIds = new Set(prefix.map((item) => item.messageId));
      const overrideMessages = cached
        ? [
            ...cached.filter(
              (item) => !prefixIds.has(item.messageId) && item.messageId !== saved.messageId,
            ),
            ...prefix,
          ]
        : undefined;
      for (const item of context.items) sources.set(item.item_id, item.text);
      return {
        overrideUserMessageId: saved.messageId,
        parentMessageId: saved.parentMessageId,
        ...(overrideMessages ? { overrideMessages } : {}),
      };
    },
  };
}
