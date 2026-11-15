import jwt from 'jsonwebtoken';
import { generateKeyPairSync } from 'node:crypto';
import { createAgentReceiptIssuer, createDirectAgentReceiptIssuer } from './agentReceiptIssuer';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const evidence = {
  ownerUserId: 'local-owner',
  messageId: 'message',
  persisted: true,
  accepted: true,
  recipient: {
    tenantId: 'tenant',
    address: 'recipient',
    principalId: 'agent',
    principalType: 'agent' as const,
    ownerId: 'hub-owner',
    projectId: 'project',
    projectScope: 'project' as const,
    organizationId: null,
    organizationScope: 'individual' as const,
  },
};
function setup() {
  const config = {
    issuer: 'issuer',
    audience: 'receipt',
    accessAudience: 'access',
    connectorId: 'connector',
    keyId: 'key',
    privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    ttlSeconds: 60,
    loadEvidence: jest.fn().mockResolvedValue(evidence),
    authorize: jest.fn().mockResolvedValue(true),
  };
  return { config, issue: createAgentReceiptIssuer(config) };
}

it('signs separate recipient-bound connector and agent receipt capabilities', async () => {
  const { issue } = setup();
  const verify = (token: string) =>
    jwt.verify(token, keys.publicKey, {
      algorithms: ['RS256'],
      audience: 'receipt',
      issuer: 'issuer',
    });
  const connector = verify(await issue('local-owner', 'message', 'connector_persisted'));
  const agent = verify(await issue('local-owner', 'message', 'agent_ack'));
  expect(connector).toMatchObject({
    sub: 'connector',
    scope: 'hub.receipt.connector_persisted',
    hub_connector_id: 'connector',
    hub_receipt_actor_type: 'connector',
    hub_recipient_principal_id: 'agent',
  });
  expect(agent).toMatchObject({
    sub: 'agent',
    scope: 'hub.receipt.agent_ack',
    token_use: 'hub_receipt',
    hub_message_id: 'message',
    hub_recipient_owner_id: 'hub-owner',
    hub_receipt_actor_type: 'agent',
    hub_receipt_actor_owner_id: 'hub-owner',
  });
  expect(typeof agent === 'object' && agent.exp! - agent.iat!).toBe(60);
});

it('does not issue when persistence, acceptance, scope or authority is missing', async () => {
  const { issue, config } = setup();
  config.loadEvidence.mockResolvedValueOnce({ ...evidence, persisted: false });
  await expect(issue('local-owner', 'message', 'connector_persisted')).rejects.toThrow(
    'RECEIPT_NOT_AUTHORIZED',
  );
  config.loadEvidence.mockResolvedValueOnce({ ...evidence, accepted: false });
  await expect(issue('local-owner', 'message', 'agent_ack')).rejects.toThrow(
    'RECEIPT_NOT_AUTHORIZED',
  );
  config.loadEvidence.mockResolvedValueOnce({ ...evidence, messageId: 'other' });
  await expect(issue('local-owner', 'message', 'agent_ack')).rejects.toThrow(
    'RECEIPT_NOT_AUTHORIZED',
  );
  config.authorize.mockResolvedValueOnce(false);
  await expect(issue('local-owner', 'message', 'agent_ack')).rejects.toThrow(
    'RECEIPT_NOT_AUTHORIZED',
  );
  config.authorize.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(issue('local-owner', 'message', 'agent_ack')).rejects.toThrow(
    'RECEIPT_NOT_AUTHORIZED',
  );
  config.loadEvidence.mockResolvedValueOnce(evidence).mockResolvedValueOnce({
    ...evidence,
    recipient: { ...evidence.recipient, principalId: 'other' },
  });
  await expect(issue('local-owner', 'message', 'agent_ack')).rejects.toThrow(
    'RECEIPT_NOT_AUTHORIZED',
  );
});

it('requires distinct audiences and bounded validity', () => {
  const { config } = setup();
  expect(() => createAgentReceiptIssuer({ ...config, audience: 'access' })).toThrow(
    'INVALID_RECEIPT_ISSUER_CONFIG',
  );
  expect(() => createAgentReceiptIssuer({ ...config, ttlSeconds: 61 })).toThrow(
    'INVALID_RECEIPT_ISSUER_CONFIG',
  );
});

