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
  const continuation = {
    conversationId: 'staff-chat',
    parentMessageId: 'parent',
    inputMessageId: 'input',
    responseMessageId: 'response',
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
    continuation,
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
    hub_agent_conversation_id: 'staff-chat',
    hub_agent_parent_message_id: 'parent',
    hub_agent_input_message_id: 'input',
    hub_agent_response_message_id: 'response',
  });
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
      if (++checks === 1) continuation.responseMessageId = 'changed';
      return true;
    },
  });
  await expect(changed('worker', 'hub-message', 'agent_ack')).rejects.toThrow(
    'DIRECT_RECEIPT_NOT_AUTHORIZED',
  );
});
