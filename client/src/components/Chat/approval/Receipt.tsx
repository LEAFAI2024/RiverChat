import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

const detailFields: readonly [string, TranslationKeys][] = [
  ['status', 'com_ui_whatsapp_detail_status'],
  ['code', 'com_ui_whatsapp_detail_code'],
  ['clientRequestId', 'com_ui_whatsapp_detail_request'],
  ['providerMessageId', 'com_ui_whatsapp_detail_message'],
  ['acknowledgedAt', 'com_ui_whatsapp_detail_time'],
];

function receiptRecord(output: string | null | undefined): Record<string, unknown> | null {
  if (!output) return null;
  try {
    const parsed: unknown = JSON.parse(output);
    return parsed != null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** A readable projection of the real result; never substitute the original draft. */
export default function WhatsAppReceipt({
  output,
  readOnly = false,
}: {
  output?: string | null;
  readOnly?: boolean;
}) {
  const localize = useLocalize();
  const result = receiptRecord(output);
  const details = detailFields.flatMap(([field, label]) => {
    const value = result?.[field];
    return typeof value === 'string' ? [{ field, label, value }] : [];
  });
  return (
    <div className="space-y-2 p-3 text-sm">
      <p className="text-text-primary">
        {localize(
          readOnly
            ? result?.success === true
              ? 'com_ui_whatsapp_read_complete'
              : 'com_ui_whatsapp_read_unconfirmed'
            : result?.status === 'sent'
              ? 'com_ui_whatsapp_send_accepted'
              : 'com_ui_whatsapp_send_unconfirmed',
        )}
      </p>
      {!readOnly && typeof result?.finalText === 'string' && (
        <p className="text-text-primary break-words whitespace-pre-wrap">{result.finalText}</p>
      )}
      {!readOnly && result?.approvalStatus === 'approved' && (
        <p className="text-text-secondary text-xs">{localize('com_ui_whatsapp_human_confirmed')}</p>
      )}
      {details.length > 0 && (
        <details className="text-text-secondary text-xs">
          <summary className="cursor-pointer">
            {localize('com_ui_whatsapp_technical_details')}
          </summary>
          <dl className="mt-2 space-y-1">
            {details.map(({ field, label, value }) => (
              <div key={field}>
                <dt>{localize(label)}</dt>
                <dd className="break-all">{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}
