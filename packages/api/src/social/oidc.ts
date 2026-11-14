import jwt from 'jsonwebtoken';
import { Router } from 'express';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import type { SocialMethods } from '@librechat/data-schemas';
import type { Request, RequestHandler } from 'express';
import type { GroupState } from '../leaf/foundation/service';
import type { AuthContext } from '../leaf/foundation/types';
import { FoundationError } from '../leaf/foundation/types';

const HUB_OIDC_ISSUER = 'urn:leaf:riverchat-social';
const HUB_OIDC_AUDIENCE = 'leaf-messenger-hub';
const HUB_OIDC_TOKEN_LIFETIME_SECONDS = 30 * 60;

type HubOidcKey = {
  keyId: string;
  privateKey: ReturnType<typeof createPrivateKey>;
  publicJwk: Record<string, unknown>;
};

export type HubOidcRouterOptions = {
  env: NodeJS.ProcessEnv;
  publicOrigin: string;
  requireAuth: RequestHandler;
  checkBan: RequestHandler;
  isLeafUser: (request: Request) => boolean;
  getNativeUserId: (request: Request) => string;
  getSessionId: (request: Request) => string | undefined;
  verifyNativeBinding?: (
    request: Request,
    userId: string,
    leafSessionId: string,
  ) => Promise<boolean>;
  getContext: (userId: string, sessionId: string) => Promise<AuthContext>;
  /** Must verify the current upstream membership list, including an explicitly empty list. */
  refreshGroups: (context: AuthContext) => Promise<void>;
  listGroups: (context: AuthContext) => Promise<GroupState[]>;
  getSocialIdentity?: SocialMethods['getSocialIdentity'];
  getSocialHubAddress?: SocialMethods['getSocialHubAddress'];
  logFailure: (code: string) => void;
};

/** Publishes only the Hub verification key for service-to-service assertions. */
export function createHubOidcJwksRouter(options: Pick<HubOidcRouterOptions, 'env'>): Router {
  const router = Router();
  router.get('/jwks', createHubOidcJwksHandler(options.env));
  return router;
}

