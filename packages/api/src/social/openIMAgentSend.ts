import { createHash } from 'node:crypto';
import { isEphemeralAgentId } from 'librechat-data-provider';
import type { AgentMessageHistoryPort, AgentMessageHistoryPreparation } from './messageHistory';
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
  /** Stable server-owned identity for a terminal #DM, independent of tool history. */
  directOperationId?: string;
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
  reportRejection?: (reason: OpenIMAgentRejectionReason, stage: 'initial' | 'recheck') => void;
  prepareHistory?: AgentMessageHistoryPort;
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

export type OpenIMAgentRejectionReason =
  | 'direct_principal_missing'
  | 'sender_binding_missing'
  | 'direct_send_disabled'
  | 'missing_tenant'
  | 'tenant_mismatch'
  | 'invalid_turn'
  | 'social_trigger'
  | 'sender_mismatch'
  | 'recipient_missing'
  | 'recipient_same_sender'
  | 'master_binding_missing'
  | 'recipient_invalid'
  | 'sender_tenant_mismatch'
  | 'recipient_tenant_mismatch'
  | 'sender_action_denied'
  | 'sender_edit_denied'
  | 'recipient_view_denied';

export async function resolveOpenIMAgentChatRecipient(
  input: OpenIMAgentChatDependencies,
  request: Parameters<OpenIMAgentSendPort>[0],
  stage: 'initial' | 'recheck' = 'initial',
): Promise<string> {
  const reject = (reason: OpenIMAgentRejectionReason): never => {
    try {
      input.reportRejection?.(reason, stage);
    } catch {
      // Logging must not alter the send outcome.
    }
    throw new Error('SOCIAL_AGENT_DM_UNAUTHORIZED');
  };
  if (!input.tenantId) reject('missing_tenant');
  if (!input.turnId || input.turnId.trim() !== input.turnId) reject('invalid_turn');
  if (input.isSocialAgentTrigger) reject('social_trigger');
  if (request.senderAgentId !== input.senderAgentId) reject('sender_mismatch');

  let recipientAgentId = request.recipientAgentId;
  if (!recipientAgentId && request.recipientAgentName) {
    if (request.recipientAgentName.trim().toLocaleLowerCase('en-US') === 'master agent') {
      recipientAgentId = input.masterAgentId;
      if (!recipientAgentId) reject('master_binding_missing');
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
  if (!recipientAgentId) return reject('recipient_missing');
  if (recipientAgentId === request.senderAgentId) reject('recipient_same_sender');
  if (recipientAgentId.trim() !== recipientAgentId || isEphemeralAgentId(recipientAgentId))
    reject('recipient_invalid');

  const [senderTenantId, recipientTenantId, senderAllowed, recipientAllowed] = await Promise.all([
    input.getAgentTenantId(request.senderAgentId),
    input.getAgentTenantId(recipientAgentId),
    input.authorizeAgentResource(request.senderAgentId, 'edit'),
    input.authorizeAgentResource(recipientAgentId, 'view'),
  ]);
  if (senderTenantId !== input.tenantId) reject('sender_tenant_mismatch');
  if (recipientTenantId !== input.tenantId) reject('recipient_tenant_mismatch');
  if (!senderAllowed) reject('sender_edit_denied');
  if (!recipientAllowed) reject('recipient_view_denied');

  return recipientAgentId;
}

/** Resolves and reauthorizes both Agents immediately before transport. */
export function createOpenIMAgentChatSendPort(
  input: OpenIMAgentChatDependencies,
): OpenIMAgentSendPort {
  return async (request) => {
    if (
      request.directOperationId !== undefined &&
      (typeof request.directOperationId !== 'string' ||
        !request.directOperationId ||
        request.directOperationId.trim() !== request.directOperationId ||
        request.toolCallId !== undefined)
    ) {
      const error = new Error('SOCIAL_AGENT_DM_PRECHECK_FAILED');
      preflightFailures.add(error);
      throw error;
    }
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
      ...(request.toolCallId
        ? ['tool', request.toolCallId]
        : request.directOperationId
          ? ['direct', request.directOperationId]
          : [request.text]),
    ]);
    let history: Extract<AgentMessageHistoryPreparation, { status: 'prepared' }> | undefined;
    if (request.toolCallId && input.prepareHistory) {
      let prepared: AgentMessageHistoryPreparation;
      try {
        if (!request.recipientAgentName)
          throw new Error('AGENT_MESSAGE_HISTORY_RECIPIENT_REQUIRED');
        prepared = await input.prepareHistory({
          toolCallId: request.toolCallId,
          clientMsgID,
          senderAgentId: request.senderAgentId,
          recipientAgentId,
          recipient: request.recipientAgentName,
          message: request.text,
        });
      } catch (cause) {
        const error = new Error('SOCIAL_AGENT_DM_PRECHECK_FAILED', { cause });
        preflightFailures.add(error);
        throw error;
      }
      if (prepared.status === 'existing') throw new Error('SOCIAL_AGENT_DM_OUTCOME_UNCONFIRMED');
      history = prepared;
    }
    let reservation: { release: () => Promise<boolean> } | null = null;
    let transportStarted = false;
    try {
      if (request.toolCallId || request.directOperationId) {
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
      if (
        (history || reservation) &&
        (await resolveOpenIMAgentChatRecipient(input, request, 'recheck')) !== recipientAgentId
      )
        throw new Error('SOCIAL_AGENT_DM_UNAUTHORIZED');
      await history?.assertCanSend();
      transportStarted = true;
      const receipt = await input.send({
        tenantId: input.tenantId,
        senderAgentId: request.senderAgentId,
        recipientAgentId,
        clientMsgID,
        text: request.text,
      });
      if (reservation || history) {
        if (
          !receipt ||
          typeof receipt.serverMsgID !== 'string' ||
          !receipt.serverMsgID.trim() ||
          typeof receipt.clientMsgID !== 'string' ||
          !receipt.clientMsgID.trim()
        )
          throw new Error('SOCIAL_AGENT_DM_OUTCOME_UNCONFIRMED');
      }
      await history?.settle(JSON.stringify({ status: 'accepted' }));
      return receipt;
    } catch (cause) {
      const previousUnconfirmed =
        cause instanceof Error && cause.message === 'SOCIAL_AGENT_DM_OUTCOME_UNCONFIRMED';
      const notSent =
        (!transportStarted && !previousUnconfirmed) || isDirectSendNotSentError(cause);
      if (history) {
        try {
          await history.settle(
            JSON.stringify({
              status: notSent ? 'not_sent' : 'unknown',
              code: notSent ? 'PRECHECK_FAILED' : 'SEND_OUTCOME_UNCONFIRMED',
            }),
          );
        } catch (settlementError) {
          if (transportStarted)
            throw new Error('SOCIAL_AGENT_DM_OUTCOME_UNCONFIRMED', { cause: settlementError });
          const error = new Error('SOCIAL_AGENT_DM_PRECHECK_FAILED', { cause: settlementError });
          preflightFailures.add(error);
          throw error;
        }
      }
      if (reservation && notSent && !(await reservation.release()))
        throw new Error('SOCIAL_AGENT_DM_OUTCOME_UNCONFIRMED');
      if (!transportStarted && notSent && !isOpenIMAgentPreflightFailure(cause)) {
        const error = new Error('SOCIAL_AGENT_DM_PRECHECK_FAILED', { cause });
        preflightFailures.add(error);
        throw error;
      }
      throw cause;
    }
  };
}
