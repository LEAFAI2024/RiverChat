import { v5 } from 'uuid';
import { Constants } from 'librechat-data-provider';
import type { VoiceInputContext } from '../../../../vendor/voice/text-bridge/input';
import { isVoiceInputContext } from '../../../../vendor/voice/text-bridge/input';
import { FoundationError } from '../leaf/foundation/types';

export interface VoiceInputRow {
  messageId: string;
  parentMessageId: string;
  conversationId: string;
  text: string;
  isCreatedByUser: boolean;
}

export interface VoiceInputRepository {
  read(
    userId: string,
    conversationId: string,
    messageId: string,
  ): Promise<
    | (Pick<VoiceInputRow, 'messageId' | 'conversationId'> &
        Partial<Omit<VoiceInputRow, 'messageId' | 'conversationId'>>)
    | null
  >;
  /** Insert-only: never overwrite an existing source identity or text. */
  insert(userId: string, row: VoiceInputRow): Promise<VoiceInputRow>;
  /** Idempotently attach the entire verified chain to the conversation. */
  attach(userId: string, conversationId: string, messageIds: string[]): Promise<void>;
}

/** Stable platform identity scoped to the authenticated owner, session and SDK item. */
export function voiceInputMessageId(userId: string, sessionId: string, itemId: string): string {
  return v5(JSON.stringify(['riverchat-voice-input-v1', userId, sessionId, itemId]), v5.URL);
}

/**
 * Staged, retryable persistence, not a transaction: dispatch is allowed only after
 * every insert has been verified and the conversation index has been updated.
 */
export async function preserveVoiceInput(
  repository: VoiceInputRepository,
  input: {
    userId: string;
    sessionId: string;
    conversationId: string;
    parentMessageId: string;
    text: string;
    context: VoiceInputContext;
  },
): Promise<{
  messageId: string;
  parentMessageId: string;
  source_items: Array<{ item_id: string; messageId: string; parentMessageId: string }>;
}> {
  if (!isVoiceInputContext(input.context, input.text))
    throw new FoundationError('VOICE_INPUT_CONTEXT_INVALID');
  const ids = input.context.items.map((item) =>
    voiceInputMessageId(input.userId, input.sessionId, item.item_id),
  );
  const first = await repository.read(input.userId, input.conversationId, ids[0]);
  if (first && (first.isCreatedByUser !== true || typeof first.parentMessageId !== 'string'))
    throw new FoundationError('VOICE_INPUT_SOURCE_CONFLICT');
  let parent = first?.parentMessageId ?? input.parentMessageId;
  if (ids.includes(parent)) throw new FoundationError('VOICE_INPUT_PARENT_INVALID');
  if (parent !== Constants.NO_PARENT) {
    const anchor = await repository.read(input.userId, input.conversationId, parent);
    if (!anchor || anchor.conversationId !== input.conversationId)
      throw new FoundationError('VOICE_INPUT_PARENT_INVALID');
  }
  let selectedParent = parent;
  const sourceItems: Array<{ item_id: string; messageId: string; parentMessageId: string }> = [];
  for (let i = 0; i < ids.length; i++) {
    const expected: VoiceInputRow = {
      messageId: ids[i],
      parentMessageId: parent,
      conversationId: input.conversationId,
      text: input.context.items[i].text,
      isCreatedByUser: true,
    };
    const saved = await repository.insert(input.userId, expected);
    if (
      saved.messageId !== expected.messageId ||
      saved.parentMessageId !== expected.parentMessageId ||
      saved.conversationId !== expected.conversationId ||
      saved.text !== expected.text ||
      saved.isCreatedByUser !== true
    )
      throw new FoundationError('VOICE_INPUT_SOURCE_CONFLICT');
    sourceItems.push({
      item_id: input.context.items[i].item_id,
      messageId: saved.messageId,
      parentMessageId: parent,
    });
    selectedParent = parent;
    parent = saved.messageId;
  }
  await repository.attach(input.userId, input.conversationId, ids);
  return {
    messageId: ids[ids.length - 1],
    parentMessageId: selectedParent,
    source_items: sourceItems,
  };
}
