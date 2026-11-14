import express from 'express';
import request from 'supertest';
import { createAgentReceiptAuthorizationHandler } from './agentReceiptAuthorization';

const continuation = {
  executionMode: 'continue' as const,
  conversationId: 'staff-chat',
  parentMessageId: 'parent',
  inputMessageId: 'input',
  responseMessageId: 'response',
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
  executionId: 'execution',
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
    deliveryId: 'delivery',
    sourceId: 'source',
    agentId: 'staff',
    messageId: 'hub',
    ownerUserId: null,
    tenantId: 'tenant',
    executionId: 'execution',
    conversationId: 'staff-chat',
    parentMessageId: 'parent',
    inputMessageId: 'input',
    responseMessageId: 'response',
  },
};

it('accepts only continuation evidence matching the exact receipt binding', async () => {
  const app = express();
  app.use(express.json());
  let current = evidence;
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
        conversationId: 'staff-chat',
        parentMessageId: 'parent',
        inputMessageId: 'input',
        responseMessageId: 'response',
      },
    },
  });
  current = {
    ...evidence,
    acceptedContinue: { ...evidence.acceptedContinue, responseMessageId: 'different' },
  };
  await request(app).post('/receipt').set('Authorization', 'Bearer token').send(body).expect(503);
  await request(app)
    .post('/receipt')
    .set('Authorization', 'Bearer token')
    .send({ ...body, capability: { ...capability, inputMessageId: undefined } })
    .expect(400);
});
