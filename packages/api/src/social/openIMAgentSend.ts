import { createHash } from 'node:crypto';
import { isEphemeralAgentId } from 'librechat-data-provider';
import { isDirectSendNotSentError } from './directDelivery';

const preflightFailures = new WeakSet<object>();

/** Only errors created before invoking transport can prove a message was not sent. */
export function isOpenIMAgentPreflightFailure(error: unknown): boolean {
  return typeof error === 'object' && error !== null && preflightFailures.has(error);
}

export type OpenIMAgentSendPort = (input: {
  senderAgentId: string;
  recipientAgentId?: string;
  recipientAgentName?: string;
  text: string;
  toolCallId?: string;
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
export type OpenIMAgentChatDependencies = {
  tenantId: string | undefined;
  senderAgentId: string;
  /** Server-bound canonical Master identity for the reserved "Master Agent" recipient label. */
  masterAgentId?: string;
  turnId: string | undefined;
  isSocialAgentTrigger: boolean;
  getAgentTenantId: (agentId: string) => Promise<string | undefined>;
  findAgentsByName: (
    name: string,
  ) => Promise<Array<{ id?: string; name?: string; tenantId?: string | null }>>;
  authorizeAgentResource: (agentId: string, permission: 'edit' | 'view') => Promise<boolean>;
  reserveMessage?: (input: {
    turnId: string;
    senderAgentId: string;
    recipientAgentId: string;
    text: string;
    clientMsgID: string;
  }) => Promise<{ release: () => Promise<boolean> } | null>;
  send: (message: {
    tenantId: string;
    senderAgentId: string;
    recipientAgentId: string;
    clientMsgID: string;
    text: string;
  }) => Promise<{ serverMsgID: string; clientMsgID: string }>;
};

export async function resolveOpenIMAgentChatRecipient(
  input: OpenIMAgentChatDependencies,
  request: Parameters<OpenIMAgentSendPort>[0],
): Promise<string> {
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
    if (request.recipientAgentName.trim().toLocaleLowerCase('en-US') === 'master agent') {
      recipientAgentId = input.masterAgentId;
    } else {
      const matches = await input.findAgentsByName(request.recipientAgentName);
      const exactMatches = matches.filter(
        (agent) =>
          agent.id &&
          agent.name?.toLocaleLowerCase('en-US') ===
            request.recipientAgentName?.toLocaleLowerCase('en-US') &&
          (agent.tenantId == null || agent.tenantId === input.tenantId),
      );
      recipientAgentId = exactMatches.length === 1 ? exactMatches[0].id : undefined;
    }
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

  return recipientAgentId;
}

/** Resolves and reauthorizes both Agents immediately before transport. */
export function createOpenIMAgentChatSendPort(
  input: OpenIMAgentChatDependencies,
): OpenIMAgentSendPort {
  return async (request) => {
    let recipientAgentId: string;
    try {
      recipientAgentId = await resolveOpenIMAgentChatRecipient(input, request);
    } catch (cause) {
      const error = new Error(
        cause instanceof Error && cause.message === 'SOCIAL_AGENT_DM_UNAUTHORIZED'
          ? 'SOCIAL_AGENT_DM_UNAUTHORIZED'
          : 'SOCIAL_AGENT_DM_PRECHECK_FAILED',
        { cause },
      );
      preflightFailures.add(error);
      throw error;
    }
    if (!input.tenantId || !input.turnId) {
      const error = new Error('SOCIAL_AGENT_DM_UNAUTHORIZED');
      preflightFailures.add(error);
      throw error;
    }
    const clientMsgID = makeClientMessageId([
      input.turnId,
      request.senderAgentId,
      recipientAgentId,
      ...(request.toolCallId ? ['tool', request.toolCallId] : [request.text]),
    ]);
    let reservation: { release: () => Promise<boolean> } | null = null;
    if (request.toolCallId) {
      if (!input.reserveMessage) {
        const error = new Error('SOCIAL_AGENT_DM_FENCE_UNAVAILABLE');
        preflightFailures.add(error);
        throw error;
      }
      reservation = await input.reserveMessage({
        turnId: input.turnId,
        senderAgentId: request.senderAgentId,
        recipientAgentId,
        text: request.text,
        clientMsgID,
      });
      if (!reservation) throw new Error('SOCIAL_AGENT_DM_OUTCOME_UNCONFIRMED');
    }
    let receipt: { serverMsgID: string; clientMsgID: string };
    try {
      receipt = await input.send({
        tenantId: input.tenantId,
        senderAgentId: request.senderAgentId,
        recipientAgentId,
        clientMsgID,
        text: request.text,
      });
    } catch (error) {
      if (reservation && isDirectSendNotSentError(error)) {
        if (!(await reservation.release())) throw new Error('SOCIAL_AGENT_DM_OUTCOME_UNCONFIRMED');
      }
      throw error;
    }
    if (reservation) {
      if (
        !receipt ||
        typeof receipt.serverMsgID !== 'string' ||
        !receipt.serverMsgID.trim() ||
        typeof receipt.clientMsgID !== 'string' ||
        !receipt.clientMsgID.trim()
      )
        throw new Error('SOCIAL_AGENT_DM_OUTCOME_UNCONFIRMED');
    }
    return receipt;
  };
}
