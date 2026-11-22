import type { Request } from 'express';
import { getSocialContinuationClaim, type SocialContinuationExecutionProof } from '../crypto/jwt';
import { getSocialInboundMessageId } from './continuation';
import { resolveSocialAdmission } from './admission';

type AdmissionInput = Parameters<typeof resolveSocialAdmission>[0];

/** Host loads canonical Hub data and durable queue/route records; the request cannot supply them. */
export function createSocialSessionResolver(deps: {
  load: (
    userId: string,
    deliveryKey: string,
  ) => Promise<{
    delivery: AdmissionInput['delivery'];
    route: AdmissionInput['route'];
    canonicalBody: string;
    senderAgentName?: string;
    kind?: 'openim';
  } | null>;
  resolveSession: (userId: string, sessionHash: string) => Promise<string>;
  tenantId: (req: Request) => string | undefined;
  authorize: (input: {
    userId: string;
    tenantId: string;
    conversationId: string;
    agentId: string;
    sessionHash: string;
    hubMessageId: string;
    kind?: 'openim';
    route: NonNullable<AdmissionInput['route']>;
  }) => Promise<boolean>;
  now?: () => number;
}) {
  return async (
    req: Request,
    resolveSession: (userId: string, sessionHash: string) => Promise<string> = deps.resolveSession,
  ): Promise<string | undefined> => {
    const claim = getSocialContinuationClaim(req);
    const user = req.user as { id?: string; tenantId?: string } | undefined;
    const tenantId = deps.tenantId(req);
    if (
      !claim ||
      user?.id !== claim.userId ||
      !tenantId ||
      req.body?.agent_id !== claim.agentId ||
      req.body?.clientRequestId !== claim.deliveryKey ||
      typeof req.body?.conversationId !== 'string' ||
      typeof req.body?.text !== 'string' ||
      typeof req.body?.parentMessageId !== 'string'
    )
      return undefined;
    const loaded = await deps.load(claim.userId, claim.deliveryKey);
    if (!loaded) return undefined;
    const proof = resolveSocialAdmission({
      userId: claim.userId,
      tenantId,
      conversationId: req.body.conversationId,
      agentId: claim.agentId,
      deliveryKey: claim.deliveryKey,
      claimToken: claim.claimToken,
      canonicalBody: loaded.canonicalBody,
      requestText: req.body.text,
      requestParentMessageId: req.body.parentMessageId,
      delivery: loaded.delivery,
      route: loaded.route,
      now: (deps.now ?? Date.now)(),
    });
    if (
      !proof ||
      !loaded.route?.route ||
      (loaded.kind === 'openim' &&
        req.body.overrideUserMessageId !==
          getSocialInboundMessageId(tenantId, claim.userId, proof.hubMessageId)) ||
      !(await deps.authorize({
        userId: claim.userId,
        tenantId,
        conversationId: req.body.conversationId,
        agentId: claim.agentId,
        sessionHash: proof.sessionHash,
        hubMessageId: proof.hubMessageId,
        ...(loaded.kind === 'openim' ? { kind: 'openim' } : {}),
        route: loaded.route,
      }))
    )
      return undefined;
    const sessionId = await resolveSession(claim.userId, proof.sessionHash);
    const request = req as Request & {
      _socialContinuationProof?: SocialContinuationExecutionProof;
    };
    if (request._socialContinuationProof) return undefined;
    Object.defineProperty(request, '_socialContinuationProof', {
      value: Object.freeze({
        ...claim,
        tenantId,
        conversationId: req.body.conversationId,
        parentMessageId: req.body.parentMessageId,
        hubMessageId: proof.hubMessageId,
        userMessageId: getSocialInboundMessageId(tenantId, claim.userId, proof.hubMessageId),
        senderAgentId: loaded.route.route.senderAgentId,
        ...(loaded.senderAgentName ? { senderAgentName: loaded.senderAgentName } : {}),
        ...(loaded.kind === 'openim' ? { kind: 'openim' } : {}),
      }),
      configurable: false,
      enumerable: false,
      writable: false,
    });
    return sessionId;
  };
}
