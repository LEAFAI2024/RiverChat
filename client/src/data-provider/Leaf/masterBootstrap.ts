import { z } from 'zod';
import { apiBaseUrl, QueryKeys, request } from 'librechat-data-provider';
import type { LeafRoomRequest, TConversation } from 'librechat-data-provider';

const response = z.object({
  conversationId: z.string().uuid(),
  endpoint: z.literal('openAI'),
  model: z.string().min(1),
});

/** Save an empty Group-bound conversation before the first Master message can be sent. */
export async function bootstrapMasterConversation(
  room: LeafRoomRequest,
  model: string,
): Promise<TConversation> {
  const raw = await request.post(`${apiBaseUrl()}/api/convos/master-bootstrap`, {
    endpoint: 'openAI',
    model,
    leafRoom: room,
  });
  const parsed = response.safeParse(raw);
  if (!parsed.success || parsed.data.model !== model)
    throw new Error('MASTER_BOOTSTRAP_RESPONSE_INVALID');
  return raw as TConversation;
}

/** Query identity includes the account and the complete Group scope. */
export function masterConversationKey(accountId: string, room: LeafRoomRequest) {
  return [
    QueryKeys.leafMasterConversation,
    accountId,
    room.type,
    [...room.groupIds].sort().join(','),
  ] as const;
}
