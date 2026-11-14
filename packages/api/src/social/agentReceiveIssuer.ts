import jwt from 'jsonwebtoken';
import { isDeepStrictEqual } from 'node:util';
import { createPrivateKey, randomUUID } from 'node:crypto';
import type { HubV2Recipient } from './v2';

type ReceiveEvidence = {
  messageId: string;
  recipient: HubV2Recipient;
  agentInstanceId: string;
  agentDefinitionId: string;
  socialAgentRevision: number;
  delegationId: string;
  /** A trusted source must explicitly establish that this message is not room-associated. */
  roomAssociated: false;
};

const text = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 1024 && v.trim() === v;

/**
 * Unmounted one-message signer. Both callbacks must use current authoritative sources and
 * authenticate the caller workload. Selectors, OpenIM pointers and storage matches are not proof.
 * Rechecks do not make issuance atomic with revocation in another service.
 */
export function createAgentReceiveIssuer<Workload>(input: {
  issuer: string;
  audience: string;
  ordinaryAudience: string;
  receiptAudience: string;
  privateKey: string;
  keyId: string;
  ttlSeconds: number;
  authorizeWorkload: (workload: Workload) => Promise<boolean>;
  loadAuthorizedEvidence: (
    workload: Workload,
    messageId: string,
  ) => Promise<ReceiveEvidence | null>;
}) {
  if (
    ![
      input.issuer,
      input.audience,
      input.ordinaryAudience,
      input.receiptAudience,
      input.keyId,
    ].every(text) ||
    input.audience === input.ordinaryAudience ||
    input.audience === input.receiptAudience ||
    !Number.isSafeInteger(input.ttlSeconds) ||
    input.ttlSeconds < 1 ||
    input.ttlSeconds > 60 ||
    typeof input.authorizeWorkload !== 'function' ||
    typeof input.loadAuthorizedEvidence !== 'function'
  )
    throw new Error('INVALID_AGENT_RECEIVE_ISSUER_CONFIG');
  const privateKey = createPrivateKey(input.privateKey);
  if (
    privateKey.type !== 'private' ||
    privateKey.asymmetricKeyType !== 'rsa' ||
    (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  )
    throw new Error('INVALID_AGENT_RECEIVE_ISSUER_KEY');
  const config = Object.freeze({ ...input, privateKey });

  return async (workload: Workload, messageId: string): Promise<string> => {
    if (!text(messageId)) throw new Error('INVALID_AGENT_RECEIVE_SUBJECT');
    const read = async () => {
      if ((await config.authorizeWorkload(workload)) !== true)
        throw new Error('AGENT_RECEIVE_NOT_AUTHORIZED');
      const evidence = await config.loadAuthorizedEvidence(workload, messageId);
      const r = evidence?.recipient;
      if (
        !evidence ||
        evidence.messageId !== messageId ||
        evidence.roomAssociated !== false ||
        !r ||
        ![
          r.tenantId,
          r.address,
          r.principalId,
          r.ownerId,
          evidence.agentInstanceId,
          evidence.agentDefinitionId,
          evidence.delegationId,
        ].every(text) ||
        r.principalType !== 'agent' ||
        !Number.isSafeInteger(evidence.socialAgentRevision) ||
        evidence.socialAgentRevision < 1 ||
        !(r.projectScope === 'project'
          ? text(r.projectId)
          : ['individual', 'unscoped'].includes(r.projectScope) && r.projectId === null) ||
        !(r.organizationScope === 'organization'
          ? text(r.organizationId)
          : ['individual', 'unscoped'].includes(r.organizationScope) && r.organizationId === null)
      )
        throw new Error('AGENT_RECEIVE_NOT_AUTHORIZED');
      return { ...evidence, recipient: { ...r } };
    };
    const first = await read();
    const current = await read();
    if (!isDeepStrictEqual(first, current)) throw new Error('AGENT_RECEIVE_NOT_AUTHORIZED');
    const r = current.recipient;
    return jwt.sign(
      {
        token_use: 'hub_agent_receive',
        scope: 'hub.message.fetch',
        hub_message_id: messageId,
        hub_recipient_tenant_id: r.tenantId,
        hub_recipient_address: r.address,
        hub_recipient_project_id: r.projectId,
        hub_recipient_project_scope: r.projectScope,
        hub_recipient_principal_id: r.principalId,
        hub_recipient_principal_type: r.principalType,
        hub_recipient_owner_id: r.ownerId,
        hub_recipient_organization_id: r.organizationId,
        hub_recipient_organization_scope: r.organizationScope,
        hub_social_agent_instance_id: current.agentInstanceId,
        hub_agent_definition_id: current.agentDefinitionId,
        hub_social_agent_revision: current.socialAgentRevision,
        hub_delegation_id: current.delegationId,
      },
      config.privateKey,
      {
        algorithm: 'RS256',
        issuer: config.issuer,
        audience: config.audience,
        subject: r.ownerId as string,
        jwtid: randomUUID(),
        keyid: config.keyId,
        expiresIn: config.ttlSeconds,
      },
    );
  };
}

type DirectReceiveEvidence = {
  messageId: string;
  recipient: HubV2Recipient;
  agentInstanceId: string;
  agentDefinitionId: string;
  socialAgentRevision: number;
  workloadId: string;
  roomAssociated: false;
};

/** Issues a one-message, ownerless direct-Agent fetch capability after two current authority reads. */
export function createDirectAgentReceiveIssuer<Workload>(input: {
  issuer: string;
  audience: string;
  ordinaryAudience: string;
  receiptAudience: string;
  privateKey: string;
  keyId: string;
  ttlSeconds: number;
  authorizeWorkload: (workload: Workload) => Promise<boolean>;
  loadAuthorizedEvidence: (
    workload: Workload,
    messageId: string,
  ) => Promise<DirectReceiveEvidence | null>;
}) {
  if (
    ![
      input.issuer,
      input.audience,
      input.ordinaryAudience,
      input.receiptAudience,
      input.keyId,
    ].every(text) ||
    input.audience === input.ordinaryAudience ||
    input.audience === input.receiptAudience ||
    !Number.isSafeInteger(input.ttlSeconds) ||
    input.ttlSeconds < 1 ||
    input.ttlSeconds > 60 ||
    typeof input.authorizeWorkload !== 'function' ||
    typeof input.loadAuthorizedEvidence !== 'function'
  )
    throw new Error('INVALID_DIRECT_AGENT_RECEIVE_ISSUER_CONFIG');
  const privateKey = createPrivateKey(input.privateKey);
  if (
    privateKey.type !== 'private' ||
    privateKey.asymmetricKeyType !== 'rsa' ||
    (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  )
    throw new Error('INVALID_DIRECT_AGENT_RECEIVE_ISSUER_KEY');
  const config = Object.freeze({ ...input, privateKey });

  return async (workload: Workload, messageId: string): Promise<string> => {
    if (!text(messageId)) throw new Error('INVALID_DIRECT_AGENT_RECEIVE_SUBJECT');
    const read = async () => {
      if ((await config.authorizeWorkload(workload)) !== true)
        throw new Error('DIRECT_AGENT_RECEIVE_NOT_AUTHORIZED');
      const evidence = await config.loadAuthorizedEvidence(workload, messageId);
      const r = evidence?.recipient;
      if (
        !evidence ||
        evidence.messageId !== messageId ||
        evidence.roomAssociated !== false ||
        !r ||
        ![
          r.tenantId,
          r.address,
          r.principalId,
          evidence.agentInstanceId,
          evidence.agentDefinitionId,
          evidence.workloadId,
        ].every(text) ||
        r.principalType !== 'agent' ||
        r.ownerId !== null ||
        r.projectId !== null ||
        r.projectScope !== 'unscoped' ||
        r.organizationId !== null ||
        r.organizationScope !== 'unscoped' ||
        !Number.isSafeInteger(evidence.socialAgentRevision) ||
        evidence.socialAgentRevision < 1
      )
        throw new Error('DIRECT_AGENT_RECEIVE_NOT_AUTHORIZED');
      return { ...evidence, recipient: { ...r } };
    };
    const first = await read();
    const current = await read();
    if (JSON.stringify(first) !== JSON.stringify(current))
      throw new Error('DIRECT_AGENT_RECEIVE_NOT_AUTHORIZED');
    const r = current.recipient;
    return jwt.sign(
      {
        token_use: 'hub_direct_agent_receive',
        scope: 'hub.message.fetch',
        hub_message_id: messageId,
        hub_recipient_tenant_id: r.tenantId,
        hub_recipient_address: r.address,
        hub_recipient_project_id: null,
        hub_recipient_project_scope: 'unscoped',
        hub_recipient_principal_id: r.principalId,
        hub_recipient_principal_type: 'agent',
        hub_recipient_organization_id: null,
        hub_recipient_organization_scope: 'unscoped',
        hub_social_agent_instance_id: current.agentInstanceId,
        hub_agent_definition_id: current.agentDefinitionId,
        hub_social_agent_revision: current.socialAgentRevision,
        hub_agent_workload_id: current.workloadId,
      },
      config.privateKey,
      {
        algorithm: 'RS256',
        issuer: config.issuer,
        audience: config.audience,
        subject: r.principalId,
        jwtid: randomUUID(),
        keyid: config.keyId,
        expiresIn: config.ttlSeconds,
      },
    );
  };
}