it('signs direct receipts with ownerless bindings and requires a real execution for Agent ACK', async () => {
  const directEvidence = {
    messageId: 'direct-message',
    recipient: {
      tenantId: 'tenant',
      address: 'agent:recipient',
      principalId: 'recipient-principal',
      principalType: 'agent' as const,
      ownerId: null,
      projectId: null,
      projectScope: 'unscoped' as const,
      organizationId: null,
      organizationScope: 'unscoped' as const,
    },
    agentInstanceId: 'saved-instance',
    agentDefinitionId: 'saved-definition',
    agentRevision: 4,
    workloadId: 'social-worker',
    persisted: true as const,
    acceptedExecutionId: null as string | null,
  };
  let executionId: string | null = null;
  const loadEvidence = jest.fn(async () => ({
    ...directEvidence,
    acceptedExecutionId: executionId,
    ...(executionId && {
      execution: {
        mode: 'fire' as const,
        executionId,
        status: 'succeeded' as const,
        outcome: 'applied' as const,
        deliveryId: 'delivery',
        sourceId: 'hub-direct-agent',
        deliveryStatus: 'succeeded' as const,
        attempt: 1,
        generationCreatedAt: 123,
        settledAt: 456,
      },
    }),
  }));
  const issue = createDirectAgentReceiptIssuer({
    issuer: 'issuer',
    audience: 'direct-receipt',
    accessAudience: 'access',
    keyId: 'key',
    privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    ttlSeconds: 60,
    loadEvidence,
    authorize: async () => true,
  });
  const verify = (token: string) =>
    jwt.verify(token, keys.publicKey, {
      algorithms: ['RS256'],
      audience: 'direct-receipt',
      issuer: 'issuer',
    }) as jwt.JwtPayload;
  const connector = verify(await issue('social-worker', 'direct-message', 'connector_persisted'));
  expect(connector).toMatchObject({
    sub: 'social-worker',
    token_use: 'hub_direct_agent_receipt',
    scope: 'hub.receipt.connector_persisted',
    hub_receipt_actor_type: 'connector',
    hub_receipt_actor_id: 'social-worker',
    hub_connector_id: 'social-worker',
    hub_recipient_principal_id: 'recipient-principal',
    hub_recipient_project_scope: 'unscoped',
  });
  expect(connector).not.toHaveProperty('hub_recipient_owner_id');
  await expect(issue('social-worker', 'direct-message', 'agent_ack')).rejects.toThrow(
    'DIRECT_RECEIPT_NOT_AUTHORIZED',
  );
  executionId = 'real-agent-execution-b';
  const ack = verify(await issue('social-worker', 'direct-message', 'agent_ack'));
  expect(ack).toMatchObject({
    sub: 'recipient-principal',
    token_use: 'hub_direct_agent_receipt',
    scope: 'hub.receipt.agent_ack',
    hub_receipt_actor_type: 'agent',
    hub_receipt_actor_id: 'recipient-principal',
    hub_agent_execution_id: 'real-agent-execution-b',
  });
  expect(ack).not.toHaveProperty('hub_receipt_actor_owner_id');
  expect(ack).not.toHaveProperty('hub_recipient_owner_id');
});

