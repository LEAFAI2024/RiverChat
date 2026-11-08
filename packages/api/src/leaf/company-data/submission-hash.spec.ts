import { createHash } from 'node:crypto';
import { submissionHash } from './submission-hash';

describe('submissionHash', () => {
  const submission = {
    submittedAt: '2026-10-20T01:00:00.000Z',
    source: 'form-preview',
    platform: 'web',
    recordStatus: 'preview' as const,
    data: { field: 'example' },
  };

  test('matches legacy hashes when the source owner is unknown', () => {
    const legacy = createHash('sha256').update(JSON.stringify(submission)).digest('hex');
    expect(submissionHash({ formGroupId: null, ...submission })).toBe(legacy);
  });

  test('includes a known owner in the integrity hash', () => {
    const known = submissionHash({ formGroupId: '1', ...submission });
    const expected = createHash('sha256')
      .update(JSON.stringify({ formGroupId: '1', ...submission }))
      .digest('hex');
    expect(known).toBe(expected);
    expect(known).not.toBe(submissionHash({ formGroupId: null, ...submission }));
    expect(known).not.toBe(submissionHash({ formGroupId: '764', ...submission }));
  });
});
