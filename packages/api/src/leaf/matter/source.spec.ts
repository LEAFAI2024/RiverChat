import { prepareMatterCapture } from './source';

const observation = {
  kind: 'intent' as const,
  title: 'Seek a business partnership',
  intentSummary: 'Explore a partnership with a property management company',
  metaScore: 4,
  importanceScore: 5,
  boundary: 'continue' as const,
};

const input = {
  tenantId: 'tenant',
  actorId: 'user',
  conversationId: 'conversation',
  sourceMessageId: 'message',
  responseMessageId: 'response',
  sourceInstance: 'pms',
  sourceProjectId: '764',
  target: 'project' as const,
  targetProjectId: '764',
  observation,
  policy: { minimumScore: 3, segmentIdleTimeoutHours: 24 },
  source: {
    user: 'user',
    tenantId: 'tenant',
    conversationId: 'conversation',
    messageId: 'message',
    createdAt: '2026-11-27T06:52:00.000Z',
    isCreatedByUser: true,
    text: 'Please help me find five nearby property management companies.',
  },
  response: {
    user: 'user',
    tenantId: 'tenant',
    conversationId: 'conversation',
    messageId: 'response',
    parentMessageId: 'message',
    createdAt: '2026-11-27T06:52:03.000Z',
    isCreatedByUser: false,
    content: [{ type: 'text', text: 'I will look for potential partnership opportunities.' }],
  },
};

it('builds a compact scored observation with source anchors, not copied chat text', () => {
  const result = prepareMatterCapture(input);
  expect(result).toEqual(prepareMatterCapture(input));
  expect(result.observation).toMatchObject({
    title: observation.title,
    intentSummary: observation.intentSummary,
    metaScore: observation.metaScore,
    importanceScore: observation.importanceScore,
    boundary: observation.boundary,
  });
  expect(result.observation.observationKey).toMatch(/^[a-f0-9]{64}$/u);
  expect(result.source.revision).toMatch(/^[a-f0-9]{64}$/u);
  expect(result.source.responseRevision).toMatch(/^[a-f0-9]{64}$/u);
  expect(result.source.sourceCreatedAt).toBe(input.source.createdAt);
  expect(result.source.responseCreatedAt).toBe(input.response.createdAt);
  expect(JSON.stringify(result)).not.toContain(input.source.text);
  expect(JSON.stringify(result)).not.toContain(input.response.content[0].text);
});

it('rejects non-user, social, private, incomplete, or mismatched source records', () => {
  expect(() =>
    prepareMatterCapture({ ...input, source: { ...input.source, isCreatedByUser: false } }),
  ).toThrow('MATTER_SOURCE_INVALID');
  expect(() =>
    prepareMatterCapture({
      ...input,
      source: { ...input.source, socialDelivery: { kind: 'agent' } },
    }),
  ).toThrow('MATTER_SOURCE_INVALID');
  expect(() =>
    prepareMatterCapture({ ...input, source: { ...input.source, privacyRevision: 'private' } }),
  ).toThrow('MATTER_SOURCE_INVALID');
  expect(() =>
    prepareMatterCapture({ ...input, response: { ...input.response, parentMessageId: 'other' } }),
  ).toThrow('MATTER_SOURCE_INVALID');
  expect(() => prepareMatterCapture({ ...input, targetProjectId: 'other' })).toThrow(
    'MATTER_SOURCE_INVALID',
  );
});

it('rejects weak or invalid observations and policy instead of persisting a substitute', () => {
  expect(() =>
    prepareMatterCapture({ ...input, observation: { ...observation, metaScore: 2 } }),
  ).toThrow('MATTER_CAPTURE_INVALID');
  expect(() =>
    prepareMatterCapture({ ...input, policy: { minimumScore: 0, segmentIdleTimeoutHours: 24 } }),
  ).toThrow('MATTER_POLICY_INVALID');
  expect(() =>
    prepareMatterCapture({ ...input, observation: { ...observation, intentSummary: '意圖摘要' } }),
  ).toThrow('MATTER_OBSERVATION_INVALID');
});
