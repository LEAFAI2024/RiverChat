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
      report.threshold === undefined ? '' : ' · review threshold ' + report.threshold;
    return 'CRS could not score this email · ' + report.reasonCode + threshold;
  }
  if (report.threshold === undefined) return undefined;
  return `CRS score ${report.score} · review threshold ${report.threshold} · ${report.reasonCode}`;
}