export function createHubOidcRouter(options: HubOidcRouterOptions): Router {
  const router = Router();
  router.get('/jwks', createHubOidcJwksHandler(options.env));

  router.post('/token', options.requireAuth, options.checkBan, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.get('origin') !== options.publicOrigin) {
      res.status(403).json({ success: false, error_code: 'ORIGIN_REJECTED' });
      return;
    }
    const key = getHubOidcKey(options.env);
    if (!key) {
      res.status(503).json({ success: false, error_code: 'HUB_OIDC_NOT_CONFIGURED' });
      return;
    }
    if (!options.isLeafUser(req)) {
      res.status(403).json({ success: false, error_code: 'LEAF_IDENTITY_REQUIRED' });
      return;
    }
    const { getSocialIdentity, getSocialHubAddress } = options;
    if (!getSocialIdentity || !getSocialHubAddress) {
      res.status(503).json({ success: false, error_code: 'SOCIAL_IDENTITY_STORE_UNAVAILABLE' });
      return;
    }

    const hubAddress = parseHubAddress(req.body);
    if (!hubAddress) {
      res.status(400).json({ success: false, error_code: 'INVALID_HUB_ADDRESS' });
      return;
    }

    try {
      const userId = options.getNativeUserId(req);
      const sessionId = options.getSessionId(req);
      if (!sessionId) throw new FoundationError('SESSION_INVALID');
      if (!options.verifyNativeBinding) throw new Error('NATIVE_BINDING_VERIFIER_UNAVAILABLE');
      if (!(await options.verifyNativeBinding(req, userId, sessionId))) {
        throw new FoundationError('SESSION_INVALID');
      }
      const context = await options.getContext(userId, sessionId);
      if (context.riverUserId !== userId || context.sessionId !== sessionId) {
        throw new FoundationError('SESSION_INVALID');
      }

      const readBinding = async () => {
        const [identity, address] = await Promise.all([
          getSocialIdentity(userId),
          getSocialHubAddress({ tenantId: context.tenantId, hubAddress }),
        ]);
        if (
          !identity ||
          identity.state !== 'active' ||
          identity.userId !== userId ||
          !address ||
          address.status !== 'active' ||
          address.tenantId !== context.tenantId ||
          address.hubAddress !== hubAddress ||
          address.openIMUserId !== identity.openIMUserId
        )
          return null;
        return address.openIMUserId;
      };
      const openIMUserId = await readBinding();
      if (!openIMUserId) {
        res.status(403).json({ success: false, error_code: 'SOCIAL_IDENTITY_NOT_AUTHORIZED' });
        return;
      }

      await options.refreshGroups(context);
      const groups = await options.listGroups(context);
      if (groups.some((group) => group.state !== 'FRESH')) {
        res.status(403).json({ success: false, error_code: 'LEAF_GROUP_SCOPE_NOT_FRESH' });
        return;
      }

      // Group refresh may take time; do not issue after the original session was revoked meanwhile.
      if (!(await options.verifyNativeBinding(req, userId, sessionId))) {
        throw new FoundationError('SESSION_INVALID');
      }
      if ((await readBinding()) !== openIMUserId) {
        res.status(403).json({ success: false, error_code: 'SOCIAL_IDENTITY_NOT_AUTHORIZED' });
        return;
      }

      const accessToken = jwt.sign(
        {
          hub_address: hubAddress,
          session_ref_hash: createHash('sha256').update(sessionId, 'utf8').digest('hex'),
          tenant_id: context.tenantId,
          project_ids: groups.map((group) => group.groupId),
          hub_principal_id: userId,
          hub_principal_type: 'person',
          // No organization registry is checked here; unscoped makes no affiliation claim.
          hub_organization_scope: 'unscoped',
        },
        key.privateKey,
        {
          algorithm: 'RS256',
          audience: HUB_OIDC_AUDIENCE,
          expiresIn: HUB_OIDC_TOKEN_LIFETIME_SECONDS,
          issuer: HUB_OIDC_ISSUER,
          keyid: key.keyId,
          subject: userId,
        },
      );
      res.status(200).json({
        access_token: accessToken,
        expires_in: HUB_OIDC_TOKEN_LIFETIME_SECONDS,
        token_type: 'Bearer',
      });
    } catch (error) {
      const code =
        error instanceof FoundationError && error.code === 'SESSION_INVALID'
          ? 'SESSION_INVALID'
          : 'HUB_OIDC_ISSUANCE_FAILED';
      try {
        options.logFailure(code);
      } catch {
        // Logging failure must not change the authorization result.
      }
      const status = code === 'SESSION_INVALID' ? 401 : 503;
      res.status(status).json({ success: false, error_code: code });
    }
  });

  return router;
}

function createHubOidcJwksHandler(env: NodeJS.ProcessEnv): RequestHandler {
  return (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const key = getHubOidcKey(env);
    if (!key) {
      res.status(503).json({ error_code: 'HUB_OIDC_NOT_CONFIGURED' });
      return;
    }
    res.status(200).json({
      keys: [{ ...key.publicJwk, alg: 'RS256', kid: key.keyId, use: 'sig' }],
    });
  };
}

function parseHubAddress(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return undefined;
  const input = body as Record<string, unknown>;
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== 'hubAddress') return undefined;
  const value = input.hubAddress;
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 ? value : undefined;
}

export function getHubOidcKey(env: NodeJS.ProcessEnv): HubOidcKey | undefined {
  const encodedPrivateKey = env.SOCIAL_HUB_OIDC_PRIVATE_KEY;
  if (!encodedPrivateKey) return undefined;
  try {
    const privateKey = createPrivateKey(encodedPrivateKey.replace(/\\n/g, '\n'));
    if (
      privateKey.type !== 'private' ||
      privateKey.asymmetricKeyType !== 'rsa' ||
      (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
    ) {
      return undefined;
    }
    const exported = createPublicKey(privateKey).export({ format: 'jwk' });
    const { e, kty, n } = exported;
    if (typeof e !== 'string' || kty !== 'RSA' || typeof n !== 'string') return undefined;
    const thumbprint = JSON.stringify({ e, kty, n });
    const keyId = createHash('sha256').update(thumbprint).digest('base64url');
    return {
      keyId,
      privateKey,
      publicJwk: { e, kty, n },
    };
  } catch {
    return undefined;
  }
}
