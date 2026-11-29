import { z } from 'zod';
import { apiBaseUrl, QueryKeys, request } from 'librechat-data-provider';
import type { LeafRoomRequest, TConversation } from 'librechat-data-provider';

const response = z
  .object({
    conversationId: z.string().uuid(),
    endpoint: z.enum(['openAI', 'agents']),
    model: z.string().min(1),
    agent_id: z.string().min(1).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.endpoint === 'agents' && !value.agent_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['agent_id'],
        message: 'Required for Agent chats',
      });
    }
    if (value.endpoint === 'openAI' && value.agent_id !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['agent_id'],
        message: 'Unexpected for model chats',
      });
    }
  });

/** The server resolves the enforced model and Master identity; the client supplies only scope. */
export async function bootstrapMasterConversation(room: LeafRoomRequest): Promise<TConversation> {
  const raw = await request.post(`${apiBaseUrl()}/api/convos/master-bootstrap`, {
    leafRoom: room,
  });
  const parsed = response.safeParse(raw);
  if (!parsed.success) throw new Error('MASTER_BOOTSTRAP_RESPONSE_INVALID');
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
