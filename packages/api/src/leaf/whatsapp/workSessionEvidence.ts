import type { ActionLogItem, CapabilityExecutionOperationBinding } from 'librechat-data-provider';
import type { CapabilityWorkExecutionAuthority } from '@librechat/data-schemas';
type HubNativeContext = Parameters<CapabilityWorkExecutionAuthority['authorizeDispatch']>[0];
import type { WhatsAppExecutionIdentity } from '../../actionGovernance/identity';
import { FoundationError } from '../foundation/types';

const evidenceKind = 'whatsapp-work-session-v2';
const identifier = (value: string): boolean =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;

export interface WhatsAppWorkSessionBinding {
  workId: string;
  runId: string;
  conversationId: string;
  argumentsDigest: string;
  operationId: string;
  attemptId: string;
  toolCallId: string;
  executingAgentId: string;
}

export interface WhatsAppWorkSessionEvidenceRefs {
  workId: string;
  runId: string;
  conversationId: string;
  argumentsDigest: string;
  operationId: string;
  attemptId: string;
  toolCallId: string;
  executingAgentId: string;
  outcomeEvidenceRef: string;
  rawEvidenceRef: string;
  eventId: string;
  actionId: string;
  toolName: string;
  status: ActionLogItem['status'];
}

interface StoredEvidence {
  kind: typeof evidenceKind;
  binding: WhatsAppWorkSessionBinding;
  nativeEvidence?: string;
}

export function parseWhatsAppWorkSessionBinding(
  executionEvidence: string | undefined,
): WhatsAppWorkSessionBinding | undefined {
  return storedEvidence(executionEvidence)?.binding;
}

export function workSessionExecutionEvidence(
  nativeEvidence: string | undefined,
  binding: WhatsAppWorkSessionBinding | undefined,
): string | undefined {
  if (!binding) return nativeEvidence;
  if (
    !identifier(binding.workId) ||
    !identifier(binding.runId) ||
    !identifier(binding.conversationId) ||
    !/^[a-f0-9]{64}$/i.test(binding.argumentsDigest) ||
    !identifier(binding.operationId) ||
    !identifier(binding.attemptId) ||
    !identifier(binding.toolCallId) ||
    !identifier(binding.executingAgentId)
  )
    throw new FoundationError('WHATSAPP_WORK_SESSION_BINDING_INVALID');
  const encoded = JSON.stringify({
    kind: evidenceKind,
    binding,
    ...(nativeEvidence !== undefined ? { nativeEvidence } : {}),
  } satisfies StoredEvidence);
  if (encoded.length > 2000) throw new FoundationError('WHATSAPP_WORK_SESSION_EVIDENCE_TOO_LARGE');
  return encoded;
}

function storedEvidence(value: string | undefined): StoredEvidence | undefined {
  if (!value || value.length > 2000) return undefined;
  try {
    const candidate: unknown = JSON.parse(value);
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return undefined;
    const record = candidate as Record<string, unknown>;
    const binding = record.binding;
    if (
      record.kind !== evidenceKind ||
      !binding ||
      typeof binding !== 'object' ||
      Array.isArray(binding)
    )
      return undefined;
    const item = binding as Record<string, unknown>;
    if (
      !identifier(item.workId as string) ||
      !identifier(item.runId as string) ||
      !identifier(item.conversationId as string) ||
      !/^[a-f0-9]{64}$/i.test(item.argumentsDigest as string) ||
      !identifier(item.operationId as string) ||
      !identifier(item.attemptId as string) ||
      !identifier(item.toolCallId as string) ||
      !identifier(item.executingAgentId as string) ||
      (record.nativeEvidence !== undefined && typeof record.nativeEvidence !== 'string')
    )
      return undefined;
    return {
      kind: evidenceKind,
      binding: {
        workId: item.workId as string,
        runId: item.runId as string,
        conversationId: item.conversationId as string,
        argumentsDigest: item.argumentsDigest as string,
        operationId: item.operationId as string,
        attemptId: item.attemptId as string,
        toolCallId: item.toolCallId as string,
        executingAgentId: item.executingAgentId as string,
      },
      ...(typeof record.nativeEvidence === 'string'
        ? { nativeEvidence: record.nativeEvidence }
        : {}),
    };
  } catch {
    return undefined;
  }
}

function reference(kind: 'outcome' | 'raw', eventId: string): string {
  return `whatsapp-action-outbox:v2:${kind}:${Buffer.from(eventId).toString('base64url')}`;
}

