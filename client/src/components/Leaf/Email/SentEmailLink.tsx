import { parsePrivateEmailSentResult } from 'librechat-data-provider';
import { parsePrivateEmailCrsReport } from './report';
import ReceiptPreview from './ReceiptPreview';
import CrsSummary from './CrsSummary';

export default function SentEmailLink({ output }: { output: string }) {
  const [status] = output.split('\n', 2);
  if (status !== 'EMAIL_SEND_ACCEPTED' && status !== 'EMAIL_SEND_ACCEPTED_CLEANUP_FAILED') {
    return null;
  }
  const preview = parsePrivateEmailSentResult(output);
  const report = output
    .split('\n')
    .map(parsePrivateEmailCrsReport)
    .find((item) => item != null);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {preview ? (
        <ReceiptPreview preview={{ kind: 'sent', value: preview }} report={report} />
      ) : (
        <CrsSummary report={report} />
      )}
    </div>
  );
}
