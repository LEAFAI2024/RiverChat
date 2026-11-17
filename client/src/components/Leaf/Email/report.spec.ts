import { parsePrivateEmailCrsReport } from './report';

it('parses the new accepted automatic and approval result formats', () => {
  expect(
    parsePrivateEmailCrsReport('CRS result: automatic · score 2 · review threshold 16'),
  ).toEqual({ outcome: 'auto', score: 2, threshold: 16 });
  expect(
    parsePrivateEmailCrsReport('CRS result: approval required · score 10 · review threshold 16'),
  ).toEqual({ outcome: 'approval', score: 10, threshold: 16 });
});

it('shows only reported score and threshold values', () => {
  expect(
    parsePrivateEmailCrsReport(
      'CRS result: approval required · score unavailable · review threshold unavailable',
    ),
  ).toEqual({ outcome: 'approval', score: undefined, threshold: undefined });
  expect(parsePrivateEmailCrsReport('CRS result unavailable')).toEqual({ outcome: 'unknown' });
  expect(parsePrivateEmailCrsReport('CRS score 10 · review threshold 16')).toEqual({
    outcome: 'unknown',
    score: 10,
    threshold: 16,
  });
});

it('continues to parse approval reports and user approval decisions', () => {
  expect(
    parsePrivateEmailCrsReport('CRS score 10 · review threshold 16 · CRS_USER_APPROVAL_REQUIRED'),
  ).toEqual({ outcome: 'approval', score: 10, threshold: 16 });
  expect(
    parsePrivateEmailCrsReport('CRS could not score this email · CRS_POLICY_REQUIRED'),
  ).toEqual({ outcome: 'unscorable', threshold: undefined });
});
