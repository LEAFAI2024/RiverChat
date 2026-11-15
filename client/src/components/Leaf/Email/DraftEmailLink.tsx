import { parsePrivateEmailDraftPreview } from 'librechat-data-provider';
import ReceiptPreview from './ReceiptPreview';

export default function DraftEmailLink({ output }: { output: string }) {
  const preview = parsePrivateEmailDraftPreview(output, true);
  return preview ? <ReceiptPreview preview={{ kind: 'draft', value: preview }} /> : null;
}
