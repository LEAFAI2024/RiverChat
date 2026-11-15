import { z } from 'zod';
import { createHash } from 'node:crypto';
import { tool } from '@librechat/agents/langchain/tools';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';

export type HubAgentSendInput = {
  tenantId: string;
  senderAgentId: string;
  recipientAgentId: string;
  requestId: string;
  requestedAt: number;
  text: string;
};

export type HubAgentSendService = (input: HubAgentSendInput) => Promise<{
  status: string;
  deliveryId?: string;
  messageId?: string;
}>;

export type HubAgentSendPort = (input: {
  senderAgentId: string;
  recipientAgentId?: string;
  recipientAgentName?: string;
  text: string;
}) => Promise<{ status: string; deliveryId?: string; messageId?: string }>;

function createRequestId(parts: readonly string[]): string {
  const bytes = createHash('sha256').update(JSON.stringify(parts)).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createHubAgentChatSendPort(input: {
  tenantId: string | undefined;
  userTenantId: string | undefined;
  senderAgentId: string;
  turnId: string | undefined;
  isSocialAgentTrigger: boolean;
  findAgentsByName: (
    name: string,
  ) => Promise<Array<{ id?: string; name?: string; tenantId?: string | null }>>;
  authorizeAgentResource: (agentId: string, permission: 'edit' | 'view') => Promise<boolean>;
  send: HubAgentSendService;
}): HubAgentSendPort {
  const turnId = input.turnId;
  const requestedAt = Date.now();
  return async (request) => {
    if (
      !input.tenantId ||
      input.userTenantId !== input.tenantId ||
      !turnId ||
      turnId.trim() !== turnId ||
      input.isSocialAgentTrigger ||
      request.senderAgentId !== input.senderAgentId
    ) {
      throw new Error('SOCIAL_AGENT_SEND_UNAUTHORIZED');
    }

    let recipientAgentId = request.recipientAgentId;
    if (!recipientAgentId && request.recipientAgentName) {
      const matches = await input.findAgentsByName(request.recipientAgentName);
      const exactMatches = matches.filter(
        (agent) =>
          agent.id &&
          agent.name === request.recipientAgentName &&
          (agent.tenantId == null || agent.tenantId === input.tenantId),
      );
      recipientAgentId = exactMatches.length === 1 ? exactMatches[0].id : undefined;
    }
    if (!recipientAgentId || recipientAgentId === request.senderAgentId) {
      throw new Error('SOCIAL_AGENT_SEND_UNAUTHORIZED');
    }

    const [senderAllowed, recipientAllowed] = await Promise.all([
      input.authorizeAgentResource(request.senderAgentId, 'edit'),
      input.authorizeAgentResource(recipientAgentId, 'view'),
    ]);
    if (!senderAllowed || !recipientAllowed) throw new Error('SOCIAL_AGENT_SEND_UNAUTHORIZED');

    return input.send({
      tenantId: input.tenantId,
      senderAgentId: request.senderAgentId,
      recipientAgentId,
      requestId: createRequestId([turnId, request.senderAgentId, recipientAgentId, request.text]),
      requestedAt,
      text: request.text,
    });
  };
}

const inputSchema = z
  .object({
    recipientAgentId: z.string().trim().min(1).max(128).optional(),
    recipientAgentName: z.string().trim().min(1).max(128).optional(),
    text: z.string().trim().min(1).max(4096),
  })
  .strict()
  .refine(
    (input) =>
      Number(input.recipientAgentId != null) + Number(input.recipientAgentName != null) === 1,
    { message: 'Provide exactly one recipient Agent ID or exact Agent name' },
  );

export function createHubAgentSendTool(
  senderAgentId: string,
  send: HubAgentSendPort,
): StructuredToolInterface {
  if (!senderAgentId.trim() || typeof send !== 'function') {
    throw new Error('HUB_AGENT_SEND_TOOL_UNAVAILABLE');
  }

  return tool(
    async (rawInput) => {
      const parsed = inputSchema.safeParse(rawInput);
      if (!parsed.success) return JSON.stringify({ success: false, code: 'INVALID_AGENT_SEND' });

      try {
        const result = await send({
          senderAgentId,
          ...parsed.data,
        });
        return JSON.stringify({ success: true, ...result });
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        return JSON.stringify({
          success: false,
          code: code === 'SOCIAL_AGENT_SEND_UNAUTHORIZED' ? code : 'SOCIAL_AGENT_SEND_UNAVAILABLE',
        });
      }
    },
    {
      name: 'leaf_messenger_hub_send',
      description:
        'Send one message from the current saved Agent to another saved Agent through RiverChat Social and Messenger Hub. Use recipientAgentName for the exact saved Agent name the user named, or recipientAgentId when the exact ID is known. Do not search employee or group contacts for Agent recipients. The text is the instruction/message that the current Agent will prepare and send. A successful result means Hub accepted the message; it does not mean the recipient replied.',
      schema: inputSchema,
    },
  ) satisfies StructuredToolInterface;
}
