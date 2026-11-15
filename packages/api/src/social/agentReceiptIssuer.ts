import jwt from 'jsonwebtoken';
import { isDeepStrictEqual } from 'node:util';
import { createPrivateKey, randomUUID } from 'node:crypto';
import type { HubV2Recipient } from './v2';

type Evidence = {
  ownerUserId: string;
  messageId: string;
  recipient: HubV2Recipient;
  /** Host must establish durable persistence for this exact message and recipient. */
  persisted: boolean;
  /** Host must establish both a prior connector receipt and agent acceptance. */
  accepted: boolean;
};

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 1024 && value.trim() === value;

/**
 * Server-only v2 receipt signer. The host must load durable evidence and check current agent
 * authority independently; this factory does not provide either source or install a route.
 * Rechecking cannot make revocation and signing atomic across services.
 */
export function createAgentReceiptIssuer(input: {
  issuer: string;
  audience: string;
  accessAudience: string;
  connectorId: string;
  keyId: string;
  privateKey: string;
  ttlSeconds: number;
  loadEvidence: (ownerUserId: string, messageId: string) => Promise<Evidence | null>;
  authorize: (evidence: Readonly<Evidence>) => Promise<boolean>;
}) {
  const config = Object.freeze({ ...input });
  if (
    ![
      config.issuer,
      config.audience,
      config.accessAudience,
      config.connectorId,
      config.keyId,
    ].every(text) ||
    typeof config.privateKey !== 'string' ||
    config.privateKey.trim().length === 0 ||
    config.audience === config.accessAudience ||
    !Number.isSafeInteger(config.ttlSeconds) ||
    config.ttlSeconds < 1 ||
    config.ttlSeconds > 60 ||
    typeof config.loadEvidence !== 'function' ||
    typeof config.authorize !== 'function'
  )
    throw new Error('INVALID_RECEIPT_ISSUER_CONFIG');

  return async (
    ownerUserId: string,
    messageId: string,
    kind: 'connector_persisted' | 'agent_ack',
  ): Promise<string> => {
    if (
      !text(ownerUserId) ||
      !text(messageId) ||
      !['connector_persisted', 'agent_ack'].includes(kind)
    )
      throw new Error('INVALID_RECEIPT_SUBJECT');
    async function checked(): Promise<Readonly<Evidence>> {
      const evidence = await config.loadEvidence(ownerUserId, messageId);
      if (!evidence || evidence.ownerUserId !== ownerUserId || evidence.messageId !== messageId)
        throw new Error('RECEIPT_NOT_AUTHORIZED');
      const r = evidence.recipient;
      if (
        !r ||
        ![r.tenantId, r.address, r.principalId, r.ownerId].every(text) ||
        r.principalType !== 'agent' ||
        !(r.projectScope === 'project'
          ? text(r.projectId)
          : ['individual', 'unscoped'].includes(r.projectScope) && r.projectId === null) ||
        !(r.organizationScope === 'organization'
          ? text(r.organizationId)
          : ['individual', 'unscoped'].includes(r.organizationScope) &&
            r.organizationId === null) ||
        evidence.persisted !== true ||
        (kind === 'agent_ack' && evidence.accepted !== true)
      )
        throw new Error('RECEIPT_NOT_AUTHORIZED');
      const snapshot = Object.freeze({ ...evidence, recipient: Object.freeze({ ...r }) });
      if ((await config.authorize(snapshot)) !== true) throw new Error('RECEIPT_NOT_AUTHORIZED');
      return snapshot;
    }
    const first = await checked();
    const second = await checked();
    if (JSON.stringify(first) !== JSON.stringify(second)) throw new Error('RECEIPT_NOT_AUTHORIZED');
    const r = second.recipient;
    const isAck = kind === 'agent_ack';
    const actor = isAck ? r.principalId : config.connectorId;
    return jwt.sign(
      {
        token_use: 'hub_receipt',
        scope: `hub.receipt.${kind}`,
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
        hub_receipt_actor_type: isAck ? 'agent' : 'connector',
        hub_receipt_actor_id: actor,
        ...(isAck ? { hub_receipt_actor_owner_id: r.ownerId } : { hub_connector_id: actor }),
      },
      config.privateKey,
      {
        algorithm: 'RS256',
        issuer: config.issuer,
        audience: config.audience,
        subject: actor,
        jwtid: randomUUID(),
        keyid: config.keyId,
        expiresIn: config.ttlSeconds,
      },
    );
  };
}

