import { matterCapturePolicy } from './policy';

it.each([1, 3, 4, 5])(
  'maps configured observation minimum score %i to admission policy',
  (score) => {
    expect(
      matterCapturePolicy({ observationMinimumScore: score, segmentIdleTimeoutHours: 24 }),
    ).toEqual({
      minimumScore: score,
      segmentIdleTimeoutHours: 24,
    });
  },
);
