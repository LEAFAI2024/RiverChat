import jwt from 'jsonwebtoken';

export const AGENT_TRIGGER_SCOPE = 'agent_trigger';

type AgentTriggerRequest = {
  headers?: Record<string, string | string[] | undefined>;
  _isAgentTrigger?: boolean;
  _socialContinuationClaim?: SocialContinuationClaim;
  _socialContinuationProof?: SocialContinuationExecutionProof;
};

export type SocialContinuationClaim = {
  userId: string;
  agentId: string;
  deliveryKey: string;
  claimToken: string;
};

export type SocialContinuationExecutionProof = SocialContinuationClaim & {
  tenantId: string;
  conversationId: string;
  parentMessageId: string;
  hubMessageId: string;
};

/**
 * Generate a short-lived JWT token.
 * @param {String} userId - The ID of the user.
 * @param {String} [expireIn='5m'] - The expiration time for the token.
 * @returns {String} - The generated JWT token.
 */
export const generateShortLivedToken = (userId: string, expireIn: string = '5m'): string => {
  return jwt.sign({ id: userId }, process.env.JWT_SECRET!, {
    expiresIn: expireIn,
    algorithm: 'HS256',
  });
};

/** Mint the server-only identity used by durable agent trigger admission. */
export const generateAgentTriggerToken = (
  userId: string,
  expireIn: string = '60s',
  socialAgentId?: string,
): string => {
  return jwt.sign(
    {
      id: userId,
      scope: AGENT_TRIGGER_SCOPE,
      ...(socialAgentId && { social_agent_id: socialAgentId }),
    },
    process.env.JWT_SECRET!,
    {
      expiresIn: expireIn,
      algorithm: 'HS256',
    },
  );
};

/** Server-only Social continuation proof, bound to the queue lease that minted it. */
export function generateSocialContinuationToken(
  userId: string,
  admission: { agentId: string; deliveryKey: string; claimToken: string },
  expireIn = '60s',
): string {
  if (
    [userId, admission.agentId, admission.deliveryKey, admission.claimToken].some(
      (value) =>
        typeof value !== 'string' || !value || value.length > 256 || value.trim() !== value,
    )
  )
    throw new Error('SOCIAL_CONTINUATION_TOKEN_INVALID');
  return jwt.sign(
    { id: userId, scope: AGENT_TRIGGER_SCOPE, social_continuation: { ...admission } },
    process.env.JWT_SECRET!,
    { expiresIn: expireIn, algorithm: 'HS256' },
  );
}

/** This proves only server issuance; current lease, message, user and access still require checks. */
export function getSocialContinuationClaim(
  req?: AgentTriggerRequest,
): SocialContinuationClaim | undefined {
  if (req?.headers?.['x-lc-agent-trigger'] !== '1') return undefined;
  const auth = req.headers.authorization;
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return undefined;
  try {
    const payload = jwt.verify(auth.slice(7), process.env.JWT_SECRET!, { algorithms: ['HS256'] });
    if (
      typeof payload !== 'object' ||
      payload.scope !== AGENT_TRIGGER_SCOPE ||
      !payload.social_continuation ||
      typeof payload.social_continuation !== 'object'
    )
      return undefined;
    const { agentId, deliveryKey, claimToken } = payload.social_continuation;
    const userId = payload.id;
    if (
      [userId, agentId, deliveryKey, claimToken].some(
        (value) =>
          typeof value !== 'string' || !value || value.length > 256 || value.trim() !== value,
      )
    )
      return undefined;
    return { userId, agentId, deliveryKey, claimToken };
  } catch {
    return undefined;
  }
}

/** Social admission must come from the signed server-issued trigger token. */
export const getSocialAgentTriggerId = (req?: AgentTriggerRequest): string | undefined => {
  const continuation = getSocialContinuationClaim(req);
  if (continuation) return continuation.agentId;
  if (req?.headers?.['x-lc-agent-trigger'] !== '1') return undefined;
  const auth = req?.headers?.authorization;
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return undefined;
  try {
    const payload = jwt.verify(auth.slice(7), process.env.JWT_SECRET!, { algorithms: ['HS256'] });
    return typeof payload === 'object' &&
      payload.scope === AGENT_TRIGGER_SCOPE &&
      typeof payload.social_agent_id === 'string' &&
      payload.social_agent_id.length > 0
      ? payload.social_agent_id
      : undefined;
  } catch {
    return undefined;
  }
};

/** Request-local identity captured by the authenticated agent route. */
export const getAdmittedSocialContinuationClaim = (
  req?: AgentTriggerRequest,
): SocialContinuationClaim | undefined => req?._socialContinuationClaim;

/** Proof installed only after the durable delivery and current Leaf authority are verified. */
export const getAdmittedSocialContinuationProof = (
  req?: AgentTriggerRequest,
): SocialContinuationExecutionProof | undefined => req?._socialContinuationProof;

/** Verify the signed trigger scope together with its explicit transport marker. */
export const isAgentTriggerRequest = (req?: AgentTriggerRequest): boolean => {
  if (req?.headers?.['x-lc-agent-trigger'] !== '1') {
    return false;
  }
  const auth = req.headers.authorization;
  const token = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : undefined;
  if (token == null) {
    return false;
  }
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET!, { algorithms: ['HS256'] });
    return typeof payload === 'object' && payload.scope === AGENT_TRIGGER_SCOPE;
  } catch {
    return false;
  }
};

/** Skip the shared loopback IP bucket while retaining per-user and concurrency limits. */
export const exemptAgentTriggerFromIpLimiter = (req?: AgentTriggerRequest): boolean =>
  typeof req?._isAgentTrigger === 'boolean' ? req._isAgentTrigger : isAgentTriggerRequest(req);
