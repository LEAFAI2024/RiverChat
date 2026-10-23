import { ContentTypes, type TMessage } from 'librechat-data-provider';
import { getToolMeta } from '../Messages/Content/outcome';

export type AssistantStatus = 'idle' | 'ready' | 'working' | 'tools';

type GetAssistantStatusOptions = {
  draft?: string;
  isComposerFocused: boolean;
  isSubmitting: boolean;
  messages?: TMessage[] | null;
};

/** The most recent turn is the only source of live tool activity. */
export function hasActiveToolCall(messages?: TMessage[] | null): boolean {
  const latest = messages?.at(-1);
  if (!latest || latest.isCreatedByUser) {
    return false;
  }

  return (
    latest.content?.some((part) => {
      if (part?.type !== ContentTypes.TOOL_CALL) {
        return false;
      }
      const tool = getToolMeta(part);
      return tool != null && !tool.hasOutput;
    }) ?? false
  );
}

/** Maps observable chat state to the compact assistant presence label. */
export function getAssistantStatus({
  draft,
  isComposerFocused,
  isSubmitting,
  messages,
}: GetAssistantStatusOptions): AssistantStatus {
  if (isSubmitting) {
    return hasActiveToolCall(messages) ? 'tools' : 'working';
  }
  if (isComposerFocused || (draft?.trim().length ?? 0) > 0) {
    return 'ready';
  }
  return 'idle';
}
