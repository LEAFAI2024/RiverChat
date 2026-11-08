type Identity = { conversationId: string | null; agent_id?: string | null };

/** Missing identity is a pending/failed read, not evidence that the user selected Master. */
export async function resolveAssistantScopeTarget(
  conversationId: string | undefined,
  masterId: string | null | undefined,
  cached: Identity | null | undefined,
  load: () => Promise<Identity | null | undefined>,
): Promise<string | null> {
  if (!conversationId || conversationId === 'new' || conversationId === masterId) return null;
  const conversation = cached ?? (await load());
  if (!conversation || conversation.conversationId !== conversationId)
    throw new Error('ASSISTANT_CONVERSATION_IDENTITY_UNAVAILABLE');
  return conversation.agent_id ?? null;
}
