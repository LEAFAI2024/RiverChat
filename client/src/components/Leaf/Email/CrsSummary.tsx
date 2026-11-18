import type { PrivateEmailCrsReport } from './report';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

export default function CrsSummary({
  report,
  pending = false,
  className,
}: {
  report?: PrivateEmailCrsReport | null;
  pending?: boolean;
  className?: string;
}) {
  const localize = useLocalize();
  const outcome = report?.outcome ?? 'unknown';
  let decision: TranslationKeys = 'com_ui_email_crs_decision_unavailable';
  if (outcome === 'auto') decision = 'com_ui_email_crs_auto_sent';
  else if (outcome === 'approval')
    decision = pending
      ? 'com_ui_email_crs_approval_required'
      : 'com_ui_email_crs_sent_after_approval';
  else if (outcome === 'unscorable') decision = 'com_ui_email_crs_unscored_result';

  return (
    <div
      role="group"
      aria-label={localize('com_ui_email_crs_result')}
      className={`text-text-secondary flex flex-wrap items-center gap-x-3 gap-y-1 text-sm ${className ?? ''}`}
    >
      <span>{localize(decision)}</span>
      <span>
        {report?.score === undefined
          ? localize('com_ui_email_crs_score_unavailable')
          : localize('com_ui_email_crs_score', { score: report.score })}
      </span>
      <span>
        {report?.threshold === undefined
          ? localize('com_ui_email_crs_threshold_unavailable')
          : localize('com_ui_email_crs_threshold', { threshold: report.threshold })}
      </span>
    </div>
  );
}