it('signs exact continuation claims only for a verified Agent ACK', async () => {
  const execution = {
    mode: 'continue' as const,
    executionId: 'execution',
    status: 'succeeded' as const,
    outcome: 'completed_no_action' as const,
    deliveryId: 'delivery',
    sourceId: 'social-hub-continue',
    deliveryStatus: 'succeeded' as const,
    attempt: 2,
    generationCreatedAt: 123,
    settledAt: 456,
    conversationId: 'staff-chat',
    parentMessageId: 'parent',
    inputMessageId: 'input',
  };
  const evidence = {
    messageId: 'hub-message',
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
    agentInstanceId: 'staff',
    agentDefinitionId: 'staff',
    agentRevision: 1,
    workloadId: 'worker',
    persisted: true as const,
    acceptedExecutionId: 'execution',
    execution,
  };
  const issue = createDirectAgentReceiptIssuer({
    issuer: 'issuer',
    audience: 'receipt',
    accessAudience: 'access',
    keyId: 'key',
    privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    ttlSeconds: 60,
    loadEvidence: async () => evidence,
    authorize: async () => true,
  });
  const token = await issue('worker', 'hub-message', 'agent_ack');
  expect(
    jwt.verify(token, keys.publicKey, {
      algorithms: ['RS256'],
      audience: 'receipt',
      issuer: 'issuer',
    }),
  ).toMatchObject({
    hub_agent_execution_id: 'execution',
    hub_agent_execution_mode: 'continue',
    hub_agent_execution_status: 'succeeded',
    hub_agent_execution_outcome: 'completed_no_action',
    hub_agent_trigger_delivery_id: 'delivery',
    hub_agent_trigger_source_id: 'social-hub-continue',
    hub_agent_delivery_status: 'succeeded',
    hub_agent_trigger_attempt: 2,
    hub_agent_generation_created_at: 123,
    hub_agent_handling_settled_at: 456,
    hub_agent_conversation_id: 'staff-chat',
    hub_agent_parent_message_id: 'parent',
    hub_agent_input_message_id: 'input',
  });
  expect(
    jwt.verify(token, keys.publicKey, {
      algorithms: ['RS256'],
      audience: 'receipt',
      issuer: 'issuer',
    }),
  ).not.toHaveProperty('hub_agent_response_message_id');
  await expect(issue('worker', 'hub-message', 'connector_persisted')).rejects.toThrow(
    'DIRECT_RECEIPT_NOT_AUTHORIZED',
  );
  let checks = 0;
  const changed = createDirectAgentReceiptIssuer({
    issuer: 'issuer',
    audience: 'receipt',
    accessAudience: 'access',
    keyId: 'key',
    privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    ttlSeconds: 60,
    loadEvidence: async () => evidence,
    authorize: async () => {
      if (++checks === 1) execution.attempt = 3;
      return true;
    },
  });
  await expect(changed('worker', 'hub-message', 'agent_ack')).rejects.toThrow(
    'DIRECT_RECEIPT_NOT_AUTHORIZED',
  );
});

it('signs terminal fire evidence without chat reply or continuation claims', async () => {
  const evidence = {
    messageId: 'hub-message',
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
    agentInstanceId: 'staff',
    agentDefinitionId: 'staff',
    agentRevision: 1,
    workloadId: 'worker',
    persisted: true as const,
    acceptedExecutionId: 'fire_0123456789abcdef',
    execution: {
      mode: 'fire' as const,
      executionId: 'fire_0123456789abcdef',
      status: 'succeeded' as const,
      outcome: 'applied' as const,
      deliveryId: 'delivery',
      sourceId: 'hub-direct-agent',
      deliveryStatus: 'succeeded' as const,
      attempt: 1,
      generationCreatedAt: 123,
      settledAt: 456,
    },
  };
  const issue = createDirectAgentReceiptIssuer({
    issuer: 'issuer',
    audience: 'receipt',
    accessAudience: 'access',
    keyId: 'key',
    privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    ttlSeconds: 60,
    loadEvidence: async () => evidence,
    authorize: async () => true,
  });
  const token = jwt.verify(await issue('worker', 'hub-message', 'agent_ack'), keys.publicKey, {
    algorithms: ['RS256'],
    audience: 'receipt',
    issuer: 'issuer',
  }) as jwt.JwtPayload;
  expect(token).toMatchObject({
    hub_agent_execution_id: 'fire_0123456789abcdef',
    hub_agent_execution_mode: 'fire',
    hub_agent_execution_status: 'succeeded',
    hub_agent_execution_outcome: 'applied',
    hub_agent_trigger_delivery_id: 'delivery',
    hub_agent_trigger_source_id: 'hub-direct-agent',
    hub_agent_delivery_status: 'succeeded',
    hub_agent_trigger_attempt: 1,
    hub_agent_generation_created_at: 123,
    hub_agent_handling_settled_at: 456,
  });
  expect(token).not.toHaveProperty('hub_agent_conversation_id');
  expect(token).not.toHaveProperty('hub_agent_response_message_id');
  await expect(issue('worker', 'hub-message', 'connector_persisted')).rejects.toThrow(
    'DIRECT_RECEIPT_NOT_AUTHORIZED',
  );
});
