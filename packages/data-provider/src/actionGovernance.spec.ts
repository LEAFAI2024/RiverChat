import {
  actionLogItemSchema,
  actionPolicyInputSchema,
  parseWhatsAppOutboundPresentation,
  parseWhatsAppOutboundResult,
  serializeWhatsAppOutboundPresentation,
  whatsappOutboundPresentationSchema,
} from './actionGovernance';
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
test('retired approval controls are rejected from saved policy inputs', () => {
  const defaults = actionGovernanceConfigSchema.parse({}).policyDefaults;
  expect(
    actionPolicyInputSchema.safeParse({
      ...defaults,
      scopeType: 'project',
      scopeId: '764',
      automaticExecutionEnabled: true,
      mandatoryApproval: true,
    }).success,
  ).toBe(false);
});
test('old policy defaults are stripped when loading configuration', () => {
  const currentDefaults = actionGovernanceConfigSchema.parse({}).policyDefaults;
  expect(
    actionGovernanceConfigSchema.parse({
      policyDefaults: {
        ...currentDefaults,
        automaticExecutionEnabled: false,
        mandatoryApproval: true,
      },
    }).policyDefaults,
  ).toEqual(currentDefaults);
});
test('photo sends stay disabled until the API rollout is explicitly complete', () => {
  expect(actionGovernanceConfigSchema.parse({}).whatsAppActions.photoSendEnabled).toBe(false);
  expect(
    actionGovernanceConfigSchema.parse({
      whatsAppActions: { photoSendEnabled: true },
    }).whatsAppActions.photoSendEnabled,
  ).toBe(true);
});

test('round trips only server-authored CRS status and a validated local link', () => {
  const presentation = {
    status: 'awaiting_approval',
    scoreAvailability: 'unavailable',
    thresholdAvailability: 'unavailable',
    linkAvailability: 'unavailable',
    assessment: { decision: 'unscorable', reasonCode: 'CRS_SCORE_REQUIRED' },
  } as const;
  const serialized = serializeWhatsAppOutboundPresentation(presentation);
  expect(serialized).toMatch(/^LEAF_WHATSAPP_CRS_V1:/);
  expect(parseWhatsAppOutboundPresentation(serialized)).toEqual(presentation);
});

test('accepts structured send results only when their CRS and result-link contract is valid', () => {
  const result = {
    status: 'sent',
    scoreAvailability: 'available',
    thresholdAvailability: 'available',
    linkAvailability: 'unavailable',
    assessment: {
      decision: 'auto_execute',
      reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED',
      score: 6,
      threshold: 10,
    },
  } as const;
  expect(parseWhatsAppOutboundResult(result)).toEqual(result);
  expect(
    parseWhatsAppOutboundResult({ ...result, sentLink: 'https://attacker.invalid/message' }),
  ).toBeUndefined();
});

test.each([
  {
    status: 'awaiting_approval',
    scoreAvailability: 'available',
    thresholdAvailability: 'available',
    linkAvailability: 'available',
    draftLink: 'https://attacker.invalid/whatsapp',
  },
  {
    status: 'sent',
    scoreAvailability: 'available',
    thresholdAvailability: 'available',
    linkAvailability: 'available',
    sentLink: '//attacker.invalid/whatsapp',
  },
])('rejects outbound presentation with an external link: %j', (presentation) => {
  expect(whatsappOutboundPresentationSchema.safeParse(presentation).success).toBe(false);
  expect(serializeWhatsAppOutboundPresentation(presentation)).toBeUndefined();
});

test('fails closed on malformed, oversized or unrecognized approval metadata', () => {
  expect(parseWhatsAppOutboundPresentation(undefined)).toBeUndefined();
  expect(parseWhatsAppOutboundPresentation('untrusted reason')).toBeUndefined();
  expect(
    parseWhatsAppOutboundPresentation(`LEAF_WHATSAPP_CRS_V1:${'{'.repeat(9000)}`),
  ).toBeUndefined();
});
