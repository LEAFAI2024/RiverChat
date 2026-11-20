import { z } from 'zod';
import { createHash } from 'node:crypto';
import { tool } from '@librechat/agents/langchain/tools';
import { isEphemeralAgentId } from 'librechat-data-provider';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import { OpenIMError } from './openim';

export type OpenIMAgentSendPort = (input: {
  senderAgentId: string;
  recipientAgentId?: string;
  recipientAgentName?: string;
  text: string;
}) => Promise<{ serverMsgID: string; clientMsgID: string }>;

/** Resolve the current saved Agent from server-owned Master/Agent chat context. */
export function resolveOpenIMAgentSenderId(input: {
  provider: string | undefined;
  isMasterConversation: boolean;
  masterAgentId: unknown;
}): string | undefined {
  if (input.provider !== 'leaf' || !input.isMasterConversation) return undefined;
  const value = input.masterAgentId;
  return typeof value === 'string' &&
    value.trim() === value &&
    value.length > 0 &&
    !isEphemeralAgentId(value)
    ? value
    : undefined;
}

function makeClientMessageId(parts: readonly string[]): string {
  const bytes = createHash('sha256').update(JSON.stringify(parts)).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Resolves and authorizes the recipient before handing one direct text to OpenIM. */
export function createOpenIMAgentChatSendPort(input: {
  tenantId: string | undefined;
  senderAgentId: string;
  turnId: string | undefined;
  isSocialAgentTrigger: boolean;
  getAgentTenantId: (agentId: string) => Promise<string | undefined>;
  findAgentsByName: (
    name: string,
  ) => Promise<Array<{ id?: string; name?: string; tenantId?: string | null }>>;
  authorizeAgentResource: (agentId: string, permission: 'edit' | 'view') => Promise<boolean>;
  send: (message: {
    tenantId: string;
    senderAgentId: string;
    recipientAgentId: string;
    clientMsgID: string;
    text: string;
  }) => Promise<{ serverMsgID: string; clientMsgID: string }>;
}): OpenIMAgentSendPort {
  return async (request) => {
    if (
      !input.tenantId ||
      !input.turnId ||
      input.turnId.trim() !== input.turnId ||
      input.isSocialAgentTrigger ||
      request.senderAgentId !== input.senderAgentId
    ) {
      throw new Error('SOCIAL_AGENT_DM_UNAUTHORIZED');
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
    if (
      !recipientAgentId ||
      recipientAgentId === request.senderAgentId ||
      recipientAgentId.trim() !== recipientAgentId ||
      isEphemeralAgentId(recipientAgentId)
    ) {
      throw new Error('SOCIAL_AGENT_DM_UNAUTHORIZED');
    }

    const [senderTenantId, recipientTenantId, senderAllowed, recipientAllowed] = await Promise.all([
      input.getAgentTenantId(request.senderAgentId),
      input.getAgentTenantId(recipientAgentId),
      input.authorizeAgentResource(request.senderAgentId, 'edit'),
      input.authorizeAgentResource(recipientAgentId, 'view'),
    ]);
    if (
      senderTenantId !== input.tenantId ||
      recipientTenantId !== input.tenantId ||
      !senderAllowed ||
      !recipientAllowed
    ) {
      throw new Error('SOCIAL_AGENT_DM_UNAUTHORIZED');
    }

    const clientMsgID = makeClientMessageId([
      input.turnId,
      request.senderAgentId,
      recipientAgentId,
      request.text,
    ]);
    return input.send({
      tenantId: input.tenantId,
      senderAgentId: request.senderAgentId,
      recipientAgentId,
      clientMsgID,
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
    (value) =>
      Number(value.recipientAgentId != null) + Number(value.recipientAgentName != null) === 1,
    { message: 'Provide exactly one recipient Agent ID or exact Agent name' },
  );

export function createOpenIMAgentSendTool(
  senderAgentId: string,
  send: OpenIMAgentSendPort,
): StructuredToolInterface {
  if (!senderAgentId.trim() || typeof send !== 'function') {
    throw new Error('OPENIM_AGENT_DM_UNAVAILABLE');
  }

  return tool(
    async (rawInput) => {
      const parsed = inputSchema.safeParse(rawInput);
      if (!parsed.success) return JSON.stringify({ success: false, code: 'INVALID_AGENT_DM' });
      try {
        const result = await send({ senderAgentId, ...parsed.data });
        return JSON.stringify({ success: true, status: 'accepted', ...result });
      } catch (error) {
        const code = error instanceof Error ? error.message : '';
        if (error instanceof OpenIMError) {
          return JSON.stringify({
            success: false,
            code: error.code,
            ...(error.upstreamCode === undefined ? {} : { upstreamCode: error.upstreamCode }),
          });
        }
        return JSON.stringify({
          success: false,
          code: code === 'SOCIAL_AGENT_DM_UNAUTHORIZED' ? code : 'OPENIM_AGENT_DM_UNAVAILABLE',
        });
      }
    },
    {
      name: 'leaf_openim_dm_send',
      description:
        'Send one one-way #DM text from the current saved Agent to another saved Agent through OpenIM. Use the exact saved Agent name the user named, or the exact ID when supplied. A successful result only means OpenIM accepted the message; do not wait for or request a reply.',
      schema: inputSchema,
    },
  ) satisfies StructuredToolInterface;
}
