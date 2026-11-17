import { useState } from 'react';
import { Button } from '@librechat/client';
import {
  parseWhatsAppOutboundResult,
  serializeWhatsAppOutboundPresentation,
} from 'librechat-data-provider';
import type { Agents } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { formatDisplayDateTime } from '~/utils/date';
import { WhatsAppDraftSnapshot } from './Draft';
import { whatsappDraft } from './whatsapp';
import { useLocalize } from '~/hooks';
import WhatsAppCrsStatus from './Crs';
import WhatsAppMark from './Mark';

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
  approvalDecision,
  failed = false,
  pending = false,
  args,
  toolCallId,
}: {
  output?: string | null;
  readOnly?: boolean;
  approvalDecision?: Agents.ToolApprovalDecisionType;
  failed?: boolean;
  pending?: boolean;
  args?: string | Record<string, unknown>;
  toolCallId?: string;
}) {
  const localize = useLocalize();
  const [snapshotOpen, setSnapshotOpen] = useState(false);
  const result = receiptRecord(output);
  const draft = whatsappDraft('leaf_company_whatsapp_send', args);
  const editedDraft = result?.contentOrigin === 'human_edited_ai_draft';
  const finalText = typeof result?.finalText === 'string' ? result.finalText : undefined;
  const canShowDraft =
    !readOnly &&
    result?.status === 'sent' &&
    (result.approvalStatus === 'approved' || result.approvalStatus === 'not_required') &&
    (result.contentOrigin === 'ai_draft' || editedDraft) &&
    typeof result.actionId === 'string' &&
    typeof toolCallId === 'string' &&
    draft != null &&
    result.accountId === draft.accountId &&
    result.chatId === draft.chatId &&
    typeof finalText === 'string' &&
    finalText.trim().length > 0 &&
    (editedDraft || finalText === draft.text);
  const outbound = parseWhatsAppOutboundResult(result?.outbound);
  const uncertainSend =
    result?.code === 'WHATSAPP_SEND_UNCERTAIN' ||
    result?.code === 'WHATSAPP_SEND_DUPLICATE_UNCERTAIN' ||
    result?.status === 'uncertain' ||
    outbound?.status === 'uncertain';
  let outcome: TranslationKeys = 'com_ui_whatsapp_send_unconfirmed';
  if (!readOnly && result?.status === 'sent') outcome = 'com_ui_whatsapp_send_accepted';
  else if (pending) outcome = 'com_ui_whatsapp_working';
  else if (readOnly) {
    if (result?.success === true) outcome = 'com_ui_whatsapp_read_complete';
    else if (failed || result?.success === false) outcome = 'com_ui_whatsapp_read_error';
    else outcome = 'com_ui_whatsapp_read_unconfirmed';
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
  if (readOnly && !pending && !failed && result?.success === true) return null;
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
      {canShowDraft && (
        <Button variant="hyperlink" size="bare" onClick={() => setSnapshotOpen(true)}>
          {localize('com_ui_whatsapp_view_draft')}
        </Button>
      )}
      {canShowDraft && snapshotOpen && (
        <WhatsAppDraftSnapshot
          actionId={result.actionId as string}
          toolCallId={toolCallId as string}
          args={args}
          text={finalText as string}
          description={serializeWhatsAppOutboundPresentation(outbound)}
          onClose={() => setSnapshotOpen(false)}
        />
      )}
      {!readOnly && outbound && <WhatsAppCrsStatus presentation={outbound} />}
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