type DirectEvidence = {
  messageId: string;
  recipient: HubV2Recipient;
  agentInstanceId: string;
  agentDefinitionId: string;
  agentRevision: number;
  workloadId: string;
  persisted: true;
  acceptedExecutionId: string | null;
  execution?: {
    mode: 'fire' | 'continue';
    executionId: string;
    status: 'succeeded' | 'failed';
    outcome: 'applied' | 'completed_no_action' | 'failed' | 'cancelled';
    deliveryId: string;
    sourceId: string;
    deliveryStatus: 'succeeded';
    attempt: number;
    generationCreatedAt: number;
    settledAt: number;
    conversationId?: string;
    parentMessageId?: string;
    inputMessageId?: string;
    responseMessageId?: string;
  };
};

/** Signs ownerless direct-Agent receipts only from current durable inbox and execution evidence. */
export function createDirectAgentReceiptIssuer(input: {
  issuer: string;
  audience: string;
  accessAudience: string;
  keyId: string;
  privateKey: string;
  ttlSeconds: number;
  loadEvidence: (workloadId: string, messageId: string) => Promise<DirectEvidence | null>;
  authorize: (evidence: Readonly<DirectEvidence>) => Promise<boolean>;
}) {
  const config = Object.freeze({ ...input });
  if (
    ![config.issuer, config.audience, config.accessAudience, config.keyId].every(text) ||
    config.audience === config.accessAudience ||
    typeof config.privateKey !== 'string' ||
    !config.privateKey.trim() ||
    !Number.isSafeInteger(config.ttlSeconds) ||
    config.ttlSeconds < 1 ||
    config.ttlSeconds > 60 ||
    typeof config.loadEvidence !== 'function' ||
    typeof config.authorize !== 'function'
  )
    throw new Error('INVALID_DIRECT_RECEIPT_ISSUER_CONFIG');
  const privateKey = createPrivateKey(config.privateKey);
  if (
    privateKey.type !== 'private' ||
    privateKey.asymmetricKeyType !== 'rsa' ||
    (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048
  )
    throw new Error('INVALID_DIRECT_RECEIPT_ISSUER_KEY');

  return async (
    workloadId: string,
    messageId: string,
    kind: 'connector_persisted' | 'agent_ack',
  ): Promise<string> => {
    if (
      !text(workloadId) ||
      !text(messageId) ||
      !['connector_persisted', 'agent_ack'].includes(kind)
    )
      throw new Error('INVALID_DIRECT_RECEIPT_SUBJECT');
    const check = async () => {
      const evidence = await config.loadEvidence(workloadId, messageId);
      const r = evidence?.recipient;
      if (
        !evidence ||
        evidence.messageId !== messageId ||
        evidence.workloadId !== workloadId ||
        evidence.persisted !== true ||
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
        !Number.isSafeInteger(evidence.agentRevision) ||
        evidence.agentRevision < 1 ||
        (kind === 'connector_persisted'
          ? evidence.acceptedExecutionId !== null || evidence.execution !== undefined
          : !text(evidence.acceptedExecutionId) ||
            !evidence.execution ||
            evidence.acceptedExecutionId !== evidence.execution.executionId ||
            !text(evidence.execution.executionId) ||
            !text(evidence.execution.deliveryId) ||
            !text(evidence.execution.sourceId) ||
            evidence.execution.deliveryStatus !== 'succeeded' ||
            !Number.isSafeInteger(evidence.execution.attempt) ||
            evidence.execution.attempt < 1 ||
            !Number.isSafeInteger(evidence.execution.generationCreatedAt) ||
            evidence.execution.generationCreatedAt < 0 ||
            !Number.isSafeInteger(evidence.execution.settledAt) ||
            evidence.execution.settledAt < 1 ||
            !['succeeded', 'failed'].includes(evidence.execution.status) ||
            !['applied', 'completed_no_action', 'failed', 'cancelled'].includes(
              evidence.execution.outcome,
            ) ||
            (evidence.execution.status === 'failed') !==
              (evidence.execution.outcome === 'failed' ||
                evidence.execution.outcome === 'cancelled') ||
            (evidence.execution.mode === 'continue'
              ? ![
                  evidence.execution.conversationId,
                  evidence.execution.parentMessageId,
                  evidence.execution.inputMessageId,
                ].every((value) => text(value) && value.length <= 255)
              : evidence.execution.mode !== 'fire' ||
                evidence.execution.conversationId !== undefined ||
                evidence.execution.parentMessageId !== undefined ||
                evidence.execution.inputMessageId !== undefined ||
                evidence.execution.responseMessageId !== undefined))
      )
        throw new Error('DIRECT_RECEIPT_NOT_AUTHORIZED');
      const snapshot = Object.freeze({
        ...evidence,
        recipient: Object.freeze({ ...r }),
        ...(evidence.execution != null && {
          execution: Object.freeze({ ...evidence.execution }),
        }),
      });
      if ((await config.authorize(snapshot)) !== true)
        throw new Error('DIRECT_RECEIPT_NOT_AUTHORIZED');
      return snapshot;
    };
    const first = await check();
    const current = await check();
    if (!isDeepStrictEqual(first, current)) throw new Error('DIRECT_RECEIPT_NOT_AUTHORIZED');
    const r = current.recipient;
    const isAck = kind === 'agent_ack';
    const actorId = isAck ? r.principalId : workloadId;
    return jwt.sign(
      {
        token_use: 'hub_direct_agent_receipt',
        scope: `hub.receipt.${kind}`,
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
        hub_social_agent_revision: current.agentRevision,
        hub_agent_workload_id: workloadId,
        hub_receipt_actor_type: isAck ? 'agent' : 'connector',
        hub_receipt_actor_id: actorId,
        ...(isAck
          ? { hub_agent_execution_id: current.acceptedExecutionId }
          : { hub_connector_id: workloadId }),
        ...(current.execution != null && {
          hub_agent_execution_mode: current.execution.mode,
          hub_agent_execution_status: current.execution.status,
          hub_agent_execution_outcome: current.execution.outcome,
          hub_agent_trigger_delivery_id: current.execution.deliveryId,
          hub_agent_trigger_source_id: current.execution.sourceId,
          hub_agent_delivery_status: current.execution.deliveryStatus,
          hub_agent_trigger_attempt: current.execution.attempt,
          hub_agent_generation_created_at: current.execution.generationCreatedAt,
          hub_agent_handling_settled_at: current.execution.settledAt,
          ...(current.execution.mode === 'continue' && {
            hub_agent_conversation_id: current.execution.conversationId,
            hub_agent_parent_message_id: current.execution.parentMessageId,
            hub_agent_input_message_id: current.execution.inputMessageId,
            ...(current.execution.responseMessageId != null && {
              hub_agent_response_message_id: current.execution.responseMessageId,
            }),
          }),
        }),
      },
      privateKey,
      {
        algorithm: 'RS256',
        issuer: config.issuer,
        audience: config.audience,
        subject: actorId,
        jwtid: randomUUID(),
        keyid: config.keyId,
        expiresIn: config.ttlSeconds,
      },
    );
  };
}
