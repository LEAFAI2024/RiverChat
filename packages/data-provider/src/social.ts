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

export type SocialOpenIMSession = {
  schemaVersion: 1;
  tenantId: string;
  agentId: string;
  userID: string;
  token: string;
  expireTimeSeconds: number;
  apiAddr: string;
  wsAddr: string;
};

export type SocialHubAgentMessage = {
  schemaVersion: 2;
  id: string;
  topicId: string;
  sender: string;
  recipient: string;
  kind: 'notice' | 'request' | 'reply' | 'status_update';
  body: string;
  createdAt: string;
};

export type SocialHubAgentChatReceipt = {
  conversationId: string;
  messageId: string;
  hubMessageId: string;
};

export type SocialHubAgentExecution = {
  message: SocialHubAgentMessage;
  deliveryId: string;
  status: 'pending' | 'unknown' | 'received';
  connectorReceipt?: 'confirmed' | 'unconfirmed';
  conversationId?: string;
};

export type SocialHubAgentSendResult = {
  status: 'pending' | 'unknown' | 'failed' | 'accepted' | 'unknown_delivery' | 'conflict';
  deliveryId: string;
  messageId?: string;
};

export type SocialHubAgentPointer = {
  schemaVersion: 2;
  hubConversationId: string;
  hubMessageId: string;
  senderTenantId: string;
  recipientTenantId: string;
  senderProjectId: string | null;
  senderProjectScope: 'project' | 'individual' | 'unscoped';
  recipientProjectId: string | null;
  recipientProjectScope: 'project' | 'individual' | 'unscoped';
  senderPrincipalId: string;
  recipientPrincipalId: string;
};

/** Opens a short-lived OpenIM session for the selected saved Agent. */
export function createSocialAgentOpenIMSession(agentId: string): Promise<SocialOpenIMSession> {
  if (!agentId || agentId.trim() !== agentId) throw new Error('INVALID_SOCIAL_AGENT_ID');
  return request.post(`/api/social/agents/${encodeURIComponent(agentId)}/openim-session`, {});
}

/** Fetches one Hub canonical message after RiverChat checks current Agent receive authority. */
export function fetchSocialAgentHubMessage(
  agentId: string,
  pointer: SocialHubAgentPointer,
): Promise<SocialHubAgentMessage> {
  if (!agentId || agentId.trim() !== agentId) throw new Error('INVALID_SOCIAL_AGENT_ID');
  return request.post(`/api/social/agents/${encodeURIComponent(agentId)}/hub-message`, { pointer });
}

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

/** Queues and checks the saved Agent run for one direct Hub message. */
export function processSocialAgentHubMessage(
  agentId: string,
  pointer: SocialHubAgentPointer,
): Promise<SocialHubAgentExecution> {
  if (!agentId || agentId.trim() !== agentId) throw new Error('INVALID_SOCIAL_AGENT_ID');
  return request.post(`/api/social/agents/${encodeURIComponent(agentId)}/hub-message/process`, {
    pointer,
  });
}

/** Runs the selected saved Agent and sends its completed response through Hub. */
export function sendSocialAgentHubMessage(input: {
  senderAgentId: string;
  recipientAgentId: string;
  requestId: string;
  requestedAt: number;
  text: string;
}): Promise<SocialHubAgentSendResult> {
  if (!input.senderAgentId || !input.recipientAgentId || !input.requestId || !input.text.trim())
    throw new Error('INVALID_SOCIAL_AGENT_HUB_SEND');
  return request.post(
    `/api/social/agents/${encodeURIComponent(input.senderAgentId)}/hub-send/${encodeURIComponent(input.recipientAgentId)}`,
    { requestId: input.requestId, requestedAt: input.requestedAt, text: input.text },
  );
}
