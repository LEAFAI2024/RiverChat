import { z } from 'zod';
import { createHash } from 'node:crypto';
import { tool } from '@librechat/agents/langchain/tools';
import { isEphemeralAgentId } from 'librechat-data-provider';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';

export type HubAgentChatBinding = {
  userId: string;
  conversationId: string;
  sessionHash: string;
  sourceConversationId: string;
};

export type HubAgentSendInput = {
  tenantId: string;
  senderAgentId: string;
  recipientAgentId: string;
  requestId: string;
  requestedAt: number;
  text: string;
  chatBinding?: HubAgentChatBinding;
};

export type HubAgentSendService = (input: HubAgentSendInput) => Promise<{
  status: string;
  deliveryId?: string;
  messageId?: string;
}>;

export type HubAgentSendPort = (input: {
  senderAgentId: string;
  toolCallId: string;
  recipientAgentId?: string;
  recipientAgentName?: string;
  text: string;
}) => Promise<{ status: string; deliveryId?: string; messageId?: string }>;

/** Resolve a saved Agent identity from server-validated request state only. */
export function resolveHubAgentSenderId(input: {
  provider: string | undefined;
  isMasterConversation: boolean;
  masterAgentId: unknown;
}): string | undefined {
  if (input.provider !== 'leaf') return undefined;

  const savedAgentId = (value: unknown): string | undefined =>
    typeof value === 'string' &&
    value.trim() === value &&
    value.length > 0 &&
    !isEphemeralAgentId(value)
      ? value
      : undefined;

  if (!input.isMasterConversation) return undefined;
  return savedAgentId(input.masterAgentId);
}

function createRequestId(parts: readonly string[]): string {
  const bytes = createHash('sha256').update(JSON.stringify(parts)).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createHubAgentChatSendPort(input: {
  tenantId: string | undefined;
  senderAgentId: string;
  turnId: string | undefined;
  isSocialAgentTrigger: boolean;
  findAgentsById: (
    id: string,
  ) => Promise<Array<{ id?: string; name?: string; tenantId?: string | null }>>;
  findAgentsByName: (
    name: string,
  ) => Promise<Array<{ id?: string; name?: string; tenantId?: string | null }>>;
  authorizeAgentResource: (agentId: string, permission: 'view') => Promise<boolean>;
  resolveChatBinding?: (recipientAgentId: string) => Promise<HubAgentChatBinding | null>;
  send: HubAgentSendService;
}): HubAgentSendPort {
  const turnId = input.turnId;
  const requestedAt = Date.now();
  return async (request) => {
    if (
      !input.tenantId ||
      !turnId ||
      turnId.trim() !== turnId ||
      input.isSocialAgentTrigger ||
      request.senderAgentId !== input.senderAgentId ||
      typeof request.toolCallId !== 'string' ||
      !request.toolCallId ||
      request.toolCallId.trim() !== request.toolCallId
    ) {
      throw new Error('SOCIAL_AGENT_SEND_UNAUTHORIZED');
    }

    const [senders, recipients] = await Promise.all([
      input.findAgentsById(request.senderAgentId),
      request.recipientAgentId
        ? input.findAgentsById(request.recipientAgentId)
        : input.findAgentsByName(request.recipientAgentName ?? ''),
    ]);
    const sender = senders.filter(
      (agent) => agent.id === request.senderAgentId && agent.tenantId === input.tenantId,
    );
    const recipientMatches = recipients.filter(
      (agent) =>
        agent.id &&
        agent.tenantId === input.tenantId &&
        (request.recipientAgentId
          ? agent.id === request.recipientAgentId
          : agent.name === request.recipientAgentName),
    );
    const recipientAgentId = recipientMatches.length === 1 ? recipientMatches[0].id : undefined;
    if (sender.length !== 1 || !recipientAgentId || recipientAgentId === request.senderAgentId) {
      throw new Error('SOCIAL_AGENT_SEND_UNAUTHORIZED');
    }

    const [senderAllowed, recipientAllowed] = await Promise.all([
      input.authorizeAgentResource(request.senderAgentId, 'view'),
      input.authorizeAgentResource(recipientAgentId, 'view'),
    ]);
    if (!senderAllowed || !recipientAllowed) throw new Error('SOCIAL_AGENT_SEND_UNAUTHORIZED');

    const chatBinding = input.resolveChatBinding
      ? await input.resolveChatBinding(recipientAgentId)
      : undefined;
    if (input.resolveChatBinding && !chatBinding) throw new Error('SOCIAL_AGENT_SEND_UNAUTHORIZED');

    return input.send({
      ...(chatBinding && { chatBinding }),
      tenantId: input.tenantId,
      senderAgentId: request.senderAgentId,
      recipientAgentId,
      requestId: createRequestId([
        turnId,
        request.toolCallId,
        request.senderAgentId,
        recipientAgentId,
        request.text,
      ]),
      requestedAt,
      text: request.text,
    });
  };
}

const inputSchema = z
  .object({
    recipientAgentId: z.string().trim().min(1).max(128).optional(),
    recipientAgentName: z.string().trim().min(1).max(128).optional(),
    text: z
      .string()
      .min(1)
      .max(4096)
      .refine((text) => text.trim().length > 0),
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
    async (rawInput, config?: { toolCall?: { id?: string } }) => {
      const parsed = inputSchema.safeParse(rawInput);
      if (!parsed.success) return JSON.stringify({ success: false, code: 'INVALID_AGENT_SEND' });
      const toolCallId = config?.toolCall?.id;
      if (typeof toolCallId !== 'string' || !toolCallId.trim()) {
        return JSON.stringify({ success: false, code: 'SOCIAL_AGENT_SEND_UNAVAILABLE' });
      }

      try {
        const result = await send({
          senderAgentId,
          toolCallId,
          ...parsed.data,
        });
        if (result.status !== 'accepted') {
          return JSON.stringify({
            success: false,
            status: result.status,
            code:
              result.status === 'conflict'
                ? 'SOCIAL_AGENT_SEND_CONFLICT'
                : 'SOCIAL_AGENT_SEND_UNCONFIRMED',
          });
        }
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
        'Send the supplied text as one internal Agent-to-Agent message through RiverChat Messenger Hub. Whenever the user asks you to notify, assign, ask, or send instructions to another RiverChat Agent (for example Staff Agent, Operation Agent, or Accounting Agent), use this tool, not WhatsApp, email, or human-contact messaging. Resolve the saved Agent the user named and pass its exact name or ID. For multiple Agents, send one message to each. Do not send if the target is ambiguous or unavailable; ask for clarification instead of switching channels. A successful result means Hub accepted the message; it does not mean the recipient has completed the work or replied.',
      schema: inputSchema,
    },
  ) satisfies StructuredToolInterface;
}
