import { createHash } from 'node:crypto';
import { actionLogItemSchema } from 'librechat-data-provider';
import type { ActionLogItem } from 'librechat-data-provider';

export interface ActionInstructionSource {
  tenantId: string;
  userId: string;
  conversationId: string;
  instructionMessageId: string;
  text: string;
  createdAt: string;
  projectId: string;
  /** Actual native chat namespace, distinct from the verified LEAF business tenant above. */
  nativeTenantId?: string;
}

export function actionEventId(parts: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function reference(source: ActionInstructionSource): string {
  return `conversation:${source.conversationId}:message:${source.instructionMessageId}`;
}

/** The same persisted instruction is recorded once within its exact Project source scope. */
export function instructionEvent(source: ActionInstructionSource): ActionLogItem {
  const identity = actionEventId([
    source.tenantId,
    source.userId,
    source.conversationId,
    source.instructionMessageId,
    source.projectId,
  ]);
  return actionLogItemSchema.parse({
    eventId: `instruction:${identity}`,
    actionId: `instruction:${identity}`,
    instructionId: source.instructionMessageId,
    sourceKind: 'message',
    contentOrigin: 'persisted_user_message',
    conversationId: source.conversationId,
    instructionMessageId: source.instructionMessageId,
    attempt: 0,
    eventType: 'instruction',
    actor: 'human',
    actorId: source.userId,
    content: source.text,
    sourceReference: reference(source),
    projectId: source.projectId,
    executionEvidence: JSON.stringify({
      nativeScope: source.nativeTenantId === undefined ? 'unscoped' : 'tenant',
      nativeTenantId: source.nativeTenantId ?? null,
    }),
    groupId: source.projectId,
    status: 'received',
    createdAt: source.createdAt,
  });
}

export interface ActionEventInput {
  source: ActionInstructionSource;
  actionId: string;
  attempt: number;
  eventType: Exclude<ActionLogItem['eventType'], 'instruction'>;
  actor: ActionLogItem['actor'];
  actorId: string;
  status: ActionLogItem['status'];
  createdAt: string;
  content?: string;
  contentOrigin?: ActionLogItem['contentOrigin'];
  toolName?: string;
  crs?: ActionLogItem['crs'];
  approvalStatus?: ActionLogItem['approvalStatus'];
  executionEvidence?: string;
  reportingStatus?: ActionLogItem['reportingStatus'];
  reportedOutcome?: ActionLogItem['reportedOutcome'];
  relatedObject?: ActionLogItem['relatedObject'];
}

/** Callers supply actual event times; an original instruction never takes a new clock time. */
export function actionEvent(input: ActionEventInput): ActionLogItem {
  const { source, ...event } = input;
  const supplied = Object.fromEntries(
    Object.entries(event).filter(([, value]) => value !== undefined),
  );
  return actionLogItemSchema.parse({
    ...supplied,
    eventId: actionEventId([
      source.tenantId,
      source.userId,
      input.actionId,
      String(input.attempt),
      input.eventType,
      ...(input.reportedOutcome ? [input.reportedOutcome] : []),
      ...(input.approvalStatus ? [input.approvalStatus] : []),
    ]),
    instructionId: source.instructionMessageId,
    sourceKind: 'message',
    contentOrigin: input.contentOrigin ?? 'ai_draft',
    conversationId: source.conversationId,
    instructionMessageId: source.instructionMessageId,
    sourceReference: reference(source),
    groupId: source.projectId,
    projectId: source.projectId,
  });
}

/** A report record identifies the exact terminal event; it does not claim an external notification. */
export function actionReportEvent(
  terminal: ActionLogItem,
  source: ActionInstructionSource,
  recordedAt: string,
): ActionLogItem {
  const verified = actionLogItemSchema.parse(terminal);
  const outcome = verified.status;
  if (
    outcome !== 'completed' &&
    outcome !== 'failed' &&
    outcome !== 'blocked' &&
    outcome !== 'cancelled' &&
    outcome !== 'unconfirmed'
  )
    throw new Error('ACTION_REPORT_TERMINAL_REQUIRED');
  if (
    verified.sourceKind !== 'message' ||
    verified.conversationId !== source.conversationId ||
    verified.instructionMessageId !== source.instructionMessageId ||
    verified.projectId !== source.projectId ||
    verified.groupId !== source.projectId
  )
    throw new Error('ACTION_REPORT_SOURCE_MISMATCH');
  return actionEvent({
    source,
    actionId: terminal.actionId,
    attempt: terminal.attempt,
    eventType: 'report_recorded',
    actor: 'system',
    actorId: 'whatsapp-action-reporting',
    status: 'reported',
    createdAt: recordedAt,
    content: JSON.stringify({
      channel: 'action_log',
      recipientUserIds: [source.userId],
      terminalEventId: terminal.eventId,
      outcome,
      externalNotification: 'not_sent',
    }),
    reportedOutcome: outcome,
    reportingStatus: 'reported',
    executionEvidence: `action-log:${terminal.eventId}`,
  });
}
