import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { generateKeyPairSync } from 'node:crypto';
import type { DirectAgentCapabilityRequest } from './directAgentCapabilityAuthorization';
import { createSocialHubRouter } from './hub';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const env = { SOCIAL_HUB_RESOLVER_JWT_PUBLIC_KEY: publicKey };
const base = createSocialHubRouter({
  db: { getActiveSocialHubAddress: async () => null },
  env,
  logError: jest.fn(),
});

const input: DirectAgentCapabilityRequest = {
  schemaVersion: 1,
  requestId: 'request-id-1',
  capabilityId: 'rc.messaging.formal-message.submit',
  actor: {
    address: 'agent:agent-a',
    tenantId: 'tenant-a',
    subject: 'principal-a',
    sessionRefHash: null,
    principal: {
      id: 'principal-a',
      type: 'agent',
      ownerId: null,
      organizationId: null,
      organizationScope: 'unscoped',
    },
    agentAuthorization: {
      mode: 'direct',
      agentId: 'saved-agent-a',
      definitionId: 'saved-agent-a',
      agentRevision: 3,
      executionId: 'execution-current',
      scope: 'send',
      projectScope: 'unscoped',
      projectId: null,
    },
  },
  operation: {
    action: 'message.create',
    stage: 'request',
    tenantId: 'tenant-a',
    projectId: null,
    projectScope: 'unscoped',
    recipient: {
      address: 'agent:agent-b',
      tenantId: 'tenant-a',
      principalId: 'principal-b',
      projectId: null,
      projectScope: 'unscoped',
    },
  },
};

function serviceToken() {
  return jwt.sign({ scope: 'riverchat.capability.authorize' }, privateKey, {
    algorithm: 'RS256',
    issuer: 'urn:leaf:messenger-hub',
    audience: 'riverchat-social-resolver',
    subject: 'leaf-messenger-hub',
    expiresIn: '30s',
  });
}

it('mounts the direct Agent capability callback and echoes the exact request with current evidence', async () => {
  const checkedAt = new Date().toISOString();
  const checkDirectAgentCapability = jest.fn(async () => ({
    decision: 'allow' as const,
    policyRevision: 'policy-1',
    checkedAt,
    agentAuthorization: {
      ...input.actor.agentAuthorization,
      principalId: input.actor.principal.id,
      tenantId: input.actor.tenantId,
      state: 'active' as const,
      checkedAt,
    },
  }));
  const router = createSocialHubRouter({
    db: { getActiveSocialHubAddress: async () => null },
    env,
    checkDirectAgentCapability,
    logError: jest.fn(),
  });
  const testApp = express();
  testApp.use(express.json());
  testApp.use('/api/social', router);
  const response = await request(testApp)
    .post('/api/social/v1/hub-capability:authorize')
    .set('Authorization', `Bearer ${serviceToken()}`)
    .send(input)
    .expect(200);
  expect(response.body).toMatchObject({
    ...input,
    decision: 'allow',
    policyRevision: 'policy-1',
    agentAuthorization: {
      ...input.actor.agentAuthorization,
      principalId: 'principal-a',
      tenantId: 'tenant-a',
      state: 'active',
      checkedAt,
    },
  });
  expect(checkDirectAgentCapability).toHaveBeenCalledWith(input);
});

it('fails closed when live current-authority evidence is unavailable', async () => {
  const testApp = express();
  testApp.use(express.json());
  testApp.use('/api/social', base);
  const response = await request(testApp)
    .post('/api/social/v1/hub-capability:authorize')
    .set('Authorization', `Bearer ${serviceToken()}`)
    .send(input);
  expect(response.status).toBe(503);
  expect(response.body).toEqual({ error: 'AUTHORIZATION_UNAVAILABLE' });
});

it('rejects missing workloads and malformed direct identity claims', async () => {
  const testApp = express();
  testApp.use(express.json());
  testApp.use('/api/social', base);
  const unauthorized = await request(testApp)
    .post('/api/social/v1/hub-capability:authorize')
    .send(input);
  expect(unauthorized.status).toBe(401);
  const malformed = await request(testApp)
    .post('/api/social/v1/hub-capability:authorize')
    .set('Authorization', `Bearer ${serviceToken()}`)
    .send({
      ...input,
      actor: { ...input.actor, principal: { ...input.actor.principal, ownerId: 'human' } },
    });
  expect(malformed.status).toBe(400);
  expect(malformed.body).toEqual({ error: 'INVALID_REQUEST' });
});

it('rejects extra nested claims and stale authorization evidence', async () => {
  const testApp = express();
  testApp.use(express.json());
  testApp.use(
    '/api/social',
    createSocialHubRouter({
      db: { getActiveSocialHubAddress: async () => null },
      env,
      checkDirectAgentCapability: async () => ({
        decision: 'allow',
        policyRevision: 'policy-1',
        checkedAt: new Date(Date.now() - 60_000).toISOString(),
        agentAuthorization: {
          ...input.actor.agentAuthorization,
          principalId: input.actor.principal.id,
          tenantId: input.actor.tenantId,
          state: 'active',
          checkedAt: new Date(Date.now() - 60_000).toISOString(),
        },
      }),
      logError: jest.fn(),
    }),
  );
  const malformed = await request(testApp)
    .post('/api/social/v1/hub-capability:authorize')
    .set('Authorization', `Bearer ${serviceToken()}`)
    .send({ ...input, actor: { ...input.actor, unexpected: true } });
  expect(malformed.status).toBe(400);
  expect(malformed.body).toEqual({ error: 'INVALID_REQUEST' });
  const stale = await request(testApp)
    .post('/api/social/v1/hub-capability:authorize')
    .set('Authorization', `Bearer ${serviceToken()}`)
    .send(input);
  expect(stale.status).toBe(503);
  expect(stale.body).toEqual({ error: 'AUTHORIZATION_UNAVAILABLE' });
});