/** Resolves an exact persisted terminal event using only the Hub's canonical scope and attempt. */
export async function resolveWhatsAppWorkSessionCapabilityEvidence(input: {
  outbox: {
    get(scope: {
      tenantId: string;
      userId: string;
      eventId: string;
    }): Promise<ActionLogItem | null>;
  };
  scope: HubNativeContext['scope'];
  operation: CapabilityExecutionOperationBinding;
  attempt: HubNativeContext['attempt'];
  evidenceRef: string;
  kind: 'outcome' | 'raw';
}): Promise<{ event: ActionLogItem; nativeEvidence: string } | undefined> {
  const match = new RegExp(`^whatsapp-action-outbox:v2:${input.kind}:([A-Za-z0-9_-]+)$`).exec(
    input.evidenceRef,
  );
  if (!match) return undefined;
  const eventId = Buffer.from(match[1], 'base64url').toString('utf8');
  if (!eventId || Buffer.from(eventId).toString('base64url') !== match[1]) return undefined;
  const event = await input.outbox.get({
    tenantId:
      input.scope.nativeDataScope.kind === 'tenant'
        ? input.scope.nativeDataScope.tenantId
        : input.scope.tenantId,
    userId: input.scope.userId,
    eventId,
  });
  if (
    !event ||
    event.conversationId !== input.scope.conversationId ||
    event.attempt !== 1 ||
    event.actorId !== input.operation.executingAgentId ||
    event.toolName !== input.operation.descriptor.toolName ||
    !(
      (event.eventType === 'action_completed' && event.status === 'completed') ||
      (event.eventType === 'action_unconfirmed' && event.status === 'unconfirmed')
    )
  )
    return undefined;
  const stored = storedEvidence(event.executionEvidence);
  const binding = stored?.binding;
  if (
    !stored?.nativeEvidence ||
    !binding ||
    binding.workId !== input.scope.work.reference.referenceId ||
    binding.runId !== input.scope.runId ||
    binding.conversationId !== input.scope.conversationId ||
    binding.argumentsDigest !== input.attempt.argumentsDigest ||
    binding.operationId !== input.operation.operationId ||
    binding.attemptId !== input.attempt.attemptId ||
    binding.toolCallId !== input.attempt.toolCallId ||
    binding.executingAgentId !== input.operation.executingAgentId
  )
    return undefined;
  return { event, nativeEvidence: stored.nativeEvidence };
}

