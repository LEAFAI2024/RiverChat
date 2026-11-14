import jwt from 'jsonwebtoken';
import { generateKeyPairSync } from 'node:crypto';
import type { Request, Response } from 'express';
import {
  createHubAddressResolverHandler,
  getHubResolverConfig,
  verifyHubResolverToken,
} from './resolver';

const config = {
  issuer: 'urn:leaf:messenger-hub',
  audience: 'riverchat-social-resolver',
  publicKey: generateKeyPairSync('rsa', { modulusLength: 2048 })
    .publicKey.export({ type: 'spki', format: 'pem' })
    .toString(),
  subject: 'leaf-messenger-hub',
};

function invoke(input: {
  body?: unknown;
  authorization?: string;
  getConfig?: typeof config | undefined;
  payload?: Record<string, unknown>;
  addressResult?: { openIMUserId: string } | null;
}) {
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    setHeader: jest.fn(),
  } as unknown as Response;
  const db = {
    getActiveSocialHubAddress: jest.fn().mockResolvedValue(input.addressResult ?? null),
  };
  const issuedAt = Math.floor(Date.now() / 1000);
  const verifyToken = jest.fn().mockResolvedValue(
    input.payload ?? {
      sub: config.subject,
      iat: issuedAt,
      exp: issuedAt + 30 * 60,
      scope: 'riverchat.identity.resolve',
    },
  );
  const handler = createHubAddressResolverHandler({
    db,
    getConfig: () =>
      Object.prototype.hasOwnProperty.call(input, 'getConfig') ? input.getConfig : config,
    verifyToken,
    logError: jest.fn(),
  });
  const req = {
    get: jest.fn(() => input.authorization),
    body: input.body ?? {
      tenantId: 'tenant-a',
      address: 'opaque:hub:address',
      direction: 'recipient',
    },
  } as unknown as Request;
  return { result: handler(req, res, jest.fn()), res, db, verifyToken };
}

describe('Hub identity resolver', () => {
  it('verifies Hub RS256 tokens against the configured public key and fixed claims', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const token = jwt.sign({ scope: 'riverchat.identity.resolve' }, privateKey, {
      algorithm: 'RS256',
      audience: config.audience,
      expiresIn: 30 * 60,
      issuer: config.issuer,
      subject: config.subject,
    });

    await expect(
      verifyHubResolverToken(token, {
        ...config,
        publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      }),
    ).resolves.toMatchObject({ sub: config.subject, scope: 'riverchat.identity.resolve' });
    await expect(
      verifyHubResolverToken(token, {
        ...config,
        audience: 'wrong-audience',
        publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      }),
    ).rejects.toThrow();
  });

  it('stays disabled until the Hub verification public key is supplied', async () => {
    const result = invoke({ authorization: 'Bearer token', getConfig: undefined });
    await result.result;
    expect(result.res.status).toHaveBeenCalledWith(503);
    expect(result.verifyToken).not.toHaveBeenCalled();
  });

  it('validates authenticated service claims before performing exact tenant-scoped lookup', async () => {
    const result = invoke({
      authorization: 'Bearer valid-token',
      addressResult: { openIMUserId: 'rc_opaque123' },
    });
    await result.result;
    expect(result.db.getActiveSocialHubAddress).toHaveBeenCalledWith({
      tenantId: 'tenant-a',
      hubAddress: 'opaque:hub:address',
    });
    expect(result.res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(result.res.status).toHaveBeenCalledWith(200);
    expect(result.res.json).toHaveBeenCalledWith({ userId: 'rc_opaque123' });
  });

  it('does not query the registry for a wrong subject or expired token', async () => {
    for (const payload of [
      {
        sub: 'other-service',
        iat: Date.now() / 1000,
        exp: Date.now() / 1000 + 60,
        scope: 'riverchat.identity.resolve',
      },
      { sub: config.subject, iat: 0, exp: 1, scope: 'riverchat.identity.resolve' },
      {
        sub: config.subject,
        iat: Date.now() / 1000,
        exp: Date.now() / 1000 + 30 * 60 + 1,
        scope: 'riverchat.identity.resolve',
      },
      {
        sub: config.subject,
        iat: Date.now() / 1000,
        exp: Date.now() / 1000 + 60,
        scope: 'other.scope',
      },
    ]) {
      const result = invoke({ authorization: 'Bearer valid-token', payload });
      await result.result;
      expect(result.res.status).toHaveBeenCalledWith(403);
      expect(result.db.getActiveSocialHubAddress).not.toHaveBeenCalled();
    }
  });

  it('returns 404 without revealing unregistered address details', async () => {
    const result = invoke({ authorization: 'Bearer valid-token' });
    await result.result;
    expect(result.res.status).toHaveBeenCalledWith(404);
    expect(result.res.json).toHaveBeenCalledWith({ error: 'IDENTITY_NOT_FOUND' });
  });

  it('requires tenant, exact address, and a valid direction', async () => {
    const result = invoke({
      authorization: 'Bearer valid-token',
      body: { tenantId: 'tenant-a', address: 'opaque:hub:address', direction: 'both' },
    });
    await result.result;
    expect(result.res.status).toHaveBeenCalledWith(400);
    expect(result.db.getActiveSocialHubAddress).not.toHaveBeenCalled();
  });

  it('builds verifier config from the Hub public key without an external issuer service', () => {
    expect(getHubResolverConfig({})).toBeUndefined();
    expect(
      getHubResolverConfig({
        SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY: config.publicKey,
      } as NodeJS.ProcessEnv),
    ).toEqual(config);
    expect(
      getHubResolverConfig({
        SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY:
          '-----BEGIN PUBLIC KEY-----\\ninvalid\\n-----END PUBLIC KEY-----',
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });
});
