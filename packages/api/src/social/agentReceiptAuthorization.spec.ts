import express from 'express';
import request from 'supertest';
import type { AgentReceiptAuthorityEvidence } from './agentReceiptAuthorization';
import { createAgentReceiptAuthorizationHandler } from './agentReceiptAuthorization';

const continuation = {
  executionMode: 'continue' as const,
  executionStatus: 'succeeded' as const,
  executionOutcome: 'completed_no_action' as const,
  deliveryId: 'delivery',
  sourceId: 'social-hub-continue',
  deliveryStatus: 'succeeded' as const,
  attempt: 1,
  generationCreatedAt: 123,
  settledAt: 456,
  conversationId: 'staff-chat',
  parentMessageId: 'parent',
  inputMessageId: 'input',
};
const capability = {
  capabilityId: 'cap',
  messageId: 'hub',
  kind: 'agent_ack' as const,
  tenantId: 'tenant',
  recipient: 'agent:staff',
  projectId: null,
  projectScope: 'unscoped' as const,
  principalId: 'staff',
  principalType: 'agent' as const,
  ownerId: null,
  organizationId: null,
  organizationScope: 'unscoped' as const,
  actorType: 'agent' as const,
  actorId: 'staff',
  mode: 'direct' as const,
  agentInstanceId: 'staff',
  agentDefinitionId: 'staff',
  agentRevision: 1,
  workloadId: 'worker',
  executionId: 'execution-run',
  ...continuation,
};
const evidence = {
  schemaVersion: 1 as const,
  source: 'riverchat.social.agent-receipt' as const,
  message: { id: 'hub' },
  recipient: {
    tenantId: 'tenant',
    address: 'agent:staff',
    principalId: 'staff',
    principalType: 'agent' as const,
    ownerId: null,
    projectId: null,
    projectScope: 'unscoped' as const,
    organizationId: null,
    organizationScope: 'unscoped' as const,
  },
  inbox: {
    source: 'agent_trigger_delivery' as const,
    persisted: true as const,
    connectorReceiptState: 'sent' as const,
  },
  agent: {
    instanceId: 'staff',
    definitionId: 'staff',
    principalId: 'staff',
    ownerId: null,
    revision: 1,
    state: 'active' as const,
  },
  receiveAuthorization: {
    mode: 'direct' as const,
    workloadId: 'worker',
    projectScope: 'unscoped' as const,
    projectId: null,
    decision: 'allow' as const,
    checkedCurrent: true as const,
  },
  policyChecks: { project: true as const, message: true as const },
  acceptedFire: null,
  acceptedContinue: {
    status: 'succeeded' as const,
    outcome: 'completed_no_action' as const,
    deliveryId: 'delivery',
    sourceId: 'social-hub-continue',
    deliveryStatus: 'succeeded' as const,
    attempt: 1,
    generationCreatedAt: 123,
    settledAt: 456,
    agentId: 'staff',
    messageId: 'hub',
    ownerUserId: null,
    tenantId: 'tenant',
    executionId: 'execution-run',
    conversationId: 'staff-chat',
    parentMessageId: 'parent',
    inputMessageId: 'input',
  },
};

it('accepts only continuation evidence matching the exact receipt binding', async () => {
  const app = express();
  app.use(express.json());
  let current: AgentReceiptAuthorityEvidence = evidence;
  app.post(
    '/receipt',
    createAgentReceiptAuthorizationHandler({
      getConfig: () => ({ issuer: 'i', audience: 'a', publicKey: 'unused', subject: 'hub' }),
      verifyToken: async () => ({
        sub: 'hub',
        scope: 'riverchat.receipt.authorize',
        jti: 'token',
        iat: 900,
        exp: 2000,
      }),
      now: () => 1000000,
      checkCurrent: async () => current,
    }),
  );
  const body = { schemaVersion: 1, requestId: 'ed3a9971-50b8-4742-a18c-34a25bd65c08', capability };
  const accepted = await request(app)
    .post('/receipt')
    .set('Authorization', 'Bearer token')
    .send(body)
    .expect(200);
  expect(accepted.body).toMatchObject({
    decision: 'allow',
    binding: continuation,
    authorityEvidence: {
      acceptedContinue: {
        status: 'succeeded',
        outcome: 'completed_no_action',
        executionId: 'execution-run',
        conversationId: 'staff-chat',
        parentMessageId: 'parent',
        inputMessageId: 'input',
      },
    },
  });
  current = {
    ...evidence,
    acceptedContinue: { ...evidence.acceptedContinue, status: 'failed', outcome: 'failed' },
  };
  await request(app).post('/receipt').set('Authorization', 'Bearer token').send(body).expect(503);
  await request(app)
    .post('/receipt')
    .set('Authorization', 'Bearer token')
    .send({ ...body, capability: { ...capability, inputMessageId: undefined } })
    .expect(400);
});

it('accepts a direct fire ACK only when durable terminal evidence matches exactly', async () => {
  const fireCapability = {
    ...capability,
    executionId: 'fire-execution',
    ...continuation,
    executionMode: 'fire' as const,
    executionStatus: 'succeeded' as const,
    executionOutcome: 'applied' as const,
    sourceId: 'hub-direct-agent',
    conversationId: undefined,
    parentMessageId: undefined,
    inputMessageId: undefined,
    responseMessageId: undefined,
  };
  const fireEvidence: AgentReceiptAuthorityEvidence = {
    ...evidence,
    acceptedContinue: undefined,
    acceptedFire: {
      status: 'succeeded',
      outcome: 'applied',
      deliveryId: 'delivery',
      sourceId: 'hub-direct-agent',
      deliveryStatus: 'succeeded',
      attempt: 1,
      generationCreatedAt: 123,
      settledAt: 456,
      agentId: 'staff',
      messageId: 'hub',
      ownerUserId: null,
      tenantId: 'tenant',
      executionId: 'fire-execution',
    },
  };
  const app = express();
  app.use(express.json());
  app.post(
    '/receipt',
    createAgentReceiptAuthorizationHandler({
      getConfig: () => ({ issuer: 'i', audience: 'a', publicKey: 'unused', subject: 'hub' }),
      verifyToken: async () => ({
        sub: 'hub',
        scope: 'riverchat.receipt.authorize',
        jti: 'fire-token',
        iat: 900,
        exp: 2000,
      }),
      now: () => 1000000,
      checkCurrent: async () => fireEvidence,
    }),
  );
  const body = {
    schemaVersion: 1,
    requestId: '2c0b0e8e-1791-40ec-a7fb-56b634297159',
    capability: fireCapability,
  };
  const result = await request(app)
    .post('/receipt')
    .set('Authorization', 'Bearer token')
    .send(body);
  expect(result).toMatchObject({ status: 200, body: { decision: 'allow' } });
  const changed = {
    ...fireEvidence,
    acceptedFire: { ...fireEvidence.acceptedFire!, settledAt: 457 },
  };
  const changedApp = express();
  changedApp.use(express.json());
  changedApp.post(
    '/receipt',
    createAgentReceiptAuthorizationHandler({
      getConfig: () => ({ issuer: 'i', audience: 'a', publicKey: 'unused', subject: 'hub' }),
      verifyToken: async () => ({
        sub: 'hub',
        scope: 'riverchat.receipt.authorize',
        jti: 'fire-token-changed',
        iat: 900,
        exp: 2000,
      }),
      now: () => 1000000,
      checkCurrent: async () => changed,
    }),
  );
  await request(changedApp)
    .post('/receipt')
    .set('Authorization', 'Bearer token')
    .send(body)
    .expect(503);
});
