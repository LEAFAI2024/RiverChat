import type { ActionInstructionSource } from './events';
import { actionEvent, actionReportEvent, instructionEvent } from './events';

const source: ActionInstructionSource = {
  tenantId: 'synthetic-tenant',
  userId: '507f1f77bcf86cd799439011',
  conversationId: 'conversation-1',
  instructionMessageId: 'human-1',
  text: '請查詢 WhatsApp；原文保留：  x\n下一行。',
  createdAt: '2026-10-25T01:00:00.000Z',
  projectId: '764',
};
const event = (status: 'completed' | 'failed' | 'blocked' | 'cancelled' | 'unconfirmed') =>
  actionEvent({
    source,
    actionId: 'action-1',
    attempt: 1,
    eventType: {
      completed: 'action_completed' as const,
      failed: 'action_failed' as const,
      blocked: 'action_blocked' as const,
      cancelled: 'action_cancelled' as const,
      unconfirmed: 'action_unconfirmed' as const,
    }[status],
    actor: 'ai',
    actorId: 'actual-agent-id',
    status,
    createdAt: '2026-10-25T01:01:00.000Z',
    executionEvidence: 'provider:actual-synthetic-receipt',
  });

it('preserves exact original text and persisted creation time across later AI actions', () => {
  const original = instructionEvent(source);
  expect(original.content).toBe(source.text);
  expect(original.createdAt).toBe(source.createdAt);
  expect(original.instructionId).toBe(source.instructionMessageId);
  expect(original.actorId).toBe(source.userId);
  expect(instructionEvent({ ...source })).toEqual(original);
  expect(event('completed').createdAt).not.toBe(original.createdAt);
});

it('keeps tenant, owner, conversation and Project source event IDs independent', () => {
  const ids = [
    source,
    { ...source, tenantId: 'other-tenant' },
    { ...source, userId: '507f1f77bcf86cd799439012' },
    { ...source, conversationId: 'other-conversation' },
    { ...source, projectId: '765' },
  ].map((input) => instructionEvent(input).eventId);
  expect(new Set(ids).size).toBe(ids.length);
});

it.each(['completed', 'failed', 'blocked', 'cancelled', 'unconfirmed'] as const)(
  'records the exact %s outcome in a separate in-app report',
  (outcome) => {
    const terminal = event(outcome);
    const report = actionReportEvent(terminal, source, '2026-10-25T01:02:00.000Z');
    expect(report.reportedOutcome).toBe(outcome);
    expect(report.eventType).toBe('report_recorded');
    expect(report.eventId).not.toBe(terminal.eventId);
    expect(report.actionId).toBe(terminal.actionId);
    expect(report.attempt).toBe(terminal.attempt);
    expect(JSON.parse(report.content!)).toEqual({
      channel: 'action_log',
      recipientUserIds: [source.userId],
      terminalEventId: terminal.eventId,
      outcome,
      externalNotification: 'not_sent',
    });
    expect(report.approvalStatus).toBeUndefined();
  },
);

it('does not collide an uncertainty report with a later confirmed report', () => {
  const pending = actionReportEvent(event('unconfirmed'), source, '2026-10-25T01:02:00.000Z');
  const confirmed = actionReportEvent(event('completed'), source, '2026-10-25T01:03:00.000Z');
  expect(pending.eventId).not.toBe(confirmed.eventId);
});

it('rejects reporting a pending approval as a terminal outcome', () => {
  const pending = actionEvent({
    source,
    actionId: 'action-1',
    attempt: 1,
    eventType: 'action_blocked',
    actor: 'system',
    actorId: 'actual-system-id',
    status: 'awaiting_approval',
    createdAt: '2026-10-25T01:01:00.000Z',
  });
  expect(() => actionReportEvent(pending, source, '2026-10-25T01:02:00.000Z')).toThrow(
    'ACTION_REPORT_TERMINAL_REQUIRED',
  );
});

it('does not attach a report to a different Project or human instruction', () => {
  expect(() =>
    actionReportEvent(event('completed'), { ...source, projectId: '765' }, source.createdAt),
  ).toThrow('ACTION_REPORT_SOURCE_MISMATCH');
  expect(() =>
    actionReportEvent(
      event('completed'),
      { ...source, instructionMessageId: 'human-other' },
      source.createdAt,
    ),
  ).toThrow('ACTION_REPORT_SOURCE_MISMATCH');
});
