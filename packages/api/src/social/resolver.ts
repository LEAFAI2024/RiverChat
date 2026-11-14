import jwt from 'jsonwebtoken';
import { createPublicKey } from 'node:crypto';
import type { JwtPayload, VerifyOptions } from 'jsonwebtoken';
import type { SocialMethods } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';

const HUB_RESOLVER_ISSUER = 'urn:leaf:messenger-hub';
const HUB_RESOLVER_AUDIENCE = 'riverchat-social-resolver';
const HUB_RESOLVER_SCOPE = 'riverchat.identity.resolve';
const HUB_RESOLVER_TOKEN_LIFETIME_SECONDS = 30 * 60;

export type HubResolverConfig = {
  audience: string;
  issuer: string;
  publicKey: string;
  subject: string;
};

export function getHubResolverConfig(env: NodeJS.ProcessEnv): HubResolverConfig | undefined {
  const { SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY } = env;
  if (!SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY) {
    return undefined;
  }
  const publicKey = SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY.replace(/\\n/g, '\n');
  try {
    const parsedKey = createPublicKey(publicKey);
    if (
      parsedKey.asymmetricKeyType !== 'rsa' ||
      (parsedKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
    ) {
      return undefined;
    }
  } catch {
    return undefined;
  }
  return {
    issuer: HUB_RESOLVER_ISSUER,
    audience: HUB_RESOLVER_AUDIENCE,
    publicKey,
    subject: 'leaf-messenger-hub',
  };
}

export type VerifyHubResolverToken = (
  token: string,
  config: HubResolverConfig,
) => Promise<JwtPayload>;

export function verifyHubResolverToken(
  token: string,
  config: HubResolverConfig,
): Promise<JwtPayload> {
  return new Promise((resolve, reject) => {
    const options: VerifyOptions = {
      algorithms: ['RS256'],
      audience: config.audience,
      issuer: config.issuer,
    };
    jwt.verify(token, config.publicKey, options, (error, payload) => {
      if (error != null || payload == null || typeof payload === 'string') {
        reject(error ?? new Error('Invalid Hub resolver token payload'));
        return;
      }
      resolve(payload);
    });
  });
}

export type HubResolverRequest = {
  tenantId: string;
  address: string;
  direction: 'sender' | 'recipient';
};

function parseRequest(body: unknown): HubResolverRequest | null {
  if (typeof body !== 'object' || body === null) return null;
  const input = body as Record<string, unknown>;
  if (
    typeof input.tenantId !== 'string' ||
    input.tenantId.length === 0 ||
    input.tenantId.length > 255 ||
    typeof input.address !== 'string' ||
    input.address.length === 0 ||
    input.address.length > 1024 ||
    (input.direction !== 'sender' && input.direction !== 'recipient')
  ) {
    return null;
  }
  return {
    tenantId: input.tenantId,
    address: input.address,
    direction: input.direction,
  };
}

export function hasValidExpiry(payload: JwtPayload, nowSeconds: number): boolean {
  return (
    typeof payload.iat === 'number' &&
    payload.iat <= nowSeconds &&
    typeof payload.exp === 'number' &&
    payload.exp > nowSeconds &&
    payload.exp > payload.iat &&
    payload.exp - payload.iat <= HUB_RESOLVER_TOKEN_LIFETIME_SECONDS
  );
}

export function createHubAddressResolverHandler(input: {
  db: Pick<SocialMethods, 'getActiveSocialHubAddress'>;
  getConfig: () => HubResolverConfig | undefined;
  verifyToken: VerifyHubResolverToken;
  logError: (message: string) => void;
}): RequestHandler {
  return async (req, res) => {
    const config = input.getConfig();
    if (!config || !config.issuer || !config.audience || !config.publicKey || !config.subject) {
      res.status(503).json({ error: 'SOCIAL_RESOLVER_NOT_CONFIGURED' });
      return;
    }

    const authorization = req.get('authorization');
    const match = authorization?.match(/^Bearer\s+(\S+)$/i);
    if (!match) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }

    let payload: JwtPayload;
    try {
      payload = await input.verifyToken(match[1], config);
    } catch {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    const grantedScopes = typeof payload.scope === 'string' ? payload.scope.split(/\s+/) : [];
    if (
      payload.sub !== config.subject ||
      !hasValidExpiry(payload, Math.floor(Date.now() / 1000)) ||
      !grantedScopes.includes(HUB_RESOLVER_SCOPE)
    ) {
      res.status(403).json({ error: 'FORBIDDEN' });
      return;
    }

    const request = parseRequest(req.body);
    if (!request) {
      res.status(400).json({ error: 'INVALID_REQUEST' });
      return;
    }

    try {
      const address = await input.db.getActiveSocialHubAddress({
        tenantId: request.tenantId,
        hubAddress: request.address,
      });
      if (!address) {
        res.status(404).json({ error: 'IDENTITY_NOT_FOUND' });
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ userId: address.openIMUserId });
    } catch {
      input.logError('Social Hub address lookup failed');
      res.status(500).json({ error: 'IDENTITY_LOOKUP_FAILED' });
    }
  };
}
