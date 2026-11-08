type Identity = { conversationId: string | null; agent_id?: string | null };

/** Only a server-verified fixed conversation selects a Special Agent shortcut. */
export function selectedSpecialAgent(
  routeId: string | undefined,
  conversation: (Identity & { leafFixedAssistant?: boolean }) | null | undefined,
  masterAgentId: string | null | undefined,
  masterConversationId?: string | null,
): string | undefined {
  if (
    !routeId ||
    routeId === 'new' ||
    masterAgentId === undefined ||
    routeId === masterConversationId ||
    conversation?.conversationId !== routeId ||
    conversation.leafFixedAssistant !== true ||
    !conversation.agent_id ||
    conversation.agent_id === masterAgentId
  )
    return undefined;
  return conversation.agent_id;
}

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
