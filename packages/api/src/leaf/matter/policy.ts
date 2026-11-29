export type MatterCapturePolicy = { minimumScore: number; segmentIdleTimeoutHours: number };

export function matterCapturePolicy(input: {
  observationMinimumScore: number;
  segmentIdleTimeoutHours: number;
}): MatterCapturePolicy {
  return {
    minimumScore: input.observationMinimumScore,
    segmentIdleTimeoutHours: input.segmentIdleTimeoutHours,
  };
}
