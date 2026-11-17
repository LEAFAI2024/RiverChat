import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { generateKeyPairSync } from 'node:crypto';
import type { HubV2AuthorizationRequest } from './authorizationV2';
import type { GroupState } from '../leaf/foundation/service';
import { createSocialHubRouter } from './hub';
import { createHubOidcRouter } from './oidc';

const issuerKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const resolverKeys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicOrigin = 'https://riverchat.test';
const tenantId = 'leaf-hub-staging';
const projectId = 'hub-openim-poc';
const issuerPrivateKey = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const syntheticMappings = [
  {
    riverUserId: 'river-user-a',
    hubAddress: 'agent:leaf-hub-staging:hub-a:master',
    openIMUserId: 'poc20261105hubA',
  },
  {
    riverUserId: 'river-user-b',
    hubAddress: 'agent:leaf-hub-staging:hub-b:master',
    openIMUserId: 'poc20261105hubB',
  },
] as const;

const resolverPrivateKey = resolverKeys.privateKey;
const resolverPublicKey = resolverKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();

function createApp(userIndex = 0) {
  const selected = syntheticMappings[userIndex];
  if (!selected) throw new Error('Synthetic Social mapping fixture is missing');
  const identity = {
    userId: selected.riverUserId,
    openIMUserId: selected.openIMUserId,
    state: 'active' as const,
  };
  const selectedAddress = {
    tenantId,
    hubAddress: selected.hubAddress,
    openIMUserId: selected.openIMUserId,
    status: 'active' as const,
    createdBy: selected.riverUserId,
  };
  const db = {
    getSocialIdentity: jest.fn(async (userId: string) =>
      userId === identity.userId ? identity : null,
    ),
    getSocialHubAddress: jest.fn(async (input: { tenantId: string; hubAddress: string }) =>
      input.tenantId === tenantId && input.hubAddress === selectedAddress.hubAddress
        ? selectedAddress
        : null,
    ),
    getActiveSocialHubAddress: jest.fn(async (input: { tenantId: string; hubAddress: string }) =>
      input.tenantId === tenantId && input.hubAddress === selectedAddress.hubAddress
        ? selectedAddress
        : null,
    ),
  };
  const env: NodeJS.ProcessEnv = {
    SOCIAL_HUB_OIDC_PRIVATE_KEY: issuerPrivateKey,
    SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY: resolverPublicKey,
  };
  const oidcRouter = createHubOidcRouter({
    env,
    publicOrigin,
    requireAuth: (_req, _res, next) => next(),
    checkBan: (_req, _res, next) => next(),
    isLeafUser: () => true,
    getNativeUserId: () => selected.riverUserId,
    getSessionId: () => 'leaf-session-id',
    verifyNativeBinding: async () => true,
    getContext: async () => ({
      tenantId,
      riverUserId: selected.riverUserId,
      leafUserId: `leaf-${selected.riverUserId}`,
      sessionId: 'leaf-session-id',
    }),
    refreshGroups: async () => undefined,
    listGroups: async () => [{ groupId: projectId, state: 'FRESH' }] as GroupState[],
    getSocialIdentity: db.getSocialIdentity,
    getSocialHubAddress: db.getSocialHubAddress,
    logFailure: jest.fn(),
  });

  const app = express();
  app.use(express.json());
  app.use(
    '/api/social',
    createSocialHubRouter({
      db,
      env,
      oidcRouter,
      logError: jest.fn(),
    }),
  );
  return { app, db };
}

function signResolverToken(claims: Record<string, unknown> = {}) {
  return jwt.sign({ scope: 'riverchat.identity.resolve', ...claims }, resolverPrivateKey, {
    algorithm: 'RS256',
    audience: 'riverchat-social-resolver',
    expiresIn: 30 * 60,
    issuer: 'urn:leaf:messenger-hub',
    subject: 'leaf-messenger-hub',
  });
}

