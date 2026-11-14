import { isDeepStrictEqual } from 'node:util';
import type { RequestHandler } from 'express';
import type { HubResolverConfig, VerifyHubResolverToken } from './resolver';
import type { CheckHubV2Authorization } from './authorizationV2';
import { hasHubV2Fields, parseHubV2Request, validHubRoomAssociation } from './authorizationV2';
import { isVerifiedSocialPrincipal } from './recipient';
import { hasValidExpiry } from './resolver';

const SCOPE = 'riverchat.authorization.check';
const actions = new Set([
  'message.create',
  'message.fetch',
  'receipt.connector_persisted',
  'receipt.agent_ack',
]);

export type HubAuthorizationRequest = {
  subject: string;
  sessionRefHash: string;
  tenantId: string;
  hubAddress: string;
  targetAddress: string;
  projectId: string;
  action: string;
  messageId?: string;
};

export type CheckHubAuthorization = (request: HubAuthorizationRequest) => Promise<boolean>;

function parseRequest(body: unknown): HubAuthorizationRequest | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const input = body as Record<string, unknown>;
  const allowed = new Set([
    'subject',
    'sessionRefHash',
    'tenantId',
    'hubAddress',
    'targetAddress',
    'projectId',
    'action',
    'messageId',
  ]);
  if (Object.keys(input).some((key) => !allowed.has(key))) return undefined;
  const valid = (value: unknown, max: number): value is string =>
    typeof value === 'string' && value.length > 0 && value.length <= max;
  if (
    !valid(input.subject, 255) ||
    !valid(input.sessionRefHash, 64) ||
    !/^[a-f0-9]{64}$/.test(input.sessionRefHash) ||
    !valid(input.tenantId, 255) ||
    !valid(input.hubAddress, 1024) ||
    !valid(input.targetAddress, 1024) ||
    !valid(input.projectId, 255) ||
    !valid(input.action, 64) ||
    !actions.has(input.action) ||
    (input.messageId !== undefined && !valid(input.messageId, 255)) ||
    (input.action !== 'message.create' &&
      (input.targetAddress !== input.hubAddress || !valid(input.messageId, 255)))
  )
    return undefined;
  return {
    subject: input.subject,
    sessionRefHash: input.sessionRefHash,
    tenantId: input.tenantId,
    hubAddress: input.hubAddress,
    targetAddress: input.targetAddress,
    projectId: input.projectId,
    action: input.action,
    ...(typeof input.messageId === 'string' ? { messageId: input.messageId } : {}),
  };
}

