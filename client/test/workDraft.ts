import { ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';

/** External tool boundary fixture. Product code never imports this helper. */
export function workDraftMessage(target: object, fields: object, messageId = 'answer'): TMessage {
  return {
    messageId,
    conversationId: 'chat',
    parentMessageId: 'request',
    isCreatedByUser: false,
    text: '',
    content: [
      {
        type: ContentTypes.TOOL_CALL,
        tool_call: {
          name: 'leaf_prepare_work_update',
          output: JSON.stringify({
            success: true,
            reviewRequired: true,
            submitted: false,
            proposal: { target, fields },
          }),
        },
      },
    ],
  };
}
