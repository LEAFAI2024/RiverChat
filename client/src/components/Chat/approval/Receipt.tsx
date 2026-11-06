import type { Agents } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { formatDisplayDateTime } from '~/utils/date';
import { useLocalize } from '~/hooks';
import WhatsAppMark from './Mark';

const detailFields: readonly [string, TranslationKeys][] = [
  ['status', 'com_ui_whatsapp_detail_status'],
  ['code', 'com_ui_whatsapp_detail_code'],
  ['clientRequestId', 'com_ui_whatsapp_detail_request'],
  ['providerMessageId', 'com_ui_whatsapp_detail_message'],
  ['acknowledgedAt', 'com_ui_whatsapp_detail_time'],
];

const readFailureCopy: Readonly<Record<string, TranslationKeys>> = {
  SESSION_INVALID: 'com_ui_whatsapp_session_required',
  GROUP_NOT_AUTHORIZED: 'com_ui_whatsapp_read_scope',
  WHATSAPP_ACTION_FORBIDDEN: 'com_ui_whatsapp_read_scope',
  WHATSAPP_ACCOUNT_NOT_FOUND: 'com_ui_whatsapp_read_scope',
  WHATSAPP_CHAT_NOT_FOUND: 'com_ui_whatsapp_read_chat_unavailable',
  WHATSAPP_CURSOR_INVALID: 'com_ui_whatsapp_read_restart_search',
  WHATSAPP_READ_INPUT_INVALID: 'com_ui_whatsapp_read_restart_search',
  WHATSAPP_ACTION_INPUT_INVALID: 'com_ui_whatsapp_read_restart_search',
  WHATSAPP_READ_RESULT_TOO_LARGE: 'com_ui_whatsapp_read_narrow_search',
};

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
  approvalDecision,
  failed = false,
  pending = false,
}: {
  output?: string | null;
  readOnly?: boolean;
  approvalDecision?: Agents.ToolApprovalDecisionType;
  failed?: boolean;
  pending?: boolean;
}) {
  const localize = useLocalize();
  const result = receiptRecord(output);
  const uncertainSend =
    result?.code === 'WHATSAPP_SEND_UNCERTAIN' ||
    result?.code === 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN' ||
    result?.status === 'uncertain';
  let outcome: TranslationKeys = 'com_ui_whatsapp_send_unconfirmed';
  if (!readOnly && result?.status === 'sent') outcome = 'com_ui_whatsapp_send_accepted';
  else if (pending) outcome = 'com_ui_whatsapp_working';
  else if (readOnly) {
    if (result?.success === true) outcome = 'com_ui_whatsapp_read_complete';
    else if (failed || result?.success === false) {
      outcome =
        (typeof result?.code === 'string' &&
          Object.hasOwn(readFailureCopy, result.code) &&
          readFailureCopy[result.code]) ||
        'com_ui_whatsapp_read_error';
    } else outcome = 'com_ui_whatsapp_read_unconfirmed';
  } else if (approvalDecision === 'reject') outcome = 'com_ui_whatsapp_send_cancelled';
  else if (!uncertainSend && (failed || result?.success === false || result?.status === 'rejected'))
    outcome = 'com_ui_whatsapp_send_error';
  const details = detailFields.flatMap(([field, label]) => {
    const value = result?.[field];
    if (typeof value !== 'string') return [];
    if (field !== 'acknowledgedAt') return [{ field, label, value }];
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return [];
    return [{ field, label, value: formatDisplayDateTime(date, { timeZoneName: 'short' }) }];
  });
  return (
    <div className="space-y-2 p-3 text-sm">
      <div className="text-text-primary flex items-center gap-2">
        <WhatsAppMark />
        <span className="font-medium">
          {localize(readOnly ? 'com_ui_whatsapp_tool_messages' : 'com_ui_whatsapp_tool_send')}
        </span>
      </div>
      <p className="text-text-primary">{localize(outcome)}</p>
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
