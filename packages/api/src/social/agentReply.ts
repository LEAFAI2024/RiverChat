import { createHash } from 'node:crypto';
import type { SocialModelResult, SocialResultIdentity } from '../agents/triggers/socialResult';
import type { HubSubmitRequest, HubSubmitResult } from './hubSubmitV2';

type ReplyKey = { tenantId: string; ownerUserId: string; deliveryId: string };
type BoundReply = Omit<
  HubSubmitRequest,
  'kind' | 'body' | 'idempotencyKey' | 'replyToMessageId'
> & {
  senderPrincipalId: string;
};

/** The host must derive identity and recipient from the authenticated inbox and canonical Hub
 * message; model output and incoming pointers cannot choose sender, recipient, or scope. */
export function createAgentReply(input: {
  readResult: (identity: SocialResultIdentity) => Promise<SocialModelResult>;
  authorize: (identity: SocialResultIdentity) => Promise<BoundReply | null>;
  begin: (
    value: ReplyKey & { requestHash: string },
  ) => Promise<'started' | 'existing' | 'conflict'>;
  markAccepted: (
    value: ReplyKey & { requestHash: string; messageId: string },
  ) => Promise<'accepted' | 'conflict' | 'unknown'>;
  /** The host must bind the authenticated token to this exact sender principal. */
  send: (senderPrincipalId: string, request: HubSubmitRequest) => Promise<HubSubmitResult>;
}) {
  return async (
    identity: SocialResultIdentity,
  ): Promise<'pending' | 'failed' | 'unknown' | 'accepted' | 'conflict'> => {
    const selected = Object.freeze({ ...identity });
    if (
      [
        selected.tenantId,
        selected.userId,
        selected.deliveryKey,
        selected.deliveryId,
        selected.sourceId,
        selected.messageId,
        selected.agentId,
      ].some((value) => typeof value !== 'string' || !value || value.trim() !== value)
    )
      return 'unknown';
    const result = await input.readResult(selected);
    if (result.status !== 'complete') return result.status;
    const resolved = await input.authorize(selected);
    const authority = resolved && { ...resolved, recipient: { ...resolved.recipient } };
    if (!authority || !authority.senderPrincipalId || !result.text || !selected.messageId)
      return 'unknown';
    const idempotencyKey = `social_reply_${createHash('sha256')
      .update(
        JSON.stringify([
          selected.tenantId,
          selected.userId,
          selected.deliveryId,
          selected.messageId,
          authority.senderPrincipalId,
        ]),
      )
      .digest('hex')}`;
    const request: HubSubmitRequest = {
      projectId: authority.projectId,
      senderProjectScope: authority.senderProjectScope,
      recipient: { ...authority.recipient },
      kind: 'reply',
      replyToMessageId: selected.messageId,
      body: result.text,
      idempotencyKey,
    };
    const requestHash = createHash('sha256')
      .update(
        JSON.stringify([
          authority.senderPrincipalId,
          request.projectId,
          request.senderProjectScope,
          request.recipient.tenantId,
          request.recipient.address,
          request.recipient.principalId,
          request.recipient.projectId,
          request.recipient.projectScope,
          request.kind,
          request.replyToMessageId,
          request.body,
          request.idempotencyKey,
        ]),
      )
      .digest('hex');
    const key = {
      tenantId: selected.tenantId,
      ownerUserId: selected.userId,
      deliveryId: selected.deliveryId,
    };
    let state: 'started' | 'existing' | 'conflict';
    try {
      state = await input.begin({ ...key, requestHash });
    } catch {
      return 'unknown';
    }
    if (state !== 'started') return state === 'conflict' ? 'conflict' : 'unknown';
    try {
      const fresh = await input.authorize(selected);
      if (JSON.stringify(fresh) !== JSON.stringify(authority)) return 'unknown';
      const sent = await input.send(authority.senderPrincipalId, request);
      if (sent.status !== 'accepted') return 'unknown';
      const saved = await input.markAccepted({ ...key, requestHash, messageId: sent.messageId });
      return saved === 'accepted' ? 'accepted' : saved;
    } catch {
      return 'unknown';
    }
  };
}
