export type MatterCapturePolicy = { minimumScore: number };

export function matterCapturePolicy(input: {
  observationMinimumScore: number;
}): MatterCapturePolicy {
  return { minimumScore: input.observationMinimumScore };
}
