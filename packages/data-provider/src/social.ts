import request from './request';

export function getSocialMasterRecipients(
  conversationId: string,
): Promise<{ agents: Array<{ agentId: string }> }> {
  return request.get(`/api/social/master/${encodeURIComponent(conversationId)}/recipients`);
}

export function sendSocialMasterTurn(input: {
  conversationId: string;
  responseMessageId: string;
  recipientAgentId: string;
}): Promise<{ status: 'accepted'; messageId: string } | { status: 'unknown_delivery' }> {
  return request.post(
    `/api/social/master/${encodeURIComponent(input.conversationId)}/send/${encodeURIComponent(input.recipientAgentId)}`,
    { responseMessageId: input.responseMessageId },
  );
}

export type SocialHubAgentChatReceipt = {
  conversationId: string;
  messageId: string;
  hubMessageId: string;
};

/** Fetches one Hub message as the saved Agent and stores its original text in an Agent chat. */
export function openSocialAgentHubMessage(
  agentId: string,
  hubMessageId: string,
): Promise<SocialHubAgentChatReceipt> {
  if (
    !agentId ||
    agentId.trim() !== agentId ||
    !hubMessageId ||
    hubMessageId.trim() !== hubMessageId
  )
    throw new Error('INVALID_SOCIAL_AGENT_HUB_MESSAGE');
  return request.post(`/api/social/agents/${encodeURIComponent(agentId)}/hub-message/open`, {
    pointer: hubMessageId,
  });
}
