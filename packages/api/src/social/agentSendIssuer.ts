import jwt from 'jsonwebtoken';
import { isDeepStrictEqual } from 'node:util';
import { createPrivateKey, randomUUID } from 'node:crypto';
import type { HubSubmitRecipient, HubSubmitRequest } from './hubSubmitV2';

type AgentSendEvidence = {
  tenantId: string;
  hubAddress: string;
  projectIds: string[];
  principalId: string;
  ownerUserId: string;
  canonicalHubOwnerId: string;
  organizationScope: 'organization' | 'individual' | 'unscoped';
  organizationId: string | null;
  agentInstanceId: string;
  agentDefinitionId: string;
  agentRevision: number;
  delegationId: string;
  delegateUserId: string;
  delegationProjectScope: 'project' | 'individual' | 'unscoped';
  delegationProjectId: string | null;
  sessionRefHash: string;
  recipient: HubSubmitRecipient;
};

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 1024 && value.trim() === value;

/**
 * Signs only for a trusted host workload. The host must resolve current Agent ownership,
 * send delegation, project membership and recipient policy on each evidence read. The caller
 * cannot supply identity claims; the complete evidence is re-read before the short-lived token
 * is signed. This is an issuer primitive, not a route or a complete dispatch authorization.
 */
export function createAgentSendIssuer<Workload>(input: {
  issuer: string;
  audience: string;
  ordinaryAudience: string;
  privateKey: string;
  keyId: string;
  ttlSeconds: number;
  loadAuthorizedEvidence: (
    workload: Workload,
    request: HubSubmitRequest,
  ) => Promise<AgentSendEvidence | null>;
}) {
  if (
    ![input.issuer, input.audience, input.ordinaryAudience, input.keyId].every(text) ||
    input.audience === input.ordinaryAudience ||
    typeof input.privateKey !== 'string' ||
    !input.privateKey.trim() ||
    !Number.isSafeInteger(input.ttlSeconds) ||
    input.ttlSeconds < 1 ||
    input.ttlSeconds > 60 ||
    typeof input.loadAuthorizedEvidence !== 'function'
  ) {
    throw new Error('INVALID_AGENT_SEND_ISSUER_CONFIG');
  }
  const privateKey = createPrivateKey(input.privateKey);
  if (
    privateKey.type !== 'private' ||
    privateKey.asymmetricKeyType !== 'rsa' ||
    (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  ) {
    throw new Error('INVALID_AGENT_SEND_ISSUER_KEY');
  }
  const config = Object.freeze({ ...input, privateKey });

  return async (workload: Workload, request: HubSubmitRequest): Promise<string> => {
    if (
      !request ||
      !['request', 'reply'].includes(request.kind) ||
      (request.kind === 'reply'
        ? !text(request.replyToMessageId)
        : request.replyToMessageId !== undefined)
    ) {
      throw new Error('INVALID_AGENT_SEND_SUBJECT');
    }
    const load = async () => {
      const evidence = await config.loadAuthorizedEvidence(workload, request);
      const recipient = evidence?.recipient;
      if (
        !evidence ||
        ![
          evidence.tenantId,
          evidence.hubAddress,
          evidence.principalId,
          evidence.ownerUserId,
          evidence.canonicalHubOwnerId,
          evidence.agentInstanceId,
          evidence.agentDefinitionId,
          evidence.delegationId,
          evidence.delegateUserId,
        ].every(text) ||
        !/^[a-f0-9]{64}$/.test(evidence.sessionRefHash) ||
        !Number.isSafeInteger(evidence.agentRevision) ||
        evidence.agentRevision < 1 ||
        !Array.isArray(evidence.projectIds) ||
        !evidence.projectIds.every(text) ||
        evidence.organizationScope !== 'unscoped' ||
        evidence.organizationId !== null ||
        !['project', 'individual', 'unscoped'].includes(evidence.delegationProjectScope) ||
        (evidence.delegationProjectScope === 'project'
          ? !text(evidence.delegationProjectId)
          : evidence.delegationProjectId !== null) ||
        request.projectId !== evidence.delegationProjectId ||
        request.senderProjectScope !== evidence.delegationProjectScope ||
        (request.projectId !== null && !evidence.projectIds.includes(request.projectId)) ||
        !request.recipient ||
        !recipient ||
        recipient.tenantId !== request.recipient.tenantId ||
        recipient.address !== request.recipient.address ||
        recipient.principalId !== request.recipient.principalId ||
        recipient.projectId !== request.recipient.projectId ||
        recipient.projectScope !== request.recipient.projectScope
      ) {
        throw new Error('AGENT_SEND_NOT_AUTHORIZED');
      }
      return {
        ...evidence,
        projectIds: [...evidence.projectIds],
        recipient: { ...recipient },
      };
    };

    const first = await load();
    const current = await load();
    if (!isDeepStrictEqual(first, current)) throw new Error('AGENT_SEND_NOT_AUTHORIZED');

    return jwt.sign(
      {
        session_ref_hash: current.sessionRefHash,
        hub_address: current.hubAddress,
        tenant_id: current.tenantId,
        project_ids: current.projectIds,
        hub_principal_id: current.principalId,
        hub_principal_type: 'agent',
        hub_owner_id: current.canonicalHubOwnerId,
        hub_organization_scope: current.organizationScope,
        social_agent_instance_id: current.agentInstanceId,
        social_agent_definition_id: current.agentDefinitionId,
        hub_agent_revision: current.agentRevision,
        hub_delegation_id: current.delegationId,
        hub_delegate_user_id: current.delegateUserId,
        hub_delegation_scope: 'send',
        hub_delegation_project_scope: current.delegationProjectScope,
        hub_delegation_project_id: current.delegationProjectId,
        token_use: 'hub_agent_send',
      },
      config.privateKey,
      {
        algorithm: 'RS256',
        issuer: config.issuer,
        audience: config.audience,
        subject: current.delegateUserId,
        jwtid: randomUUID(),
        keyid: config.keyId,
        expiresIn: config.ttlSeconds,
      },
    );
  };
}

export type DirectAgentSendEvidence = {
  tenantId: string;
  hubAddress: string;
  principalId: string;
  agentInstanceId: string;
  agentDefinitionId: string;
  agentRevision: number;
  executionId: string;
  recipient: HubSubmitRecipient;
};

/**
 * Issues Hub's ownerless Agent-to-Agent send token. The host must resolve a live Social Agent
 * execution and authorize the exact recipient on every read. Human owner/delegation claims are
 * intentionally absent: this token represents the Agent principal only.
 */
export function createDirectAgentSendIssuer<Workload>(input: {
  issuer: string;
  audience: string;
  ordinaryAudience: string;
  privateKey: string;
  keyId: string;
  ttlSeconds: number;
  loadAuthorizedEvidence: (
    workload: Workload,
    request: HubSubmitRequest,
  ) => Promise<DirectAgentSendEvidence | null>;
}) {
  if (
    ![input.issuer, input.audience, input.ordinaryAudience, input.keyId].every(text) ||
    input.audience === input.ordinaryAudience ||
    typeof input.privateKey !== 'string' ||
    !input.privateKey.trim() ||
    !Number.isSafeInteger(input.ttlSeconds) ||
    input.ttlSeconds < 1 ||
    input.ttlSeconds > 60 ||
    typeof input.loadAuthorizedEvidence !== 'function'
  ) {
    throw new Error('INVALID_DIRECT_AGENT_SEND_ISSUER_CONFIG');
  }
  const privateKey = createPrivateKey(input.privateKey);
  if (
    privateKey.type !== 'private' ||
    privateKey.asymmetricKeyType !== 'rsa' ||
    (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  ) {
    throw new Error('INVALID_DIRECT_AGENT_SEND_ISSUER_KEY');
  }
  const config = Object.freeze({ ...input, privateKey });

  return async (workload: Workload, request: HubSubmitRequest): Promise<string> => {
    if (
      !request ||
      !['request', 'reply'].includes(request.kind) ||
      (request.kind === 'reply'
        ? !text(request.replyToMessageId)
        : request.replyToMessageId !== undefined) ||
      request.projectId !== null ||
      request.senderProjectScope !== 'unscoped' ||
      !request.recipient ||
      request.recipient.projectId !== null ||
      request.recipient.projectScope !== 'unscoped'
    ) {
      throw new Error('INVALID_DIRECT_AGENT_SEND_SUBJECT');
    }
    const read = async () => {
      const evidence = await config.loadAuthorizedEvidence(workload, request);
      if (
        !evidence ||
        ![
          evidence.tenantId,
          evidence.hubAddress,
          evidence.principalId,
          evidence.agentInstanceId,
          evidence.agentDefinitionId,
          evidence.executionId,
        ].every(text) ||
        !Number.isSafeInteger(evidence.agentRevision) ||
        evidence.agentRevision < 1 ||
        !evidence.recipient ||
        evidence.recipient.tenantId !== request.recipient.tenantId ||
        evidence.recipient.address !== request.recipient.address ||
        evidence.recipient.principalId !== request.recipient.principalId ||
        evidence.recipient.projectId !== null ||
        evidence.recipient.projectScope !== 'unscoped'
      ) {
        throw new Error('DIRECT_AGENT_SEND_NOT_AUTHORIZED');
      }
      return { ...evidence, recipient: { ...evidence.recipient } };
    };
    const first = await read();
    const current = await read();
    if (!isDeepStrictEqual(first, current)) throw new Error('DIRECT_AGENT_SEND_NOT_AUTHORIZED');

    return jwt.sign(
      {
        hub_address: current.hubAddress,
        tenant_id: current.tenantId,
        project_ids: [],
        hub_principal_id: current.principalId,
        hub_principal_type: 'agent',
        hub_organization_scope: 'unscoped',
        social_agent_instance_id: current.agentInstanceId,
        social_agent_definition_id: current.agentDefinitionId,
        hub_agent_revision: current.agentRevision,
        hub_agent_execution_id: current.executionId,
        token_use: 'hub_direct_agent_send',
      },
      config.privateKey,
      {
        algorithm: 'RS256',
        issuer: config.issuer,
        audience: config.audience,
        subject: current.principalId,
        jwtid: randomUUID(),
        keyid: config.keyId,
        expiresIn: config.ttlSeconds,
      },
    );
  };
}
