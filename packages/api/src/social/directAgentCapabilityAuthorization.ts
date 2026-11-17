import type { RequestHandler } from 'express';
import type { HubResolverConfig, VerifyHubResolverToken } from './resolver';
import { hasValidExpiry } from './resolver';

type DirectAgentAuthorization = {
  mode: 'direct';
  agentId: string;
  definitionId: string;
  agentRevision: number;
  executionId: string;
  scope: 'send';
  projectScope: 'unscoped';
  projectId: null;
};

type DirectRequest = {
  schemaVersion: 1;
  requestId: string;
  capabilityId: 'rc.messaging.formal-message.submit';
  actor: {
    address: string;
    tenantId: string;
    subject: string;
    sessionRefHash: null;
    principal: {
      id: string;
      type: 'agent';
      ownerId: null;
      organizationId: null;
      organizationScope: 'unscoped';
    };
    agentAuthorization: DirectAgentAuthorization;
  };
  operation: {
    action: 'message.create' | 'message.dispatch';
    stage: 'request' | 'dispatch';
    tenantId: string;
    projectId: null;
    projectScope: 'unscoped';
    recipient: {
      address: string;
      tenantId: string;
      principalId: string;
      projectId: null;
      projectScope: 'unscoped';
    };
    messageId?: string;
  };
};
export type DirectAgentCapabilityRequest = DirectRequest;

export type DirectAgentCapabilityResult = {
  decision: 'allow' | 'deny';
  policyRevision: string;
  checkedAt: string;
  agentAuthorization:
    | (DirectAgentAuthorization & {
        principalId: string;
        tenantId: string;
        state: 'active';
        checkedAt: string;
      })
    | null;
};

const isText = (value: unknown, max = 1024): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value;
const isFreshTimestamp = (value: unknown, now: number) => {
  if (typeof value !== 'string') return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp <= now + 5000 && now - timestamp <= 30_000;
};

function parseRequest(value: unknown): DirectRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const root = value as Record<string, unknown>;
  if (Object.keys(root).sort().join(',') !== 'actor,capabilityId,operation,requestId,schemaVersion')
    return null;
  const actor = root.actor as Record<string, unknown> | null;
  const operation = root.operation as Record<string, unknown> | null;
  if (!actor || typeof actor !== 'object' || !operation || typeof operation !== 'object')
    return null;
  const principal = actor.principal as Record<string, unknown> | null;
  const agent = actor.agentAuthorization as Record<string, unknown> | null;
  const recipient = operation.recipient as Record<string, unknown> | null;
  if (!principal || !agent || !recipient) return null;
  const exactKeys = (record: Record<string, unknown>, expected: string[]) =>
    Object.keys(record).sort().join(',') === expected.sort().join(',');
  if (
    !exactKeys(actor, [
      'address',
      'tenantId',
      'subject',
      'sessionRefHash',
      'principal',
      'agentAuthorization',
    ]) ||
    !exactKeys(principal, ['id', 'type', 'ownerId', 'organizationId', 'organizationScope']) ||
    !exactKeys(agent, [
      'mode',
      'agentId',
      'definitionId',
      'agentRevision',
      'executionId',
      'scope',
      'projectScope',
      'projectId',
    ]) ||
    !exactKeys(operation, [
      'action',
      'stage',
      'tenantId',
      'projectId',
      'projectScope',
      'recipient',
      ...(Object.prototype.hasOwnProperty.call(operation, 'messageId') ? ['messageId'] : []),
    ]) ||
    !exactKeys(recipient, ['address', 'tenantId', 'principalId', 'projectId', 'projectScope'])
  )
    return null;
  if (
    root.schemaVersion !== 1 ||
    !isText(root.requestId, 128) ||
    root.capabilityId !== 'rc.messaging.formal-message.submit' ||
    !isText(actor.address) ||
    !isText(actor.tenantId) ||
    actor.subject !== principal.id ||
    actor.sessionRefHash !== null ||
    principal.type !== 'agent' ||
    principal.ownerId !== null ||
    principal.organizationId !== null ||
    principal.organizationScope !== 'unscoped' ||
    !isText(principal.id) ||
    agent.mode !== 'direct' ||
    !isText(agent.agentId) ||
    !isText(agent.definitionId) ||
    !Number.isSafeInteger(agent.agentRevision) ||
    (agent.agentRevision as number) < 1 ||
    !isText(agent.executionId) ||
    agent.scope !== 'send' ||
    agent.projectScope !== 'unscoped' ||
    agent.projectId !== null ||
    (operation.action !== 'message.create' && operation.action !== 'message.dispatch') ||
    (operation.stage !== 'request' && operation.stage !== 'dispatch') ||
    (operation.action === 'message.create' && operation.stage !== 'request') ||
    (operation.action === 'message.dispatch' && operation.stage !== 'dispatch') ||
    operation.tenantId !== actor.tenantId ||
    operation.projectId !== null ||
    operation.projectScope !== 'unscoped' ||
    !isText(recipient.address) ||
    !isText(recipient.tenantId) ||
    recipient.tenantId !== actor.tenantId ||
    !isText(recipient.principalId) ||
    recipient.projectId !== null ||
    recipient.projectScope !== 'unscoped' ||
    (operation.messageId !== undefined && !isText(operation.messageId, 255)) ||
    (operation.action === 'message.dispatch' && !isText(operation.messageId, 255)) ||
    (operation.action === 'message.create' && operation.messageId !== undefined)
  )
    return null;
  return root as DirectRequest;
}

