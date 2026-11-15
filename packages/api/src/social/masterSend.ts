import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { HubSubmitRequest, HubSubmitResult } from './hubSubmitV2';
import { serializeHubV2Request } from './hubSubmitV2';

type Selection = {
  tenantId: string;
  userId: string;
  conversationId: string;
  responseMessageId: string;
  recipientAgentId: string;
};

/** Loaded and authorized by the host, never constructed from the request body. */
export type MasterSendEvidence = Selection & {
  senderAgentId: string;
  recipientConversationId: string;
  parentMessageId: string;
  generationStatus: 'complete';
  persistenceComplete: true;
  body: string;
};

/** The host must independently verify the current session, scope, both conversation bindings,
 * agent access, completed generation, and persisted parent/response on every read. Body must
 * contain only visible response text, with reasoning excluded, from that persisted response. */
export function createMasterConversationSender(deps: {
  loadAuthorizedEvidence: (selection: Readonly<Selection>) => Promise<MasterSendEvidence | null>;
  /** Atomically stores the evidence and hash, refusing a changed request and returning
   * an accepted Hub ID when one was already persisted. */
  begin: (
    deliveryId: string,
    requestHash: string,
    evidence: MasterSendEvidence,
  ) => Promise<
    { status: 'started' | 'existing' | 'conflict' } | { status: 'accepted'; messageId: string }
  >;
  markAccepted: (
    deliveryId: string,
    requestHash: string,
    messageId: string,
  ) => Promise<'accepted' | 'unknown'>;
  /** Releases a durable claim only when send() failed before it could call the Hub. */
  markNotSent: (deliveryId: string, requestHash: string) => Promise<'released' | 'unknown'>;
  send: (senderAgentId: string, request: HubSubmitRequest) => Promise<HubSubmitResult>;
}) {
  return async (selection: Selection): Promise<HubSubmitResult> => {
    const selected = Object.freeze({ ...selection });
    if (
      [
        selected.tenantId,
        selected.userId,
        selected.conversationId,
        selected.responseMessageId,
        selected.recipientAgentId,
      ].some((v) => typeof v !== 'string' || !v || v.trim() !== v)
    ) {
      throw new Error('SOCIAL_MASTER_SELECTION_INVALID');
    }
    const load = async () => {
      const evidence = await deps.loadAuthorizedEvidence(selected);
      if (
        !evidence ||
        evidence.tenantId !== selected.tenantId ||
        evidence.userId !== selected.userId ||
        evidence.conversationId !== selected.conversationId ||
        evidence.responseMessageId !== selected.responseMessageId ||
        evidence.recipientAgentId !== selected.recipientAgentId ||
        !evidence.senderAgentId?.trim() ||
        !evidence.recipientConversationId?.trim() ||
        !evidence.parentMessageId?.trim() ||
        evidence.generationStatus !== 'complete' ||
        evidence.persistenceComplete !== true ||
        typeof evidence.body !== 'string' ||
        !evidence.body.trim()
      ) {
        throw new Error('SOCIAL_MASTER_EVIDENCE_INVALID');
      }
      return { ...evidence };
    };
    const evidence = await load();
    const current = await load();
    if (!isDeepStrictEqual(evidence, current)) throw new Error('SOCIAL_MASTER_EVIDENCE_CHANGED');
    const idempotencyKey = `master_${createHash('sha256')
      .update(
        JSON.stringify([
          selected.tenantId,
          selected.userId,
          selected.conversationId,
          selected.responseMessageId,
          selected.recipientAgentId,
        ]),
      )
      .digest('hex')}`;
    const request: HubSubmitRequest = {
      projectId: null,
      senderProjectScope: 'unscoped',
      recipient: {
        tenantId: current.tenantId,
        address: `agent:${current.recipientAgentId}`,
        principalId: current.recipientAgentId,
        projectId: null,
        projectScope: 'unscoped',
      },
      kind: 'request',
      body: current.body,
      idempotencyKey,
    };
    const requestHash = createHash('sha256')
      .update(JSON.stringify([current, request]))
      .digest('hex');
    serializeHubV2Request(request);
    const state = await deps.begin(idempotencyKey, requestHash, current);
    if (state.status === 'conflict') throw new Error('SOCIAL_MASTER_SEND_CONFLICT');
    if (state.status === 'accepted') return { status: 'accepted', messageId: state.messageId };
    if (state.status !== 'started') return { status: 'unknown_delivery' };
    let result: HubSubmitResult;
    try {
      result = await deps.send(current.senderAgentId, request);
    } catch {
      let released: 'released' | 'unknown';
      try {
        released = await deps.markNotSent(idempotencyKey, requestHash);
      } catch {
        return { status: 'unknown_delivery' };
      }
      if (released !== 'released') return { status: 'unknown_delivery' };
      throw new Error('SOCIAL_MASTER_SEND_NOT_SENT');
    }
    if (result.status !== 'accepted') return result;
    const saved = await deps.markAccepted(idempotencyKey, requestHash, result.messageId);
    return saved === 'accepted' ? result : { status: 'unknown_delivery' };
  };
}
