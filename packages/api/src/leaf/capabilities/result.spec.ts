import type { CrsAssessment } from '../../actionGovernance/crs';
import { presentOutboundResult } from './result';

const assessment: CrsAssessment = {
  decision: 'requires_approval',
  reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD',
  score: 7,
  threshold: 7,
  policyVersions: [{ scopeType: 'project', scopeId: 'project-internal-id', version: 1 }],
};
const setup = () => ({
  context: 'owner',
  resolve: jest.fn(
    async (
      _context: string,
      _kind: 'draft' | 'sent' | 'uncertain',
      _ref: string,
    ): Promise<string | null> => '/email/draft/1',
  ),
  diagnostic: jest.fn(),
});

it('presents real server assessment and authorized draft reference', async () => {
  const deps = setup();
  expect(
    await presentOutboundResult({
      ...deps,
      assessment,
      outcome: { status: 'awaiting_approval', reference: 'draft' },
    }),
  ).toEqual({
    status: 'awaiting_approval',
    scoreAvailability: 'available',
    thresholdAvailability: 'available',
    linkAvailability: 'available',
    assessment: {
      decision: 'requires_approval',
      reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD',
      scopeTypes: ['project'],
      score: 7,
      threshold: 7,
    },
    draftLink: '/email/draft/1',
  });
  expect(deps.resolve).toHaveBeenCalledWith('owner', 'draft', 'draft');
});

it('preserves unscorable evidence without inventing score or threshold', async () => {
  const deps = setup();
  expect(
    await presentOutboundResult({
      ...deps,
      assessment: { decision: 'unscorable', reasonCode: 'CRS_SCORE_REQUIRED', policyVersions: [] },
      outcome: { status: 'awaiting_approval' },
    }),
  ).toEqual({
    status: 'awaiting_approval',
    scoreAvailability: 'unavailable',
    thresholdAvailability: 'unavailable',
    linkAvailability: 'unavailable',
    assessment: { decision: 'unscorable', reasonCode: 'CRS_SCORE_REQUIRED' },
  });
  expect(deps.resolve).not.toHaveBeenCalled();
});

it('distinguishes an actual zero score from a missing threshold', async () => {
  const deps = setup();
  expect(
    await presentOutboundResult({
      ...deps,
      assessment: {
        decision: 'requires_approval',
        reasonCode: 'CRS_SCORE_ABOVE_THRESHOLD',
        score: 0,
        policyVersions: [],
      },
      outcome: { status: 'awaiting_approval' },
    }),
  ).toMatchObject({
    scoreAvailability: 'available',
    thresholdAvailability: 'unavailable',
    linkAvailability: 'unavailable',
    assessment: { score: 0 },
  });
});

it('omits denied, unavailable and unsafe links without altering sent status', async () => {
  const deps = setup();
  for (const value of [
    null,
    '//evil.example/x',
    'javascript:alert(1)',
    '/\\evil.example',
    'https://evil.example',
  ]) {
    deps.resolve.mockResolvedValueOnce(value);
    expect(
      await presentOutboundResult({ ...deps, outcome: { status: 'sent', reference: 'actual' } }),
    ).toEqual({
      status: 'sent',
      scoreAvailability: 'unavailable',
      thresholdAvailability: 'unavailable',
      linkAvailability: 'unavailable',
    });
  }
  deps.resolve.mockResolvedValueOnce('/email/sent/1');
  expect(
    await presentOutboundResult({ ...deps, outcome: { status: 'sent', reference: 'actual' } }),
  ).toEqual({
    status: 'sent',
    scoreAvailability: 'unavailable',
    thresholdAvailability: 'unavailable',
    linkAvailability: 'available',
    sentLink: '/email/sent/1',
  });
});

it('preserves outcome and avoids exposing invalid private diagnostic text', async () => {
  const deps = setup();
  const invalid = { ...assessment, reasonCode: 'private message', score: NaN };
  expect(
    await presentOutboundResult({
      ...deps,
      assessment: invalid,
      outcome: { status: 'failed', code: 'private message' },
    }),
  ).toEqual({
    status: 'failed',
    scoreAvailability: 'unavailable',
    thresholdAvailability: 'unavailable',
    linkAvailability: 'unavailable',
  });
  expect(deps.diagnostic.mock.calls).toEqual([
    ['OUTBOUND_ASSESSMENT_INVALID'],
    ['OUTBOUND_FAILURE_CODE_INVALID'],
  ]);
});

it('does not resolve references for uncertain outcomes', async () => {
  const deps = setup();
  expect(await presentOutboundResult({ ...deps, outcome: { status: 'uncertain' } })).toEqual({
    status: 'uncertain',
    scoreAvailability: 'unavailable',
    thresholdAvailability: 'unavailable',
    linkAvailability: 'unavailable',
  });
  expect(deps.resolve).not.toHaveBeenCalled();
});
