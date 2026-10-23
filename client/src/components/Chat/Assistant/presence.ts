import { ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import { getToolMeta } from '../Messages/Content/outcome';

export type AssistantStatus = 'idle' | 'ready' | 'working' | 'tools';

type GetAssistantStatusOptions = {
  draft?: string;
  isComposerFocused: boolean;
  isSubmitting: boolean;
  latestMessage?: TMessage | null;
};

/** Only the selected branch tail can describe the current turn's live tool activity. */
export function hasActiveToolCall(latest?: TMessage | null): boolean {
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
  latestMessage,
}: GetAssistantStatusOptions): AssistantStatus {
  if (isSubmitting) {
    return hasActiveToolCall(latestMessage) ? 'tools' : 'working';
  }
  if (isComposerFocused || (draft?.trim().length ?? 0) > 0) {
    return 'ready';
  }
  return 'idle';
}
