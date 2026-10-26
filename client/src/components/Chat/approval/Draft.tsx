import { useMemo } from 'react';
import { Button } from '@librechat/client';
import type { Agents } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { useApprovalContext, useResumeSubmit } from '../Messages/Content/ApprovalContext';
import { whatsappDraft, whatsappRecipient } from './whatsapp';
import InteractionPanel from '~/components/InteractionPanel';
import ToolApproval from '../Messages/Content/ToolApproval';
import { useLocalize } from '~/hooks';
import WhatsAppMark from './Mark';

/** Presentation adapter only: the native approval action remains the send authority. */
export default function WhatsAppDraft({
  action,
  onClose,
}: {
  action: Agents.PendingAction & { payload: Agents.ToolApprovalInterruptPayload };
  onClose: () => void;
}) {
  const localize = useLocalize();
  const { getStatus, isReady, getDecision, getDecisionDraft } = useApprovalContext();
  const { submitToolApproval } = useResumeSubmit();
  const reviews = useMemo(() => {
    const configs = new Map(
      action.payload.review_configs.map((entry) => [entry.tool_call_id, entry]),
    );
    return action.payload.action_requests.map((request) => ({
      request,
      config: configs.get(request.tool_call_id),
      draft: whatsappDraft(request.name, request.arguments),
    }));
  }, [action]);
  const status = getStatus(action.actionId);
  const locked = status === 'submitting' || status === 'submitted' || status === 'expired';
  const invalid = reviews.some(
    ({ request, config, draft }) =>
      config == null ||
      (draft == null && getDecision(action.actionId, request.tool_call_id)?.decision !== 'reject'),
  );
  const allRejected =
    reviews.length > 0 &&
    reviews.every(
      ({ request }) => getDecision(action.actionId, request.tool_call_id)?.decision === 'reject',
    );
  const singleDraft = reviews.length === 1 ? reviews[0].draft : null;
  let submitLabel: TranslationKeys = 'com_ui_continue';
  if (status === 'submitting') submitLabel = 'com_ui_submitting';
  else if (allRejected) submitLabel = 'com_ui_whatsapp_cancel_message';
  else if (reviews.length === 1) submitLabel = 'com_ui_whatsapp_send_message';
  return (
    <InteractionPanel
      title={localize('com_ui_whatsapp_review_message')}
      target={
        singleDraft
          ? whatsappRecipient(singleDraft.chatId)
          : localize('com_ui_whatsapp_review_count', { 0: reviews.length })
      }
      onClose={onClose}
    >
      <div className="space-y-3">
        {reviews.map(({ request, config, draft }) => {
          const editing =
            getDecisionDraft(action.actionId, request.tool_call_id)?.active === 'edit';
          return (
            <section key={request.tool_call_id}>
              {reviews.length > 1 && draft && (
                <h3 className="text-text-primary mb-2 text-sm font-medium">
                  {whatsappRecipient(draft.chatId)}
                </h3>
              )}
              {draft && !editing && (
                <div className="flex items-start gap-2">
                  <WhatsAppMark />
                  <p className="text-text-primary max-h-52 overflow-auto text-sm break-words whitespace-pre-wrap">
                    {draft.text}
                  </p>
                </div>
              )}
              {!draft && <p role="alert">{localize('com_ui_whatsapp_draft_unavailable')}</p>}
              {config ? (
                <ToolApproval
                  approval={{
                    actionId: action.actionId,
                    allowed_decisions: config.allowed_decisions,
                    remember_scope: config.remember_scope,
                    remember_unavailable: config.remember_unavailable,
                    allow_always: config.allow_always === true,
                  }}
                  toolCallId={request.tool_call_id}
                  args={request.arguments}
                  toolName={request.name}
                  surface="composer"
                />
              ) : (
                <p role="alert">{localize('com_ui_approval_unavailable')}</p>
              )}
            </section>
          );
        })}
        {(status === 'error' || status === 'expired') && (
          <p role="alert" className="text-text-warning text-sm">
            {localize(status === 'expired' ? 'com_ui_approval_expired' : 'com_ui_approval_error')}
          </p>
        )}
        <div className="flex justify-end">
          <Button
            size="sm"
            variant="submit"
            disabled={invalid || !isReady(action.actionId) || locked}
            onClick={() => submitToolApproval(action.actionId)}
          >
            {localize(submitLabel)}
          </Button>
        </div>
      </div>
    </InteractionPanel>
  );
}
