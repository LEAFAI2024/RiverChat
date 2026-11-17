import { z } from 'zod';

export type PrivateEmailCrsReport = {
  reasonCode: string;
  score?: number;
  threshold?: number;
};

export const privateEmailCrsReportSchema: z.ZodType<PrivateEmailCrsReport> = z.strictObject({
  reasonCode: z
    .string()
    .max(128)
    .regex(/^CRS_[A-Z0-9_]+$/),
  score: z.number().int().nonnegative().safe().optional(),
  threshold: z.number().int().nonnegative().safe().optional(),
});

export function describePrivateEmailCrsReport(report?: PrivateEmailCrsReport): string | undefined {
  if (!report) return undefined;
  if (report.score === undefined) {
    const threshold =
      report.threshold === undefined
        ? ' · review threshold unavailable'
        : ' · review threshold ' + report.threshold;
    return 'CRS could not score this email · ' + report.reasonCode + threshold;
  }
  if (report.threshold === undefined) {
    return `CRS score ${report.score} · review threshold unavailable · ${report.reasonCode}`;
  }
  return `CRS score ${report.score} · review threshold ${report.threshold} · ${report.reasonCode}`;
}

export function describeAcceptedPrivateEmailCrsReport(report?: PrivateEmailCrsReport): string {
  if (!report) return 'CRS result unavailable';

  let decision = 'decision unavailable';
  if (report.reasonCode === 'CRS_AUTO_EXECUTION_ALLOWED') {
    decision = 'automatic';
  } else if (
    report.reasonCode === 'CRS_MANDATORY_APPROVAL' ||
    report.reasonCode === 'CRS_SCORE_ABOVE_THRESHOLD' ||
    report.reasonCode === 'CRS_FINANCIAL_APPROVAL_REQUIRED' ||
    report.reasonCode === 'CRS_AUTOMATION_DISABLED' ||
    report.reasonCode === 'CRS_USER_APPROVAL_REQUIRED' ||
    report.reasonCode === 'CRS_POLICY_REQUIRED' ||
    report.reasonCode === 'CRS_SCORE_REQUIRED'
  ) {
    decision = 'approval required';
  }

  const score = report.score === undefined ? 'unavailable' : String(report.score);
  const threshold = report.threshold === undefined ? 'unavailable' : String(report.threshold);
  return `CRS result: ${decision} · score ${score} · review threshold ${threshold}`;
}
