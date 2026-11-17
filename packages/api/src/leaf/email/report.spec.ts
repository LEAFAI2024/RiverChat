import { describeAcceptedPrivateEmailCrsReport, describePrivateEmailCrsReport } from './report';

it('reports accepted automatic sends with the actual score and threshold', () => {
  expect(
    describeAcceptedPrivateEmailCrsReport({
      reasonCode: 'CRS_AUTO_EXECUTION_ALLOWED',
      score: 2,
      threshold: 16,
    }),
  ).toBe('CRS result: automatic · score 2 · review threshold 16');
});

it('reports accepted reviewed sends without exposing internal reason codes', () => {
  expect(
    describeAcceptedPrivateEmailCrsReport({
      reasonCode: 'CRS_USER_APPROVAL_REQUIRED',
      score: 10,
      threshold: 16,
    }),
  ).toBe('CRS result: approval required · score 10 · review threshold 16');
  expect(
    describeAcceptedPrivateEmailCrsReport({
      reasonCode: 'CRS_MANDATORY_APPROVAL',
      score: 10,
      threshold: 16,
    }),
  ).toBe('CRS result: approval required · score 10 · review threshold 16');
});

it('labels unavailable score, threshold, and decision without inventing values', () => {
  expect(describeAcceptedPrivateEmailCrsReport({ reasonCode: 'CRS_POLICY_REQUIRED' })).toBe(
    'CRS result: approval required · score unavailable · review threshold unavailable',
  );
  expect(describeAcceptedPrivateEmailCrsReport({ reasonCode: 'CRS_NEW_POLICY' })).toBe(
    'CRS result: decision unavailable · score unavailable · review threshold unavailable',
  );
  expect(describeAcceptedPrivateEmailCrsReport()).toBe('CRS result unavailable');
  expect(describePrivateEmailCrsReport({ reasonCode: 'CRS_SCORE_REQUIRED' })).toBe(
    'CRS could not score this email · CRS_SCORE_REQUIRED · review threshold unavailable',
  );
  expect(describePrivateEmailCrsReport({ reasonCode: 'CRS_MANDATORY_APPROVAL', score: 9 })).toBe(
    'CRS score 9 · review threshold unavailable · CRS_MANDATORY_APPROVAL',
  );
});
