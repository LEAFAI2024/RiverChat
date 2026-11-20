/** Prevents the active conversation's seen observer from undoing a manual unread action.
 *  The suppression lasts only while that conversation remains mounted; leaving and returning
 *  is an intentional revisit and lets the normal seen behavior resume. */
const suppressedConversationIds = new Set<string>();

export const suppressConversationSeen = (conversationId: string): void => {
  suppressedConversationIds.add(conversationId);
};

export const isConversationSeenSuppressed = (conversationId: string): boolean =>
  suppressedConversationIds.has(conversationId);

export const clearConversationSeenSuppression = (conversationId: string | undefined): void => {
  if (conversationId) {
    suppressedConversationIds.delete(conversationId);
  }
};
