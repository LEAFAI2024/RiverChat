import { parsePrivateEmailSentResult } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';
import { parsePrivateEmailCrsReport } from './report';
import ReceiptPreview from './ReceiptPreview';

export default function SentEmailLink({ output }: { output: string }) {
  const localize = useLocalize();
  const [status] = output.split('\n', 2);
  if (status !== 'EMAIL_SEND_ACCEPTED' && status !== 'EMAIL_SEND_ACCEPTED_CLEANUP_FAILED') {
    return null;
  }
  const preview = parsePrivateEmailSentResult(output);
  const report = output
    .split('\n')
    .map(parsePrivateEmailCrsReport)
    .find((item) => item != null);
  if (!preview && !report) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {report && (
        <span className="text-text-secondary">
          {report.outcome === 'auto' && localize('com_ui_email_crs_auto_sent')}
          {(report.outcome === 'approval' || report.outcome === 'unscorable') &&
            localize('com_ui_email_crs_sent_after_approval')}
          {!preview &&
            report.score != null &&
            report.threshold != null &&
            localize('com_ui_email_crs_score_threshold', { 0: report.score, 1: report.threshold })}
        </span>
      )}
      {preview && <ReceiptPreview preview={{ kind: 'sent', value: preview }} report={report} />}
    </div>
  );
}