/** Hub workload-authenticated current-authority callback for direct Agent message submission. */
export function createDirectAgentCapabilityAuthorizationHandler(input: {
  getConfig: () => HubResolverConfig | undefined;
  verifyToken: VerifyHubResolverToken;
  checkCurrent?: (request: Readonly<DirectRequest>) => Promise<DirectAgentCapabilityResult | null>;
  now?: () => number;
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
    let token;
    try {
      token = await input.verifyToken(match[1], config);
    } catch {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    const scopes = typeof token.scope === 'string' ? token.scope.split(/\s+/) : [];
    if (
      token.sub !== config.subject ||
      !hasValidExpiry(token, Math.floor((input.now?.() ?? Date.now()) / 1000)) ||
      !scopes.includes('riverchat.capability.authorize')
    ) {
      res.status(403).json({ error: 'FORBIDDEN' });
      return;
    }
    const request = parseRequest(req.body);
    if (!request) {
      res.status(400).json({ error: 'INVALID_REQUEST' });
      return;
    }
    if (!input.checkCurrent) {
      res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
      return;
    }
    try {
      const result = await input.checkCurrent(Object.freeze(request));
      if (!result) {
        res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
        return;
      }
      const now = input.now?.() ?? Date.now();
      const checkedAt = result.checkedAt;
      const evidence = result.agentAuthorization;
      const expected = request.actor.agentAuthorization;
      if (
        !isText(result.policyRevision, 255) ||
        !isFreshTimestamp(checkedAt, now) ||
        !['allow', 'deny'].includes(result.decision) ||
        (result.decision === 'deny' && evidence !== null) ||
        (result.decision === 'allow' &&
          (!evidence ||
            evidence.mode !== expected.mode ||
            evidence.agentId !== expected.agentId ||
            evidence.definitionId !== expected.definitionId ||
            evidence.agentRevision !== expected.agentRevision ||
            evidence.executionId !== expected.executionId ||
            evidence.scope !== 'send' ||
            evidence.projectScope !== 'unscoped' ||
            evidence.projectId !== null ||
            evidence.principalId !== request.actor.principal.id ||
            evidence.tenantId !== request.actor.tenantId ||
            evidence.state !== 'active' ||
            evidence.checkedAt !== checkedAt))
      ) {
        res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
        return;
      }
      res.status(200).json({ ...request, ...result });
    } catch {
      res.status(503).json({ error: 'AUTHORIZATION_UNAVAILABLE' });
    }
  };
}
