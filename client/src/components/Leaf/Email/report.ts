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
    case 'CRS_SCORE_ABOVE_THRESHOLD':
    case 'CRS_USER_APPROVAL_REQUIRED':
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

  // A failed review can still carry the CRS result computed before persistence.
  value = value.replace(
    /^EMAIL_SEND_APPROVAL_(?:UNAVAILABLE|SCOPE_MISMATCH) · (?=CRS )/,
    '',
  );

  if (value === 'CRS result unavailable' || value === 'CRS score unavailable') {
    return { outcome: 'unknown' };
  }

  const result =
    /^CRS result: (automatic|approval required|decision unavailable) · score (unavailable|\d+) · review threshold (unavailable|\d+)$/.exec(
      value,
    );
  if (result) {
    let outcome: PrivateEmailCrsOutcome = 'unknown';
    if (result[1] === 'automatic') outcome = 'auto';
    else if (result[1] === 'approval required') outcome = 'approval';
    const score = result[2] === 'unavailable' ? undefined : Number(result[2]);
    const threshold = result[3] === 'unavailable' ? undefined : Number(result[3]);
    if (
      (score !== undefined && !Number.isSafeInteger(score)) ||
      (threshold !== undefined && !Number.isSafeInteger(threshold))
    ) {
      return null;
    }
    return { outcome, score, threshold };
  }

  const scored =
    /^CRS score (\d+)(?: · review threshold (\d+|unavailable))?(?: · (CRS_[A-Z0-9_]+))?$/.exec(
      value,
    );
  if (scored) {
    const score = Number(scored[1]);
    const threshold =
      scored[2] === undefined || scored[2] === 'unavailable' ? undefined : Number(scored[2]);
    if (
      !Number.isSafeInteger(score) ||
      (threshold !== undefined && !Number.isSafeInteger(threshold))
    )
      return null;
    return {
      outcome: scored[3] ? getOutcome(scored[3]) : 'unknown',
      score,
      threshold,
    };
  }

  const unscorable =
    /^CRS could not score this email · (CRS_[A-Z0-9_]+)(?: · review threshold (\d+|unavailable))?$/.exec(
      value,
    );
  if (unscorable) {
    const threshold =
      unscorable[2] === undefined || unscorable[2] === 'unavailable'
        ? undefined
        : Number(unscorable[2]);
    if (threshold !== undefined && !Number.isSafeInteger(threshold)) return null;
    return { outcome: getOutcome(unscorable[1]), threshold };
  }

  return null;
}