describe('RiverChat Hub routes', () => {
  test('Agent receive route authenticates Hub and stays unavailable without live authority', async () => {
    const { app } = createApp();
    const body = {
      action: 'message.agent_receive',
      binding: {
        agentDefinitionId: 'definition',
        agentInstanceId: 'instance',
        delegationId: 'grant',
        messageId: 'message',
        organizationId: null,
        organizationScope: 'individual',
        ownerUserId: 'canonical-owner',
        principalId: 'hub-agent',
        principalType: 'agent',
        projectId: null,
        projectScope: 'individual',
        recipient: 'address',
        socialAgentRevision: 1,
        tenantId,
      },
      messageAuthorization: {
        schemaVersion: 1,
        messageId: 'message',
        authorizationPolicyVersion: 'v1',
        sender: {
          tenantId,
          address: 'sender',
          principalId: 'sender-person',
          principalType: 'person',
          subject: 'sender-person',
          ownerUserId: null,
          projectId: null,
          projectScope: 'individual',
          organizationId: null,
          organizationScope: 'individual',
          agentAuthorization: null,
        },
      },
    };
    const denied = await request(app)
      .post('/api/social/v1/hub-agent-receive:authorize')
      .set('Authorization', `Bearer ${signResolverToken()}`)
      .send(body)
      .expect(403);
    expect(denied.body).toEqual({ decision: 'deny' });
    await request(app)
      .post('/api/social/v1/hub-agent-receive:authorize')
      .set(
        'Authorization',
        `Bearer ${signResolverToken({ scope: 'riverchat.authorization.check' })}`,
      )
      .send(body)
      .expect(503, { error: 'AUTHORIZATION_UNAVAILABLE' });
  });
  test('authorization route requires its own machine scope and fails closed without its authority', async () => {
    const { app } = createApp();
    const body = {
      subject: 'river-user-a',
      sessionRefHash: 'a'.repeat(64),
      tenantId,
      hubAddress: syntheticMappings[0].hubAddress,
      targetAddress: syntheticMappings[0].hubAddress,
      projectId,
      action: 'message.fetch',
      messageId: 'message',
    };
    const denied = await request(app)
      .post('/api/social/v1/hub-authorization:check')
      .set('Authorization', `Bearer ${signResolverToken()}`)
      .send(body)
      .expect(403);
    expect(denied.body.error).toBe('FORBIDDEN');
    await request(app)
      .post('/api/social/v1/hub-authorization:check')
      .set(
        'Authorization',
        `Bearer ${signResolverToken({ scope: 'riverchat.authorization.check' })}`,
      )
      .send(body)
      .expect(503, { error: 'AUTHORIZATION_UNAVAILABLE' });
    await request(app)
      .post('/api/social/v1/hub-authorizationanything')
      .set(
        'Authorization',
        `Bearer ${signResolverToken({ scope: 'riverchat.authorization.check' })}`,
      )
      .send(body)
      .expect(404);
  });
  test('accepts direct ownerless Agent create and dispatch only with current v2 authority', async () => {
    const body = {
      action: 'message.create',
      subject: 'agent-a',
      sessionRefHash: null,
      tenantId,
      hubAddress: 'agent:agent-a',
      targetAddress: 'agent:agent-b',
      projectId: null,
      senderPrincipalId: 'agent-a',
      senderPrincipalType: 'agent',
      senderOwnerId: null,
      senderOrganizationId: null,
      senderOrganizationScope: 'unscoped',
      senderProjectScope: 'unscoped',
      recipientTenantId: tenantId,
      recipientPrincipalId: 'agent-b',
      recipientProjectId: null,
      recipientProjectScope: 'unscoped',
      senderAgentAuthorization: {
        mode: 'direct',
        agentId: 'agent-a',
        definitionId: 'agent-a',
        agentRevision: 3,
        executionId: 'execution-a-1',
        scope: 'send',
        projectScope: 'unscoped',
        projectId: null,
      },
    };
    const binding = (agentId: string) => ({
      principalId: agentId,
      principalType: 'agent' as const,
      ownerId: null,
      hubAddress: `agent:${agentId}`,
      tenantId,
      organizationId: null,
      organizationScope: 'unscoped' as const,
      projectId: null,
      projectScope: 'unscoped' as const,
    });
    const checkHubV2Authorization = jest.fn(async (request: HubV2AuthorizationRequest) => ({
      senderBinding: binding(request.senderPrincipalId),
      recipientBinding: binding(request.recipientPrincipalId),
      policyVersion: 'tenant:policy-3',
      ...(request.action === 'message.dispatch'
        ? {
            senderOpenIMUserId: request.senderPrincipalId,
            recipientOpenIMUserId: request.recipientPrincipalId,
          }
        : {}),
    }));
    const testApp = express();
    testApp.use(express.json());
    testApp.use(
      '/api/social',
      createSocialHubRouter({
        db: { getActiveSocialHubAddress: async () => null },
        env: { SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY: resolverPublicKey },
        checkHubV2Authorization,
        logError: jest.fn(),
      }),
    );
    const token = signResolverToken({ scope: 'riverchat.authorization.check' });
    await request(testApp)
      .post('/api/social/v1/hub-authorization:check')
      .set('Authorization', `Bearer ${token}`)
      .send(body)
      .expect(200)
      .expect((response) => {
        expect(response.body).toMatchObject({
          allowed: true,
          policyVersion: 'tenant:policy-3',
          senderBinding: binding('agent-a'),
          recipientBinding: binding('agent-b'),
        });
      });
    await request(testApp)
      .post('/api/social/v1/hub-authorization:check')
      .set('Authorization', `Bearer ${token}`)
      .send({ ...body, action: 'message.dispatch', messageId: 'hub-message-a-1' })
      .expect(200)
      .expect((response) =>
        expect(response.body).toMatchObject({
          senderOpenIMUserId: 'agent-a',
          recipientOpenIMUserId: 'agent-b',
        }),
      );
    expect(checkHubV2Authorization).toHaveBeenCalledTimes(2);

    const failClosed = express();
    failClosed.use(express.json());
    failClosed.use(
      '/api/social',
      createSocialHubRouter({
        db: { getActiveSocialHubAddress: async () => null },
        env: { SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY: resolverPublicKey },
        logError: jest.fn(),
      }),
    );
    await request(failClosed)
      .post('/api/social/v1/hub-authorization:check')
      .set('Authorization', `Bearer ${token}`)
      .send(body)
      .expect(503, { error: 'AUTHORIZATION_UNAVAILABLE' });

    const denied = express();
    denied.use(express.json());
    denied.use(
      '/api/social',
      createSocialHubRouter({
        db: { getActiveSocialHubAddress: async () => null },
        env: { SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY: resolverPublicKey },
        checkHubV2Authorization: async () => null,
        logError: jest.fn(),
      }),
    );
    await request(denied)
      .post('/api/social/v1/hub-authorization:check')
      .set('Authorization', `Bearer ${token}`)
      .send(body)
      .expect(403, { allowed: false });
  });
  test('receipt authorization route is mounted and unavailable until current authority is wired', async () => {
    const { app } = createApp();
    const response = await request(app)
      .post('/api/social/v1/hub-receipt:authorize')
      .set(
        'Authorization',
        `Bearer ${signResolverToken({
          scope: 'riverchat.receipt.authorize',
          jti: 'receipt-service-token-1',
        })}`,
      )
      .send({
        schemaVersion: 1,
        requestId: 'ed3a9971-50b8-4742-a18c-34a25bd65c08',
        capability: {
          capabilityId: 'receipt-capability-1',
          messageId: 'message-1',
          kind: 'connector_persisted',
          tenantId,
          recipient: 'agent:tenant:owner:assistant',
          projectId,
          projectScope: 'project',
          principalId: 'principal-1',
          principalType: 'agent',
          ownerId: 'owner-1',
          organizationId: null,
          organizationScope: 'individual',
          actorType: 'connector',
          actorId: 'connector-1',
        },
      })
      .expect(503);
    expect(response.body).toEqual({ error: 'AUTHORIZATION_UNAVAILABLE' });
  });
  test('publishes the issuer JWKS at the production API path', async () => {
    const { app } = createApp();
    const response = await request(app).get('/api/social/v1/oidc/jwks').expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.keys).toHaveLength(1);
    expect(response.body.keys[0]).toMatchObject({ kty: 'RSA', alg: 'RS256', use: 'sig' });
    expect(response.body.keys[0]).not.toHaveProperty('d');
    expect(response.body.keys[0].kid).toBeTruthy();
  });

  test.each(syntheticMappings)(
    'issues the Hub inbound claims for an authorized LEAF user',
    async (mapping) => {
      const userIndex = mapping.riverUserId === syntheticMappings[0].riverUserId ? 0 : 1;
      const { app } = createApp(userIndex);
      const response = await request(app)
        .post('/api/social/v1/oidc/token')
        .set('Origin', publicOrigin)
        .send({ hubAddress: mapping.hubAddress })
        .expect(200);
      const claims = jwt.verify(response.body.access_token, issuerKeys.publicKey, {
        algorithms: ['RS256'],
        audience: 'leaf-messenger-hub',
        issuer: 'urn:leaf:riverchat-social',
      }) as jwt.JwtPayload;
      expect(claims).toMatchObject({
        hub_address: mapping.hubAddress,
        tenant_id: tenantId,
        project_ids: [projectId],
      });
      expect(claims.exp! - claims.iat!).toBe(30 * 60);
    },
  );

  test('resolves an authorized Hub identity using a valid Hub RS256 token', async () => {
    const { app, db } = createApp(0);
    const response = await request(app)
      .post('/api/social/v1/hub-addresses:resolve')
      .set('Authorization', `Bearer ${signResolverToken()}`)
      .send({ tenantId, address: syntheticMappings[0].hubAddress, direction: 'recipient' })
      .expect(200);
    expect(response.body).toEqual({ userId: syntheticMappings[0].openIMUserId });
    expect(response.headers['cache-control']).toBe('no-store');
    expect(db.getActiveSocialHubAddress).toHaveBeenCalledWith({
      tenantId,
      hubAddress: syntheticMappings[0].hubAddress,
    });
  });

  test('registers only an existing Agent with the dedicated Hub service scope', async () => {
    const mapping = {
      tenantId,
      agentId: 'agent-existing-1',
      definitionId: 'agent-existing-1',
      instanceId: 'agent-existing-1',
      principalId: 'hub_agent_0123456789abcdef0123456789abcdef',
      principalType: 'agent',
      ownerId: null,
      openIMUserId: 'im_agent_abcdef0123456789abcdef01234567',
      address: 'agent:agent-existing-1',
    } as const;
    const provision = jest.fn(async () => mapping);
    const provisionApp = express();
    provisionApp.use(express.json());
    provisionApp.use(
      '/api/social',
      createSocialHubRouter({
        db: { getActiveSocialHubAddress: jest.fn() },
        env: {
          SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY: resolverPublicKey,
        },
        provisionPlatformAgent: provision,
        logError: jest.fn(),
      }),
    );
    await request(provisionApp)
      .post('/api/social/v1/platform-agents:provision')
      .set('Authorization', `Bearer ${signResolverToken({ scope: 'riverchat.agent.provision' })}`)
      .send({ tenantId, agentId: 'agent-existing-1' })
      .expect(200, mapping);
    await request(provisionApp)
      .post('/api/social/v1/platform-agents:provision')
      .set('Authorization', `Bearer ${signResolverToken()}`)
      .send({ tenantId, agentId: 'agent-existing-1' })
      .expect(403, { code: 'FORBIDDEN' });
    expect(provision).toHaveBeenCalledTimes(1);
    expect(provision).toHaveBeenCalledWith({ tenantId, agentId: 'agent-existing-1' });
    expect(mapping.definitionId).toBe(mapping.agentId);
    expect(mapping.ownerId).toBeNull();
  });

  test('does not resolve identity through an unintended route alias', async () => {
    const { app, db } = createApp(0);
    await request(app)
      .post('/api/social/v1/hub-addressesUNEXPECTED')
      .set('Authorization', `Bearer ${signResolverToken()}`)
      .send({ tenantId, address: syntheticMappings[0].hubAddress, direction: 'recipient' })
      .expect(404);
    expect(db.getActiveSocialHubAddress).not.toHaveBeenCalled();
  });

  test('returns 401 when the resolver bearer token is missing or has a bad signature', async () => {
    const { app, db } = createApp();
    const payload = { tenantId, address: syntheticMappings[0].hubAddress, direction: 'sender' };
    await request(app).post('/api/social/v1/hub-addresses:resolve').send(payload).expect(401);
    await request(app)
      .post('/api/social/v1/hub-addresses:resolve')
      .set('Authorization', `Bearer ${signResolverToken()}.tampered`)
      .send(payload)
      .expect(401);
    expect(db.getActiveSocialHubAddress).not.toHaveBeenCalled();
  });

  test('returns 403 for a validly signed token with an unauthorized scope', async () => {
    const { app, db } = createApp();
    await request(app)
      .post('/api/social/v1/hub-addresses:resolve')
      .set('Authorization', `Bearer ${signResolverToken({ scope: 'other.scope' })}`)
      .send({ tenantId, address: syntheticMappings[0].hubAddress, direction: 'sender' })
      .expect(403, { error: 'FORBIDDEN' });
    expect(db.getActiveSocialHubAddress).not.toHaveBeenCalled();
  });

  test('returns the same 404 for unknown and cross-tenant addresses', async () => {
    const { app, db } = createApp(0);
    const token = signResolverToken();
    await request(app)
      .post('/api/social/v1/hub-addresses:resolve')
      .set('Authorization', `Bearer ${token}`)
      .send({ tenantId, address: 'agent:leaf-hub-staging:unknown:master', direction: 'sender' })
      .expect(404, { error: 'IDENTITY_NOT_FOUND' });
    await request(app)
      .post('/api/social/v1/hub-addresses:resolve')
      .set('Authorization', `Bearer ${token}`)
      .send({
        tenantId: 'another-tenant',
        address: syntheticMappings[0].hubAddress,
        direction: 'sender',
      })
      .expect(404, { error: 'IDENTITY_NOT_FOUND' });
    expect(db.getActiveSocialHubAddress).toHaveBeenNthCalledWith(1, {
      tenantId,
      hubAddress: 'agent:leaf-hub-staging:unknown:master',
    });
    expect(db.getActiveSocialHubAddress).toHaveBeenNthCalledWith(2, {
      tenantId: 'another-tenant',
      hubAddress: syntheticMappings[0].hubAddress,
    });
  });
});
