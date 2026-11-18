import { useMemo } from 'react';
import { Button, Input, Textarea } from '@librechat/client';
import type { Agents } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import {
  emailSurfaceKey,
  parsePrivateEmailDraft,
  parsePrivateEmailDraftEdit,
  validPrivateEmailDraft,
} from './email';
import { useApprovalContext, useResumeSubmit } from '../Messages/Content/ApprovalContext';
import { parsePrivateEmailCrsReport } from '~/components/Leaf/Email/report';
import InteractionPanel from '~/components/InteractionPanel';
import EmailMark from '~/components/Leaf/Email/Mark';
import { useLocalize } from '~/hooks';

type PendingEmailAction = Agents.PendingAction & {
  payload: Agents.ToolApprovalInterruptPayload;
};

function editText(draft: NonNullable<ReturnType<typeof parsePrivateEmailDraft>>): string {
  return JSON.stringify({
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    text: draft.text,
  });
}

function splitAddresses(value: string): string[] {
  return value
    .split(/[;,]/)
    .map((address) => address.trim())
    .filter(Boolean);
}

export default function EmailDraft({
  action,
  onClose,
}: {
  action: PendingEmailAction;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const request = action.payload.action_requests[0];
  const config = action.payload.review_configs.find(
    (item) => item.tool_call_id === request?.tool_call_id,
  );
  const original = useMemo(
    () => parsePrivateEmailDraft(request?.name, request?.arguments),
    [request],
  );
  const {
    getDecision,
    getDecisionDraft,
    setDecisionDraft,
    setDecision,
    isActionCurrent,
    getStatus,
  } = useApprovalContext();
  const { submitToolApproval } = useResumeSubmit();
  const status = getStatus(action.actionId);
  const current = isActionCurrent(action.actionId);
  const locked =
    !current || status === 'submitting' || status === 'submitted' || status === 'expired';
  const form = request ? getDecisionDraft(action.actionId, request.tool_call_id) : undefined;
  const editing = form?.active === 'edit';
  const edit = editing ? parsePrivateEmailDraftEdit(form?.editText) : null;
  const edited = original && edit ? { ...original, ...edit } : null;
  const content = editing ? edited : original;
  const changed =
    original != null &&
    edited != null &&
    (JSON.stringify(original.to) !== JSON.stringify(edited.to) ||
      JSON.stringify(original.cc) !== JSON.stringify(edited.cc) ||
      JSON.stringify(original.bcc) !== JSON.stringify(edited.bcc) ||
      original.subject !== edited.subject ||
      original.text !== edited.text);
  const valid = content != null && validPrivateEmailDraft(content);
  const canSend =
    valid &&
    (changed
      ? config?.allowed_decisions.includes('edit') === true
      : config?.allowed_decisions.includes('approve') === true);
  const canCancel = config?.allowed_decisions.includes('reject') === true;
  let feedback: TranslationKeys | undefined;
  if (!current) feedback = 'com_ui_email_review_unavailable';
  else if (status === 'expired') feedback = 'com_ui_approval_expired';
  else if (status === 'error') feedback = 'com_ui_approval_error';

  const updateDraft = (next: NonNullable<typeof content>) => {
    if (!request || locked) return;
    setDecisionDraft(action.actionId, request.tool_call_id, {
      active: 'edit',
      editText: editText(next),
      responseText: '',
      reason: '',
    });
  };

  const beginEdit = () => {
    if (!request || !original || locked) return;
    setDecisionDraft(action.actionId, request.tool_call_id, {
      active: 'edit',
      editText: editText(original),
      responseText: '',
      reason: '',
    });
  };

  const discardEdit = () => {
    if (!request || !original || locked) return;
    setDecisionDraft(action.actionId, request.tool_call_id, {
      active: null,
      editText: editText(original),
      responseText: '',
      reason: '',
    });
  };

  const submit = (cancel: boolean) => {
    if (!request || locked || (cancel ? !canCancel : !canSend)) return;
    const retained = getDecision(action.actionId, request.tool_call_id);
    if (cancel) {
      setDecision(action.actionId, request.tool_call_id, {
        tool_call_id: request.tool_call_id,
        decision: 'reject',
      });
    } else if (changed && content) {
      setDecision(action.actionId, request.tool_call_id, {
        tool_call_id: request.tool_call_id,
        decision: 'edit',
        editedArguments: content,
      });
    } else if (retained?.decision !== 'approve') {
      setDecision(action.actionId, request.tool_call_id, {
        tool_call_id: request.tool_call_id,
        decision: 'approve',
      });
    }
    submitToolApproval(action.actionId, { requirePendingAction: true });
  };

  const report = parsePrivateEmailCrsReport(request?.description);
  const title = localize('com_ui_email_draft');
  const target = content?.to.join(', ') || localize('com_ui_email_awaiting_approval');

  return (
    <InteractionPanel
      surfaceKey={emailSurfaceKey(action.actionId, action.payload.action_requests)}
      activateOnMount
      title={title}
      target={target}
      onClose={onClose}
      dirty={changed && !locked}
    >
      <div className="flex max-h-[70vh] min-h-0 flex-col gap-3">
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
          <div
            role="group"
            aria-label={localize('com_ui_email_crs_result')}
            className="text-text-secondary flex flex-wrap gap-x-3 gap-y-1 text-sm"
          >
            <span>
              {report?.score === undefined
                ? localize('com_ui_email_crs_score_unavailable')
                : localize(changed ? 'com_ui_email_crs_original_score' : 'com_ui_email_crs_score', {
                    score: report.score,
                  })}
            </span>
            <span>
              {report?.threshold === undefined
                ? localize('com_ui_email_crs_threshold_unavailable')
                : localize('com_ui_email_crs_threshold', { threshold: report.threshold })}
            </span>
          </div>
          {content ? (
            <>
              <div className="flex items-start gap-3">
                <EmailMark />
                <div className="min-w-0 flex-1 space-y-2 text-sm">
                  {editing ? (
                    <>
                      <label className="block space-y-1">
                        <span>{localize('com_ui_email_draft_to')}</span>
                        <Input
                          value={content.to.join(', ')}
                          disabled={locked}
                          aria-label={localize('com_ui_email_draft_to')}
                          onChange={(event) =>
                            updateDraft({ ...content, to: splitAddresses(event.target.value) })
                          }
                        />
                      </label>
                      <label className="block space-y-1">
                        <span>{localize('com_ui_email_draft_cc')}</span>
                        <Input
                          value={content.cc.join(', ')}
                          disabled={locked}
                          aria-label={localize('com_ui_email_draft_cc')}
                          onChange={(event) =>
                            updateDraft({ ...content, cc: splitAddresses(event.target.value) })
                          }
                        />
                      </label>
                      <label className="block space-y-1">
                        <span>{localize('com_ui_email_draft_bcc')}</span>
                        <Input
                          value={content.bcc.join(', ')}
                          disabled={locked}
                          aria-label={localize('com_ui_email_draft_bcc')}
                          onChange={(event) =>
                            updateDraft({ ...content, bcc: splitAddresses(event.target.value) })
                          }
                        />
                      </label>
                      <label className="block space-y-1">
                        <span>{localize('com_ui_email_draft_subject')}</span>
                        <Input
                          value={content.subject}
                          maxLength={998}
                          disabled={locked}
                          aria-label={localize('com_ui_email_draft_subject')}
                          onChange={(event) =>
                            updateDraft({ ...content, subject: event.target.value })
                          }
                        />
                      </label>
                      <label className="block space-y-1">
                        <span>{localize('com_ui_email_draft_body')}</span>
                        <Textarea
                          value={content.text}
                          rows={12}
                          maxLength={64 * 1024}
                          disabled={locked}
                          aria-label={localize('com_ui_email_draft_body')}
                          onChange={(event) =>
                            updateDraft({ ...content, text: event.target.value })
                          }
                        />
                      </label>
                    </>
                  ) : (
                    <>
                      <p className="break-words">
                        <strong>{localize('com_ui_email_draft_to')}:</strong>{' '}
                        {content.to.join(', ')}
                      </p>
                      {content.cc.length > 0 && (
                        <p className="break-words">
                          <strong>{localize('com_ui_email_draft_cc')}:</strong>{' '}
                          {content.cc.join(', ')}
                        </p>
                      )}
                      {content.bcc.length > 0 && (
                        <p className="break-words">
                          <strong>{localize('com_ui_email_draft_bcc')}:</strong>{' '}
                          {content.bcc.join(', ')}
                        </p>
                      )}
                      <h3 className="text-text-primary text-base font-semibold break-words">
                        {content.subject}
                      </h3>
                      <div className="border-border-light bg-surface-tertiary max-h-[42vh] overflow-y-auto rounded-lg border p-4">
                        <p className="text-text-primary text-sm break-words whitespace-pre-wrap">
                          {content.text}
                        </p>
                      </div>
                      {content.attachments.length > 0 && (
                        <p role="alert" className="text-text-warning text-sm">
                          {localize('com_ui_email_attachments_included', {
                            0: content.attachments.length,
                          })}
                        </p>
                      )}
                    </>
                  )}
                </div>
              </div>
              {editing && !valid && (
                <p role="alert" className="text-status-warning text-sm">
                  {localize('com_ui_email_invalid_draft')}
                </p>
              )}
            </>
          ) : (
            <p role="alert" className="text-status-warning text-sm">
              {localize('com_ui_email_draft_unavailable')}
            </p>
          )}
          {feedback && (
            <p role="alert" className="text-status-warning text-sm">
              {localize(feedback)}
            </p>
          )}
          {!config && (
            <p role="alert" className="text-status-warning text-sm">
              {localize('com_ui_email_review_unavailable')}
            </p>
          )}
        </div>
        <div className="border-border-light flex shrink-0 flex-wrap items-center justify-between gap-2 border-t pt-3">
          {config?.allowed_decisions.includes('edit') && original && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={locked}
              onClick={editing ? discardEdit : beginEdit}
            >
              {localize(editing ? 'com_ui_email_discard_edit' : 'com_ui_email_edit_message')}
            </Button>
          )}
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={locked || !canCancel}
              onClick={() => submit(true)}
            >
              {localize('com_ui_email_cancel_message')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="submit"
              disabled={locked || !canSend}
              onClick={() => submit(false)}
            >
              {localize(
                status === 'submitting' ? 'com_ui_submitting' : 'com_ui_email_send_message',
              )}
            </Button>
          </div>
        </div>
      </div>
    </InteractionPanel>
  );
}
