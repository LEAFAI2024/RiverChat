import { actionLogItemSchema, actionPolicyInputSchema } from './actionGovernance';
import { actionGovernanceConfigSchema } from './actionConfig';

const instruction = {
  eventId: 'event-1',
  actionId: 'action-1',
  instructionId: 'human-message-1',
  sourceKind: 'message',
  contentOrigin: 'persisted_user_message',
  conversationId: 'conversation-1',
  instructionMessageId: 'human-message-1',
  attempt: 0,
  eventType: 'instruction',
  actor: 'human',
  actorId: 'requester-1',
  content: 'Exact human instruction',
  sourceReference: 'message:human-message-1',
  projectId: '764',
  status: 'received',
  createdAt: '2026-10-24T00:00:00.000Z',
};

test('retains complete original instruction text and real source references', () => {
  const content = 'original '.repeat(4000);
  expect(actionLogItemSchema.parse({ ...instruction, content }).content).toBe(content);
});
test.each([
  { ...instruction, content: undefined },
  { ...instruction, instructionId: 'random-instruction' },
  { ...instruction, instructionMessageId: undefined },
  { ...instruction, contentOrigin: 'ai_draft' },
])('rejects fabricated or incomplete human source: %j', (event) => {
  expect(actionLogItemSchema.safeParse(event).success).toBe(false);
});
test('a durable manual request does not claim a chat conversation or human authorship provenance', () => {
  const {
    conversationId: _conversationId,
    instructionMessageId: _instructionMessageId,
    ...request
  } = instruction;
  expect(
    actionLogItemSchema.safeParse({
      ...request,
      sourceKind: 'whatsapp_request',
      contentOrigin: 'manual_request',
      instructionId: 'durable-request',
      clientRequestId: 'durable-request',
      accountId: 'account-1',
    }).success,
  ).toBe(true);
  expect(
    actionLogItemSchema.safeParse({
      ...instruction,
      sourceKind: 'whatsapp_request',
      clientRequestId: 'human-message-1',
      accountId: 'account-1',
    }).success,
  ).toBe(false);
});
test.each(['completed', 'failed', 'blocked', 'cancelled', 'unconfirmed'])(
  'reports %s independently of approval',
  (reportedOutcome) => {
    expect(
      actionLogItemSchema.safeParse({
        ...instruction,
        eventType: 'report_recorded',
        actor: 'system',
        status: 'reported',
        attempt: 1,
        reportedOutcome,
        reportingStatus: 'reported',
        approvalStatus: 'not_required',
      }).success,
    ).toBe(true);
  },
);
test('does not let a failed, cancelled or unconfirmed action masquerade as completed', () => {
  for (const eventType of ['action_failed', 'action_cancelled', 'action_unconfirmed'])
    expect(
      actionLogItemSchema.safeParse({
        ...instruction,
        eventType,
        status: 'completed',
        attempt: 1,
        executionEvidence: 'fake status',
      }).success,
    ).toBe(false);
});
test('requires configured policy values rather than creating default scores', () => {
  expect(actionPolicyInputSchema.safeParse({ scopeType: 'project', scopeId: '764' }).success).toBe(
    false,
  );
});
test('photo sends stay disabled until the API rollout is explicitly complete', () => {
  expect(actionGovernanceConfigSchema.parse({}).whatsAppActions.photoSendEnabled).toBe(false);
  expect(
    actionGovernanceConfigSchema.parse({
      whatsAppActions: { photoSendEnabled: true },
    }).whatsAppActions.photoSendEnabled,
  ).toBe(true);
});
