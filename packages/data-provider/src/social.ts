import request from './request';

export type SocialRoomSummary = {
  roomId: string;
  openIMGroupId?: string;
  createdBy: string;
  state: 'provisioning' | 'active' | 'disabled';
  title?: string;
  groupId?: string;
};

export type SocialRoomsResponse = {
  rooms: SocialRoomSummary[];
  unavailableRoomCount?: number;
};

export type SocialIMSession = {
  principalId: string;
  hubAddress: string;
  userID: string;
  token: string;
  expiresInSeconds: number;
  apiAddr: string;
  wsAddr: string;
  /** Server-configured upper bound for OpenIM WebSocket readiness. */
  connectionReadyTimeoutMs?: number;
};

export type CreateSocialRoomInput = {
  idempotencyKey: string;
  title: string;
  scopeKind: 'leaf_group';
  groupId: string;
};

export type CreateSocialRoomResponse = {
  roomId: string;
  title: string;
  openIMGroupId: string;
  createdBy: string;
  state: 'active';
  status: 'created' | 'existing';
};

export type InviteSocialRoomMembersResponse = {
  status: 'complete' | 'pending';
  invitedUserIds: string[];
  alreadyMemberUserIds: string[];
  pendingUserIds: string[];
};

export type SocialRoomInvitee = {
  userId: string;
  displayName: string;
  email?: string;
};

export type SocialRoomInviteesPage = {
  items: SocialRoomInvitee[];
  coverage: 'complete' | 'partial';
  hasMore: boolean;
  nextCursor: string | null;
};

export function listSocialRooms(): Promise<SocialRoomsResponse> {
  return request.get('/api/social/rooms');
}

export function getSocialIMSession(): Promise<SocialIMSession> {
  return request.post('/api/social/im/session');
}

export function createSocialRoom(input: CreateSocialRoomInput): Promise<CreateSocialRoomResponse> {
  return request.post('/api/social/rooms', input);
}

export function inviteSocialRoomMembers(
  roomId: string,
  userIds: string[],
): Promise<InviteSocialRoomMembersResponse> {
  return request.post(`/api/social/rooms/${encodeURIComponent(roomId)}/members`, { userIds });
}

export function searchSocialRoomInvitees(input: {
  groupId: string;
  search: string;
  cursor?: string;
}): Promise<SocialRoomInviteesPage> {
  const params = new URLSearchParams();
  if (input.search) params.set('search', input.search);
  if (input.cursor) params.set('cursor', input.cursor);
  const query = params.toString();
  return request.get(
    `/api/auth/leaf/contacts/groups/${encodeURIComponent(input.groupId)}/invitees${query ? `?${query}` : ''}`,
  );
}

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
