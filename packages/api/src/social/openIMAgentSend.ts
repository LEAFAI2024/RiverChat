import { createHash } from 'node:crypto';
import { isEphemeralAgentId } from 'librechat-data-provider';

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
  specialAgentId?: unknown;
}): string | undefined {
  if (input.provider !== 'leaf') return undefined;
  const value = input.isMasterConversation ? input.masterAgentId : input.specialAgentId;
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
          agent.name?.toLocaleLowerCase() === request.recipientAgentName?.toLocaleLowerCase() &&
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
