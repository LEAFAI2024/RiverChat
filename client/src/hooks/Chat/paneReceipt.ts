import type { ChatEvent, TMessage } from 'librechat-data-provider';
import { verifyPaneTurn } from './verifyPaneTurn';

/** Correlates one admitted pane request with its created and final server frames. */
export function createPaneReceipt({
  conversationId,
  userMessageId,
  isCurrent,
  onConfirmed,
  onFailure,
  verify = verifyPaneTurn,
}: {
  conversationId: string;
  userMessageId: string;
  isCurrent: () => boolean;
  onConfirmed: (response: TMessage) => void;
  onFailure: () => void;
  verify?: typeof verifyPaneTurn;
}): (event: ChatEvent) => void {
  let created = false;
  let finished = false;
  return (event) => {
    if (finished || !isCurrent()) return;
    if (event.type === 'created') {
      created =
        event.data.message.conversationId === conversationId &&
        event.data.message.messageId === userMessageId;
      return;
    }
    if (event.type === 'sync') {
      created ||=
        event.data.conversationId === conversationId &&
        event.data.requestMessage?.messageId === userMessageId;
      return;
    }
    if (event.type !== 'final' || !created) return;
    const response = event.data.responseMessage;
    if (
      event.data.conversation?.conversationId !== conversationId ||
      !response?.messageId ||
      response.parentMessageId !== userMessageId
    )
      return;
    finished = true;
    if (
      event.data.aborted ||
      event.data.error ||
      event.data.reconcile ||
      (event.data.terminalStatus != null && event.data.terminalStatus !== 'complete') ||
      response.unfinished ||
      response.error
    ) {
      onFailure();
      return;
    }
    void verify({
      conversationId,
      userMessageId,
      responseMessageId: response.messageId,
      terminal: { conversationId, responseMessageId: response.messageId, outcome: 'completed' },
      isCurrent,
    }).then(
      (result) => {
        if (!isCurrent()) return;
        if (result) onConfirmed(result.responseMessage);
        else onFailure();
      },
      () => {
        if (isCurrent()) onFailure();
      },
    );
  };
}