export function createHubAuthorizationHandler(input: {
  getConfig: () => HubResolverConfig | undefined;
  verifyToken: VerifyHubResolverToken;
  check?: CheckHubAuthorization;
  checkV2?: CheckHubV2Authorization;
}): RequestHandler {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const config = input.getConfig();
    if (!config) {
      res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
      return;
    }
    const match = req.get('authorization')?.match(/^Bearer\s+(\S+)$/i);
    if (!match) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    let payload;
    try {
      payload = await input.verifyToken(match[1], config);
    } catch {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    const scopes = typeof payload.scope === 'string' ? payload.scope.split(/\s+/) : [];
    if (
      payload.sub !== config.subject ||
      !hasValidExpiry(payload, Math.floor(Date.now() / 1000)) ||
      !scopes.includes(SCOPE)
    ) {
      res.status(403).json({ error: 'FORBIDDEN' });
      return;
    }
    if (hasHubV2Fields(req.body)) {
      const request = parseHubV2Request(req.body);
      if (!request) {
        res.status(400).json({ error: 'INVALID_REQUEST' });
        return;
      }
      if (!input.checkV2) {
        res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
        return;
      }
      try {
        const result = await input.checkV2(request);
        if (result === null) {
          res.status(403).json({ allowed: false });
          return;
        }
        const { senderBinding: sender, recipientBinding: recipient } = result;
        const matchesReplyParty = (
          selector: NonNullable<typeof request.replyTo>['senderBinding'],
          principal: typeof sender,
        ) =>
          selector.tenantId === principal.tenantId &&
          selector.address === principal.hubAddress &&
          selector.principalId === principal.principalId &&
          selector.principalType === principal.principalType &&
          selector.ownerId === principal.ownerId &&
          selector.organizationId === principal.organizationId &&
          selector.organizationScope === principal.organizationScope &&
          selector.projectId === principal.projectId &&
          selector.projectScope === principal.projectScope;
        const validOpenIMId = (value: unknown): value is string =>
          typeof value === 'string' &&
          value.length > 0 &&
          value.length <= 255 &&
          value.trim() === value;
        if (
          !isVerifiedSocialPrincipal(sender) ||
          !isVerifiedSocialPrincipal(recipient) ||
          (request.roomId !== undefined &&
            (!validHubRoomAssociation(result.roomAssociation) ||
              result.roomAssociation.roomId !== request.roomId ||
              result.roomAssociation.tenantId !== request.tenantId)) ||
          (request.roomAssociation !== undefined &&
            (!validHubRoomAssociation(result.roomAssociation) ||
              (
                Object.keys(request.roomAssociation) as (keyof typeof request.roomAssociation)[]
              ).some((key) => request.roomAssociation?.[key] !== result.roomAssociation?.[key]))) ||
          (request.roomId === undefined &&
            request.roomAssociation === undefined &&
            result.roomAssociation !== undefined) ||
          (request.replyTo !== undefined &&
            (!isDeepStrictEqual(result.replyToBinding, request.replyTo) ||
              !matchesReplyParty(request.replyTo.senderBinding, recipient) ||
              !matchesReplyParty(request.replyTo.recipientBinding, sender))) ||
          (request.replyTo === undefined && result.replyToBinding !== undefined) ||
          typeof result.policyVersion !== 'string' ||
          !result.policyVersion ||
          result.policyVersion.trim() !== result.policyVersion ||
          result.policyVersion.length > 255 ||
          (request.action === 'message.dispatch' &&
            (!validOpenIMId(result.senderOpenIMUserId) ||
              !validOpenIMId(result.recipientOpenIMUserId))) ||
          (request.action === 'message.fetch' &&
            (!request.messageSender ||
              !isVerifiedSocialPrincipal(result.messageSenderBinding ?? null) ||
              result.messageSenderBinding?.tenantId !== request.messageSender.tenantId ||
              result.messageSenderBinding?.hubAddress !== request.messageSender.address ||
              result.messageSenderBinding?.principalId !== request.messageSender.principalId ||
              result.messageSenderBinding?.principalType !== request.messageSender.principalType ||
              result.messageSenderBinding?.ownerId !== request.messageSender.ownerId ||
              result.messageSenderBinding?.organizationId !==
                request.messageSender.organizationId ||
              result.messageSenderBinding?.organizationScope !==
                request.messageSender.organizationScope ||
              result.messageSenderBinding?.projectId !== request.messageSender.projectId ||
              result.messageSenderBinding?.projectScope !== request.messageSender.projectScope)) ||
          sender.tenantId !== request.tenantId ||
          sender.hubAddress !== request.hubAddress ||
          sender.principalId !== request.senderPrincipalId ||
          sender.principalType !== request.senderPrincipalType ||
          sender.ownerId !== request.senderOwnerId ||
          sender.organizationId !== request.senderOrganizationId ||
          sender.organizationScope !== request.senderOrganizationScope ||
          sender.projectId !== request.projectId ||
          (request.senderProjectScope !== undefined &&
            sender.projectScope !== request.senderProjectScope) ||
          recipient.tenantId !== request.recipientTenantId ||
          recipient.principalId !== request.recipientPrincipalId ||
          recipient.hubAddress !== request.targetAddress ||
          recipient.projectId !== request.recipientProjectId ||
          (request.recipientProjectScope !== undefined &&
            recipient.projectScope !== request.recipientProjectScope) ||
          (request.action === 'message.fetch' &&
            (sender.tenantId !== recipient.tenantId ||
              sender.hubAddress !== recipient.hubAddress ||
              sender.principalId !== recipient.principalId ||
              sender.principalType !== recipient.principalType ||
              sender.ownerId !== recipient.ownerId ||
              sender.organizationId !== recipient.organizationId ||
              sender.organizationScope !== recipient.organizationScope ||
              sender.projectId !== recipient.projectId ||
              sender.projectScope !== recipient.projectScope))
        ) {
          res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
          return;
        }
        res.status(200).json({
          ...request,
          allowed: true,
          policyVersion: result.policyVersion,
          evaluatedAt: new Date().toISOString(),
          senderBinding: sender,
          recipientBinding: recipient,
          ...(result.roomAssociation ? { roomAssociation: result.roomAssociation } : {}),
          ...(request.replyTo ? { replyToBinding: result.replyToBinding } : {}),
          ...(request.action === 'message.fetch'
            ? { messageSenderBinding: result.messageSenderBinding }
            : {}),
          ...(request.action === 'message.dispatch'
            ? {
                senderOpenIMUserId: result.senderOpenIMUserId,
                recipientOpenIMUserId: result.recipientOpenIMUserId,
              }
            : {}),
        });
      } catch {
        res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
      }
      return;
    }
    const request = parseRequest(req.body);
    if (!request) {
      res.status(400).json({ error: 'INVALID_REQUEST' });
      return;
    }
    if (!input.check) {
      res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
      return;
    }
    try {
      if ((await input.check(request)) !== true) {
        res.status(403).json({ allowed: false });
        return;
      }
      res.status(200).json({
        ...request,
        allowed: true,
        policyVersion: '1',
        evaluatedAt: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
    }
  };
}
