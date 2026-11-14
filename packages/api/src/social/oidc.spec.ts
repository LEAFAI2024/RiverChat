import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createHash, generateKeyPairSync } from 'node:crypto';
import type { SocialMethods } from '@librechat/data-schemas';
import type { GroupState } from '../leaf/foundation/service';
import { createHubOidcJwksRouter, createHubOidcRouter } from './oidc';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const publicOrigin = 'https://riverchat.test';

function createApp(input: {
  env?: NodeJS.ProcessEnv;
  leafUser?: boolean;
  banned?: boolean;
  sessionId?: string;
  groups?: GroupState[];
  identity?: Awaited<ReturnType<SocialMethods['getSocialIdentity']>>;
  address?: Awaited<ReturnType<SocialMethods['getSocialHubAddress']>>;
}) {
  const dependencies = {
    env: input.env ?? { SOCIAL_HUB_OIDC_PRIVATE_KEY: privatePem },
    publicOrigin,
    requireAuth: (_req: express.Request, _res: express.Response, next: express.NextFunction) =>
      next(),
    checkBan: (_req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (input.banned) {
        res.status(403).json({ message: 'banned' });
        return;
      }
      next();
    },
    isLeafUser: jest.fn(() => input.leafUser ?? true),
    getNativeUserId: jest.fn(() => 'river-user-1'),
    getSessionId: jest.fn(() => input.sessionId ?? 'session-1'),
    verifyNativeBinding: jest.fn(async () => true),
    getContext: jest.fn(async () => ({
      tenantId: 'tenant-1',
      riverUserId: 'river-user-1',
      leafUserId: 'leaf-user-1',
      sessionId: 'session-1',
    })),
    refreshGroups: jest.fn(async () => undefined),
    listGroups: jest.fn(
      async () =>
        input.groups ??
        ([
          { groupId: 'group-1', state: 'FRESH' },
          { groupId: 'group-2', state: 'FRESH' },
        ] as GroupState[]),
    ),
    getSocialIdentity: jest.fn(async () =>
      input.identity === undefined
        ? { userId: 'river-user-1', openIMUserId: 'im-user-1', state: 'active' as const }
        : input.identity,
    ),
    getSocialHubAddress: jest.fn(async () =>
      input.address === undefined
        ? {
            tenantId: 'tenant-1',
            hubAddress: 'person:one',
            openIMUserId: 'im-user-1',
            status: 'active' as const,
            createdBy: 'river-user-1',
          }
        : input.address,
    ),
    logFailure: jest.fn(),
  };
  const app = express();
  app.use(express.json());
  app.use('/oidc', createHubOidcRouter(dependencies));
  return { app, dependencies };
}

