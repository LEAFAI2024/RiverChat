export type PrivateEmailCrsOutcome = 'auto' | 'approval' | 'unscorable' | 'unknown';

export type PrivateEmailCrsReport = {
  outcome: PrivateEmailCrsOutcome;
  score?: number;
  threshold?: number;
};

function getOutcome(reasonCode: string): PrivateEmailCrsOutcome {
  switch (reasonCode) {
    case 'CRS_AUTO_EXECUTION_ALLOWED':
      return 'auto';
    case 'CRS_MANDATORY_APPROVAL':
    case 'CRS_SCORE_ABOVE_THRESHOLD':
    case 'CRS_FINANCIAL_APPROVAL_REQUIRED':
    case 'CRS_AUTOMATION_DISABLED':
      return 'approval';
    case 'CRS_POLICY_REQUIRED':
    case 'CRS_SCORE_REQUIRED':
      return 'unscorable';
    default:
      return 'unknown';
  }
}

export function parsePrivateEmailCrsReport(value?: string): PrivateEmailCrsReport | null {
  if (value == null) return null;

  const scored = /^CRS score (\d+) · review threshold (\d+) · (CRS_[A-Z0-9_]+)$/.exec(value);
  if (scored) {
    const score = Number(scored[1]);
    const threshold = Number(scored[2]);
    if (!Number.isSafeInteger(score) || !Number.isSafeInteger(threshold)) return null;
    return {
      outcome: getOutcome(scored[3]),
      score,
      threshold,
    };
  }

  const unscorable = /^CRS could not score this email · (CRS_[A-Z0-9_]+)$/.exec(value);
  if (unscorable) {
    return { outcome: getOutcome(unscorable[1]) };
  }

  return null;
}
