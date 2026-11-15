import { atomFamily } from 'jotai/utils';
import { atom, useAtomValue } from 'jotai';
import { Constants } from 'librechat-data-provider';
import type { Agents } from 'librechat-data-provider';
import { isPrivateEmailSendBatch } from './email';
import { isWhatsAppBatch } from './whatsapp';

/**
 * The server-owned pending action for one conversation.
 *
 * Kept outside message rendering so the composer and timeline can project the
 * same action without making mounted cards the source of truth. This state is
 * memory-only: reload hydration comes from the stream status endpoint.
 */
export const pendingApprovalActionFamily = atomFamily((_conversationId: string) =>
  atom<Agents.PendingAction | null>(null),
);

/** Whether the composer's review panel is expanded for one conversation. */
export const approvalPanelOpenFamily = atomFamily((_conversationId: string) => atom(false));

/** A view opened by the user must never carry over to a newly generated WA action. */
export const whatsappReviewActionFamily = atomFamily((_conversationId: string) =>
  atom<string | null>(null),
);

/** Hide an unavailable reminder only; never changes a server action or its audit history. */
export const whatsappDismissedReviewFamily = atomFamily((_conversationId: string) =>
  atom<string | null>(null),
);

export const emailReviewActionFamily = atomFamily((_conversationId: string) =>
  atom<string | null>(null),
);

/**
 * True while the composer's review panel is open on this tool-approval action.
 * The panel then owns the decisions and the batch submit, and it overlays the
 * tail of the thread where the live approval card sits, so the thread card
 * steps back to a record of the request until the panel is collapsed.
 * Without a conversation there is no composer, so nothing is presented there.
 */
export function useComposerPresentsApproval(
  conversationId: string | null | undefined,
  actionId: string,
): boolean {
  const key = conversationId ?? Constants.NEW_CONVO;
  const pendingAction = useAtomValue(pendingApprovalActionFamily(key));
  const open = useAtomValue(approvalPanelOpenFamily(key));
  const openedWhatsAppAction = useAtomValue(whatsappReviewActionFamily(key));
  const openedEmailAction = useAtomValue(emailReviewActionFamily(key));
  const isWhatsApp =
    pendingAction?.payload.type === 'tool_approval' &&
    isWhatsAppBatch(pendingAction.payload.action_requests);
  const isEmail =
    pendingAction?.payload.type === 'tool_approval' &&
    isPrivateEmailSendBatch(pendingAction.payload.action_requests);
  return (
    conversationId != null &&
    open &&
    pendingAction?.actionId === actionId &&
    (!isWhatsApp || openedWhatsAppAction === actionId) &&
    (!isEmail || openedEmailAction === actionId) &&
    pendingAction.payload.type === 'tool_approval'
  );
}