describe('RiverChat Hub OIDC issuer', () => {
  test('publishes a JWKS-only service verifier without exposing the human token endpoint', async () => {
    const app = express();
    app.use('/oidc', createHubOidcJwksRouter({ env: { SOCIAL_HUB_OIDC_PRIVATE_KEY: privatePem } }));

    const response = await request(app).get('/oidc/jwks').expect(200);
    expect(response.body.keys).toHaveLength(1);
    expect(response.body.keys[0]).toMatchObject({ kty: 'RSA', alg: 'RS256', use: 'sig' });
    expect(response.body.keys[0]).not.toHaveProperty('d');
    await request(app).post('/oidc/token').expect(404);
  });

  test('reports missing signing configuration from the JWKS-only service router', async () => {
    const app = express();
    app.use('/oidc', createHubOidcJwksRouter({ env: {} }));

    const response = await request(app).get('/oidc/jwks').expect(503);
    expect(response.body).toEqual({ error_code: 'HUB_OIDC_NOT_CONFIGURED' });
  });

  test('does not issue a token when the exact native session binding is absent or unavailable', async () => {
    const { app, dependencies } = createApp({});
    dependencies.verifyNativeBinding.mockResolvedValueOnce(false);
    await request(app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(401);
    expect(dependencies.getContext).not.toHaveBeenCalled();
    dependencies.verifyNativeBinding.mockRejectedValueOnce(new Error('authority unavailable'));
    await request(app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(503);
    expect(dependencies.getContext).not.toHaveBeenCalled();
  });

  test('rechecks native session after group refresh before issuing', async () => {
    const { app, dependencies } = createApp({});
    dependencies.verifyNativeBinding.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await request(app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(401);
    expect(dependencies.refreshGroups).toHaveBeenCalledTimes(1);
    expect(dependencies.verifyNativeBinding).toHaveBeenCalledTimes(2);
  });

  test('rechecks the Social identity and address after group refresh before issuing', async () => {
    const revokedIdentity = createApp({});
    revokedIdentity.dependencies.getSocialIdentity
      .mockResolvedValueOnce({
        userId: 'river-user-1',
        openIMUserId: 'im-user-1',
        state: 'active',
      })
      .mockResolvedValueOnce(null);
    await request(revokedIdentity.app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(403, { success: false, error_code: 'SOCIAL_IDENTITY_NOT_AUTHORIZED' });

    const revokedAddress = createApp({});
    revokedAddress.dependencies.getSocialHubAddress
      .mockResolvedValueOnce({
        tenantId: 'tenant-1',
        hubAddress: 'person:one',
        openIMUserId: 'im-user-1',
        status: 'active',
        createdBy: 'river-user-1',
      })
      .mockResolvedValueOnce(null);
    await request(revokedAddress.app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(403, { success: false, error_code: 'SOCIAL_IDENTITY_NOT_AUTHORIZED' });
    expect(revokedAddress.dependencies.getSocialHubAddress).toHaveBeenCalledTimes(2);
  });
  test('denies banned users a token while leaving JWKS available', async () => {
    const { app, dependencies } = createApp({ banned: true });
    await request(app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(403);
    expect(dependencies.getContext).not.toHaveBeenCalled();
    await request(app).get('/oidc/jwks').expect(200);
  });
  test('publishes only the public signing key and derives the matching key id', async () => {
    const { app } = createApp({});
    const response = await request(app).get('/oidc/jwks').expect(200);
    expect(response.body.keys).toHaveLength(1);
    expect(response.body.keys[0]).toMatchObject({ kty: 'RSA', alg: 'RS256', use: 'sig' });
    expect(response.body.keys[0]).toHaveProperty('kid');
    expect(response.body.keys[0]).not.toHaveProperty('d');
    expect(response.body.keys[0]).not.toHaveProperty('p');
  });

  test('issues a thirty-minute token from the authenticated identity and fresh LEAF Groups', async () => {
    const { app, dependencies } = createApp({});
    const response = await request(app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(200);
    expect(response.body).toMatchObject({ expires_in: 30 * 60, token_type: 'Bearer' });
    const claims = jwt.verify(response.body.access_token, publicPem, {
      algorithms: ['RS256'],
      audience: 'leaf-messenger-hub',
      issuer: 'urn:leaf:riverchat-social',
    }) as jwt.JwtPayload;
    expect(claims).toMatchObject({
      sub: 'river-user-1',
      tenant_id: 'tenant-1',
      hub_address: 'person:one',
      session_ref_hash: createHash('sha256').update('session-1', 'utf8').digest('hex'),
      project_ids: ['group-1', 'group-2'],
      hub_principal_id: 'river-user-1',
      hub_principal_type: 'person',
      hub_organization_scope: 'unscoped',
    });
    expect(claims).not.toHaveProperty('hub_owner_id');
    expect(claims).not.toHaveProperty('hub_organization_id');
    expect(claims.exp! - claims.iat!).toBe(30 * 60);
    expect(claims.session_ref_hash).not.toBe('session-1');
    expect(dependencies.getSocialHubAddress).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      hubAddress: 'person:one',
    });
    expect(dependencies.refreshGroups).toHaveBeenCalledTimes(1);
  });

  test('rejects a session reference that differs from the validated context', async () => {
    const { app, dependencies } = createApp({ sessionId: 'different-session' });
    await request(app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(401, { success: false, error_code: 'SESSION_INVALID' });
    expect(dependencies.refreshGroups).not.toHaveBeenCalled();
  });

  test('issues a typed person token for an explicitly verified empty group list', async () => {
    const { app, dependencies } = createApp({ groups: [] });
    const response = await request(app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(200);
    const claims = jwt.verify(response.body.access_token, publicPem) as jwt.JwtPayload;
    expect(claims).toMatchObject({
      project_ids: [],
      hub_principal_id: 'river-user-1',
      hub_principal_type: 'person',
      hub_organization_scope: 'unscoped',
    });
    expect(dependencies.refreshGroups).toHaveBeenCalledTimes(1);
    dependencies.refreshGroups.mockRejectedValueOnce(new Error('group source unavailable'));
    await request(app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(503, { success: false, error_code: 'HUB_OIDC_ISSUANCE_FAILED' });
  });

  test('rejects caller-selected group scopes and non-LEAF accounts', async () => {
    const { app, dependencies } = createApp({});
    await request(app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one', projectIds: ['another-group'] })
      .expect(400, { success: false, error_code: 'INVALID_HUB_ADDRESS' });
    expect(dependencies.getContext).not.toHaveBeenCalled();

    const nonLeaf = createApp({ leafUser: false });
    await request(nonLeaf.app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(403, { success: false, error_code: 'LEAF_IDENTITY_REQUIRED' });
    expect(nonLeaf.dependencies.getContext).not.toHaveBeenCalled();
  });

  test('rejects token requests without the configured RiverChat origin', async () => {
    const { app, dependencies } = createApp({});
    await request(app)
      .post('/oidc/token')
      .send({ hubAddress: 'person:one' })
      .expect(403, { success: false, error_code: 'ORIGIN_REJECTED' });
    expect(dependencies.getContext).not.toHaveBeenCalled();
  });

  test('rejects stale Group scope and mismatched OpenIM identity mappings', async () => {
    const stale = createApp({ groups: [{ groupId: 'group-1', state: 'CACHED' } as GroupState] });
    await request(stale.app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(403, { success: false, error_code: 'LEAF_GROUP_SCOPE_NOT_FRESH' });
    expect(stale.dependencies.refreshGroups).toHaveBeenCalledTimes(1);
    expect(stale.dependencies.listGroups).toHaveBeenCalledTimes(1);

    const mismatch = createApp({
      address: {
        tenantId: 'tenant-1',
        hubAddress: 'person:one',
        openIMUserId: 'different-im-user',
        status: 'active',
        createdBy: 'river-user-1',
      },
    });
    await request(mismatch.app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(403, { success: false, error_code: 'SOCIAL_IDENTITY_NOT_AUTHORIZED' });
    expect(mismatch.dependencies.refreshGroups).not.toHaveBeenCalled();
  });

  test('rejects a lookup result for a different user, tenant or Hub address', async () => {
    const cases = [
      { identity: { userId: 'other', openIMUserId: 'im-user-1', state: 'active' as const } },
      {
        address: {
          tenantId: 'other',
          hubAddress: 'person:one',
          openIMUserId: 'im-user-1',
          status: 'active' as const,
          createdBy: 'other',
        },
      },
      {
        address: {
          tenantId: 'tenant-1',
          hubAddress: 'person:other',
          openIMUserId: 'im-user-1',
          status: 'active' as const,
          createdBy: 'other',
        },
      },
    ];
    for (const input of cases) {
      const { app, dependencies } = createApp(input);
      await request(app)
        .post('/oidc/token')
        .set('Origin', publicOrigin)
        .send({ hubAddress: 'person:one' })
        .expect(403, { success: false, error_code: 'SOCIAL_IDENTITY_NOT_AUTHORIZED' });
      expect(dependencies.refreshGroups).not.toHaveBeenCalled();
    }
  });

  test('fails closed when the signing key or required Social lookup is unavailable', async () => {
    const noKey = createApp({ env: {} });
    await request(noKey.app)
      .get('/oidc/jwks')
      .expect(503, { error_code: 'HUB_OIDC_NOT_CONFIGURED' });
    await request(noKey.app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(503, { success: false, error_code: 'HUB_OIDC_NOT_CONFIGURED' });
    expect(noKey.dependencies.getContext).not.toHaveBeenCalled();

    const noAddress = createApp({ address: null });
    await request(noAddress.app)
      .post('/oidc/token')
      .set('Origin', publicOrigin)
      .send({ hubAddress: 'person:one' })
      .expect(403, { success: false, error_code: 'SOCIAL_IDENTITY_NOT_AUTHORIZED' });
    expect(noAddress.dependencies.refreshGroups).not.toHaveBeenCalled();
  });
});