export async function readWhatsAppWorkSessionEvidence(input: {
  outbox: {
    listRun(scope: {
      tenantId: string;
      userId: string;
      conversationId: string;
      assistantMessageId: string;
      runEpoch: number;
    }): Promise<ActionLogItem[]>;
  };
  identity: WhatsAppExecutionIdentity;
  actionId?: string;
  binding: WhatsAppWorkSessionBinding;
}): Promise<WhatsAppWorkSessionEvidenceRefs | undefined> {
  if (
    !identifier(input.binding.operationId) ||
    !identifier(input.binding.attemptId) ||
    input.binding.toolCallId !== input.identity.toolCallId
  )
    throw new Error('WHATSAPP_WORK_SESSION_BINDING_INVALID');
  const events = await input.outbox.listRun({
    tenantId: input.identity.tenantId,
    userId: input.identity.userId,
    conversationId: input.identity.conversationId,
    assistantMessageId: input.identity.assistantMessageId,
    runEpoch: input.identity.runEpoch,
  });
  const mapped = events.filter((event) => {
    const record = storedEvidence(event.executionEvidence);
    return (
      record?.binding.operationId === input.binding.operationId &&
      record.binding.attemptId === input.binding.attemptId &&
      record.binding.toolCallId === input.binding.toolCallId
    );
  });
  const mappedActionIds = new Set(mapped.map((event) => event.actionId));
  if (mappedActionIds.size > 1)
    throw new FoundationError('WHATSAPP_WORK_SESSION_EVIDENCE_CONFLICT');
  const mappedActionId = input.actionId ?? [...mappedActionIds][0];
  if (!mappedActionId) return undefined;
  const conflictingMapping = events.some((event) => {
    if (event.actionId !== mappedActionId) return false;
    const record = storedEvidence(event.executionEvidence);
    return (
      record !== undefined &&
      (record.binding.operationId !== input.binding.operationId ||
        record.binding.attemptId !== input.binding.attemptId ||
        record.binding.toolCallId !== input.binding.toolCallId ||
        record.binding.workId !== input.binding.workId ||
        record.binding.runId !== input.binding.runId ||
        record.binding.conversationId !== input.binding.conversationId ||
        record.binding.argumentsDigest !== input.binding.argumentsDigest ||
        record.binding.executingAgentId !== input.binding.executingAgentId)
    );
  });
  if (conflictingMapping) throw new FoundationError('WHATSAPP_WORK_SESSION_EVIDENCE_CONFLICT');
  if (mapped.length === 0) return undefined;
  if (
    mapped.some(
      (event) =>
        event.actionId !== mappedActionId ||
        event.attempt !== 1 ||
        event.actorId !== input.binding.executingAgentId,
    ) ||
    new Set(mapped.map((event) => event.actionId)).size !== 1
  )
    throw new FoundationError('WHATSAPP_WORK_SESSION_EVIDENCE_CONFLICT');
  const matches = mapped;
  const terminal = matches.filter((event) =>
    [
      'action_completed',
      'action_failed',
      'action_blocked',
      'action_cancelled',
      'action_unconfirmed',
    ].includes(event.eventType),
  );
  if (terminal.length === 0) return undefined;
  if (terminal.length !== 1) throw new Error('WHATSAPP_WORK_SESSION_EVIDENCE_CONFLICT');
  const event = terminal[0];
  const record = storedEvidence(event.executionEvidence);
  if (!record?.nativeEvidence) return undefined;
  const outcomeEvidenceRef = reference('outcome', event.eventId);
  return {
    workId: input.binding.workId,
    runId: input.binding.runId,
    conversationId: input.binding.conversationId,
    argumentsDigest: input.binding.argumentsDigest,
    operationId: input.binding.operationId,
    attemptId: input.binding.attemptId,
    toolCallId: input.binding.toolCallId,
    executingAgentId: input.binding.executingAgentId,
    outcomeEvidenceRef,
    rawEvidenceRef: reference('raw', event.eventId),
    eventId: event.eventId,
    actionId: event.actionId,
    toolName: event.toolName ?? input.identity.toolName,
    status: event.status,
  };
}

/** Resolves a source reference only inside the caller's already-authorized native run scope. */
export async function resolveWhatsAppWorkSessionEvidenceRef(input: {
  outbox: {
    get(scope: {
      tenantId: string;
      userId: string;
      eventId: string;
    }): Promise<ActionLogItem | null>;
  };
  identity: WhatsAppExecutionIdentity;
  actionId: string;
  binding: WhatsAppWorkSessionBinding;
  reference: string;
}): Promise<{ event: ActionLogItem; nativeEvidence: string } | undefined> {
  const match = /^whatsapp-action-outbox:v2:(?:outcome|raw):([A-Za-z0-9_-]+)$/.exec(
    input.reference,
  );
  if (!match) return undefined;
  let eventId: string;
  try {
    eventId = Buffer.from(match[1], 'base64url').toString('utf8');
  } catch {
    return undefined;
  }
  if (!eventId || Buffer.from(eventId).toString('base64url') !== match[1]) return undefined;
  const event = await input.outbox.get({
    tenantId: input.identity.tenantId,
    userId: input.identity.userId,
    eventId,
  });
  if (
    !event ||
    event.actionId !== input.actionId ||
    event.conversationId !== input.identity.conversationId ||
    event.relatedObject?.id !== `${input.identity.assistantMessageId}:${input.identity.runEpoch}` ||
    ![
      'action_completed',
      'action_failed',
      'action_blocked',
      'action_cancelled',
      'action_unconfirmed',
    ].includes(event.eventType)
  )
    return undefined;
  const record = storedEvidence(event.executionEvidence);
  if (
    !record?.nativeEvidence ||
    record.binding.operationId !== input.binding.operationId ||
    record.binding.attemptId !== input.binding.attemptId ||
    record.binding.toolCallId !== input.binding.toolCallId ||
    record.binding.workId !== input.binding.workId ||
    record.binding.runId !== input.binding.runId ||
    record.binding.conversationId !== input.binding.conversationId ||
    record.binding.argumentsDigest !== input.binding.argumentsDigest ||
    record.binding.executingAgentId !== input.binding.executingAgentId ||
    event.actorId !== input.binding.executingAgentId ||
    event.toolName !== input.identity.toolName
  )
    return undefined;
  return { event, nativeEvidence: record.nativeEvidence };
}
