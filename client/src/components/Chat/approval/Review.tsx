import { memo, useEffect, useMemo } from 'react';
import { z } from 'zod';
import { useAtom, useAtomValue } from 'jotai';
import { Button, TooltipAnchor } from '@librechat/client';
import { ChevronDown, ChevronUp, ShieldQuestion, TriangleAlert } from 'lucide-react';
import type { Agents } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import {
  approvalPanelOpenFamily,
  emailReviewActionFamily,
  pendingApprovalActionFamily,
  whatsappReviewActionFamily,
  whatsappDismissedReviewFamily,
} from '~/components/Chat/approval/state';
import {
  buildApprovalPreview,
  buildApprovalPreviews,
  parseArguments,
} from '~/components/Chat/approval/preview';
import {
  useApprovalContext,
  useResumeSubmit,
} from '~/components/Chat/Messages/Content/ApprovalContext';
import { isWhatsAppBatch, whatsappDraft, whatsappRecipient, whatsappSurfaceKey } from './whatsapp';
import { parsePrivateEmailCrsReport } from '~/components/Leaf/Email/report';
import ToolApproval from '~/components/Chat/Messages/Content/ToolApproval';
import { useInteractionNavigation } from '~/components/InteractionHost';
import { useComposerOverlay } from '~/components/Chat/Input/overlay';
import EmailReviewButton from './EmailReviewButton';
import { emailSurfaceKey } from './email';
import EmailDraft from './EmailDraft';
import { useLocalize } from '~/hooks';
import WhatsAppDraft from './Draft';
import WhatsAppMark from './Mark';

const emailSendTool = 'leaf_private_email_send';
const emailDraftSchema = z.object({
  to: z.array(z.string()),
  cc: z.array(z.string()),
  bcc: z.array(z.string()),
  subject: z.string(),
  text: z.string(),
  attachments: z.array(z.object({ fileId: z.string(), version: z.string() })),
});

function emailReviewTitle(
  name: string,
  preview: ReturnType<typeof buildApprovalPreview>,
  localize: ReturnType<typeof useLocalize>,
) {
  if (name === emailSendTool) return localize('com_ui_email_open_approval_draft');
  if (name === 'leaf_company_whatsapp_send') return localize('com_ui_whatsapp_review_message');
  return previewTitle(preview, localize);
}

function usePendingToolApproval(conversationId: string) {
  const pendingAction = useAtomValue(pendingApprovalActionFamily(conversationId));
  return pendingAction?.payload.type === 'tool_approval'
    ? (pendingAction as Agents.PendingAction & {
        payload: Agents.ToolApprovalInterruptPayload;
      })
    : null;
}

const KIND_LABELS: Record<ReturnType<typeof buildApprovalPreview>['kind'], TranslationKeys> = {
  command: 'com_ui_proposed_command',
  create: 'com_ui_proposed_contents',
  edit: 'com_ui_proposed_replacements',
  generic: 'com_ui_proposed_arguments',
};

function previewTitle(
  preview: ReturnType<typeof buildApprovalPreview>,
  localize: ReturnType<typeof useLocalize>,
): string {
  if (preview.kind === 'command') return localize('com_ui_review_run_command');
  if (preview.kind === 'create') {
    return preview.target
      ? localize('com_ui_review_create_file', { 0: preview.target })
      : localize('com_ui_review_create_file_generic');
  }
  if (preview.kind === 'edit') {
    return preview.target
      ? localize('com_ui_review_edit_file', { 0: preview.target })
      : localize('com_ui_review_edit_file_generic');
  }
  return preview.toolName;
}

export const PendingToolApprovalPanel = memo(function PendingToolApprovalPanel({
  conversationId,
}: {
  conversationId: string;
}) {
  const localize = useLocalize();
  const pendingAction = usePendingToolApproval(conversationId);
  const [open, setOpen] = useAtom(approvalPanelOpenFamily(conversationId));
  const openedWhatsAppAction = useAtomValue(whatsappReviewActionFamily(conversationId));
  const [openedEmailAction, setOpenedEmailAction] = useAtom(
    emailReviewActionFamily(conversationId),
  );
  const navigate = useInteractionNavigation();
  const { getDecisions, getStatus, isActionCurrent, isReady } = useApprovalContext();
  const { submitToolApproval } = useResumeSubmit();
  const actionId = pendingAction?.actionId;
  const isWhatsApp =
    pendingAction != null && isWhatsAppBatch(pendingAction.payload.action_requests);
  const isSingleEmail =
    pendingAction?.payload.action_requests.length === 1 &&
    pendingAction.payload.action_requests[0].name === emailSendTool;
  let surfaceKey: string | undefined;
  if (pendingAction) {
    surfaceKey = isSingleEmail
      ? emailSurfaceKey(pendingAction.actionId, pendingAction.payload.action_requests)
      : whatsappSurfaceKey(pendingAction.actionId, pendingAction.payload.action_requests);
  }

  useEffect(() => {
    if (
      isSingleEmail &&
      actionId != null &&
      isActionCurrent(actionId) &&
      getStatus(actionId) !== 'expired'
    ) {
      setOpenedEmailAction(actionId);
      setOpen(true);
      return;
    }
    if (actionId != null && !isWhatsApp && !isSingleEmail) setOpen(true);
  }, [
    actionId,
    getStatus,
    isActionCurrent,
    isSingleEmail,
    isWhatsApp,
    setOpen,
    setOpenedEmailAction,
  ]);

  useEffect(() => {
    if (
      ((isWhatsApp && openedWhatsAppAction === actionId) ||
        (isSingleEmail && openedEmailAction === actionId)) &&
      open &&
      surfaceKey
    ) {
      navigate(surfaceKey);
    }
  }, [
    actionId,
    isSingleEmail,
    isWhatsApp,
    navigate,
    open,
    openedEmailAction,
    openedWhatsAppAction,
    surfaceKey,
  ]);

  useComposerOverlay(
    conversationId,
    !isWhatsApp && !isSingleEmail && open && pendingAction != null,
  );

  const reviews = useMemo(() => {
    if (pendingAction == null) return [];
    const configById = new Map(
      pendingAction.payload.review_configs.map((config) => [config.tool_call_id, config]),
    );
    const previews = buildApprovalPreviews(pendingAction.payload.action_requests);
    return pendingAction.payload.action_requests.map((request, index) => ({
      request,
      config: configById.get(request.tool_call_id),
      preview: previews[index],
      whatsapp: whatsappDraft(request.name, request.arguments),
      emailCrsReport:
        request.name === emailSendTool
          ? (parsePrivateEmailCrsReport(request.description) ?? { outcome: 'unknown' as const })
          : null,
      email:
        request.name === emailSendTool
          ? emailDraftSchema.safeParse(parseArguments(request.arguments))
          : null,
    }));
  }, [pendingAction]);

  if (
    !open ||
    pendingAction == null ||
    (isWhatsApp && openedWhatsAppAction !== pendingAction.actionId) ||
    (isSingleEmail && openedEmailAction !== pendingAction.actionId)
  ) {
    return null;
  }

  if (isWhatsApp) {
    return <WhatsAppDraft action={pendingAction} onClose={() => setOpen(false)} />;
  }

  if (isSingleEmail) {
    return (
      <EmailDraft
        key={pendingAction.actionId}
        action={pendingAction}
        onClose={() => setOpen(false)}
      />
    );
  }

  const decisions = getDecisions(pendingAction.actionId);
  const status = getStatus(pendingAction.actionId);
  const locked = status === 'submitting' || status === 'submitted' || status === 'expired';
  const hasInvalidApproval = reviews.some(
    ({ email, request }) =>
      email?.success === false &&
      decisions.some(
        (decision) =>
          decision.tool_call_id === request.tool_call_id && decision.decision !== 'reject',
      ),
  );

  return (
    <div
      id="pending-tool-approval-panel"
      /* The absolute review layer spans the composer width, but only its card
       * is painted and interactive. Let the thread receive clicks through the
       * transparent remainder of the layer. */
      className="pointer-events-none absolute bottom-28 z-10 w-full"
      role="region"
      aria-labelledby="pending-tool-approval-title"
      aria-live="polite"
    >
      <div className="popover border-border-light bg-surface-primary-alt rounded-theme-popover pointer-events-auto flex max-h-[70vh] flex-col border shadow-lg">
        <div className="border-border-light flex shrink-0 items-center justify-between gap-2 border-b px-3 py-2">
          <p id="pending-tool-approval-title" className="text-text-primary text-sm font-medium">
            {localize(reviews.length === 1 ? 'com_ui_review_action' : 'com_ui_review_actions', {
              0: reviews.length,
            })}
          </p>
          <TooltipAnchor
            description={localize('com_ui_collapse')}
            side="top"
            render={
              <Button
                type="button"
                variant="quiet"
                size="icon-xs"
                aria-label={localize('com_ui_collapse')}
                onClick={() => setOpen(false)}
              >
                <ChevronDown className="size-4" aria-hidden="true" />
              </Button>
            }
          />
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
          {reviews.map(({ request, config, preview, whatsapp, email, emailCrsReport }, index) => (
            <section
              key={request.tool_call_id}
              aria-labelledby={`approval-${request.tool_call_id}`}
            >
              <div className="mb-2">
                <h3
                  id={`approval-${request.tool_call_id}`}
                  className="text-text-primary text-sm font-medium [overflow-wrap:anywhere]"
                >
                  {reviews.length > 1 && `${index + 1}. `}
                  {emailReviewTitle(request.name, preview, localize)}
                </h3>
                <p className="text-text-secondary text-xs">
                  {localize(
                    request.name === 'leaf_company_whatsapp_send'
                      ? 'com_ui_whatsapp_approval_text'
                      : KIND_LABELS[preview.kind],
                  )}
                </p>
              </div>
              {request.name === 'leaf_company_whatsapp_send' && whatsapp != null && (
                <div className="space-y-2">
                  <p className="text-text-secondary text-xs break-all">
                    {localize('com_ui_whatsapp_recipient', {
                      0: whatsappRecipient(whatsapp.chatId),
                    })}
                  </p>
                  <p className="border-border-light bg-surface-tertiary text-text-primary max-h-52 overflow-auto rounded-lg border p-3 text-sm break-words whitespace-pre-wrap">
                    {whatsapp.text}
                  </p>
                </div>
              )}
              {request.name === 'leaf_company_whatsapp_send' && whatsapp == null && (
                <p role="alert">{localize('com_ui_whatsapp_draft_unavailable')}</p>
              )}
              {email?.success && (
                <div className="space-y-2 break-words">
                  <p>
                    {localize('com_ui_email_draft_recipient')}: {email.data.to.join(', ')}
                  </p>
                  {email.data.cc.length > 0 && (
                    <p>
                      {localize('com_ui_email_draft_cc')}: {email.data.cc.join(', ')}
                    </p>
                  )}
                  {email.data.bcc.length > 0 && (
                    <p>
                      {localize('com_ui_email_draft_bcc')}: {email.data.bcc.join(', ')}
                    </p>
                  )}
                  <p className="font-medium">
                    {localize('com_ui_email_draft_subject')}: {email.data.subject}
                  </p>
                  <pre className="border-border-light bg-surface-tertiary max-h-52 overflow-auto rounded-lg border p-3 text-sm break-words whitespace-pre-wrap">
                    {email.data.text}
                  </pre>
                  {email.data.attachments.length > 0 && (
                    <ul aria-label={localize('com_ui_attachments')}>
                      {email.data.attachments.map((file, index) => (
                        <li key={index}>
                          {file.fileId} ({file.version})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {email && !email.success && (
                <p role="alert">{localize('com_ui_email_preview_failed')}</p>
              )}
              {emailCrsReport && (
                <div className="text-text-secondary space-y-1 text-xs">
                  <p>
                    {emailCrsReport.score == null
                      ? localize('com_ui_email_crs_score_unavailable')
                      : localize('com_ui_email_crs_score', { score: emailCrsReport.score })}
                  </p>
                  <p>
                    {emailCrsReport.threshold == null
                      ? localize('com_ui_email_crs_threshold_unavailable')
                      : localize('com_ui_email_crs_threshold', {
                          threshold: emailCrsReport.threshold,
                        })}
                  </p>
                  {emailCrsReport.outcome === 'auto' && (
                    <p>{localize('com_ui_email_crs_auto_allowed')}</p>
                  )}
                  {emailCrsReport.outcome === 'approval' && (
                    <p>{localize('com_ui_email_crs_approval_required')}</p>
                  )}
                  {emailCrsReport.outcome === 'unscorable' && (
                    <p>{localize('com_ui_email_crs_unscorable')}</p>
                  )}
                </div>
              )}
              {!email && request.name !== 'leaf_company_whatsapp_send' && (
                <>
                  <pre className="border-border-light bg-surface-tertiary text-text-primary max-h-52 overflow-auto rounded-lg border p-3 font-mono text-xs break-words whitespace-pre-wrap">
                    {preview.body || localize('com_ui_no_arguments')}
                  </pre>
                  {preview.truncated && (
                    <p className="text-text-secondary mt-1 text-xs">
                      {localize('com_ui_preview_truncated')}
                    </p>
                  )}
                </>
              )}
              {config != null ? (
                <ToolApproval
                  approval={{
                    actionId: pendingAction.actionId,
                    allowed_decisions: email
                      ? config.allowed_decisions.filter(
                          (decision) =>
                            decision === 'reject' || (email.success && decision === 'approve'),
                        )
                      : config.allowed_decisions,
                    remember_scope: config.remember_scope,
                    remember_unavailable: config.remember_unavailable,
                    description: email ? undefined : preview.description,
                    allow_always: config.allow_always === true,
                  }}
                  toolCallId={request.tool_call_id}
                  args={request.arguments}
                  toolName={request.name}
                  surface="composer"
                />
              ) : (
                <p className="text-text-warning mt-2 flex items-center text-xs" role="alert">
                  <TriangleAlert className="mr-1.5 size-4" aria-hidden="true" />
                  {localize('com_ui_approval_unavailable')}
                </p>
              )}
            </section>
          ))}
        </div>
        <div className="border-border-light flex shrink-0 items-center justify-between gap-3 border-t px-3 py-2">
          <span className="text-text-secondary text-xs">
            {localize('com_ui_decisions_selected', {
              0: decisions.length,
              1: reviews.length,
            })}
          </span>
          <div className="flex items-center gap-2">
            {(status === 'expired' || status === 'error') && (
              <span className="text-text-warning flex items-center text-xs" role="alert">
                <TriangleAlert className="mr-1.5 size-4" aria-hidden="true" />
                {localize(
                  status === 'expired' ? 'com_ui_approval_expired' : 'com_ui_approval_error',
                )}
              </span>
            )}
            <Button
              type="button"
              size="sm"
              variant="submit"
              disabled={!isReady(pendingAction.actionId) || locked || hasInvalidApproval}
              onClick={() => submitToolApproval(pendingAction.actionId)}
            >
              {status === 'submitting'
                ? localize('com_ui_submitting')
                : localize('com_ui_continue')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
});

export const PendingToolApprovalButton = memo(function PendingToolApprovalButton({
  conversationId,
}: {
  conversationId: string;
}) {
  const localize = useLocalize();
  const pendingAction = usePendingToolApproval(conversationId);
  const [open, setOpen] = useAtom(approvalPanelOpenFamily(conversationId));
  const [, setOpenedEmailAction] = useAtom(emailReviewActionFamily(conversationId));
  const [, setOpenedWhatsAppAction] = useAtom(whatsappReviewActionFamily(conversationId));
  const [dismissed, setDismissed] = useAtom(whatsappDismissedReviewFamily(conversationId));
  const { getStatus, isActionCurrent } = useApprovalContext();
  const navigate = useInteractionNavigation();

  if (pendingAction == null) return null;
  if (isWhatsAppBatch(pendingAction.payload.action_requests)) {
    const unavailable =
      !isActionCurrent(pendingAction.actionId) || getStatus(pendingAction.actionId) === 'expired';
    if (unavailable && dismissed === pendingAction.actionId) return null;
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="hyperlink"
          size="bare"
          aria-haspopup="dialog"
          data-testid="pending-tool-approval-button"
          onClick={() => {
            setOpenedWhatsAppAction(pendingAction.actionId);
            setOpen(true);
            navigate(
              whatsappSurfaceKey(pendingAction.actionId, pendingAction.payload.action_requests),
            );
          }}
        >
          <span className="inline-flex items-center gap-1.5">
            <WhatsAppMark />
            <span>{localize('com_ui_whatsapp_view_draft')}</span>
          </span>
        </Button>
        <span className="text-text-primary text-xs">
          {localize(
            unavailable ? 'com_ui_approval_unavailable' : 'com_ui_whatsapp_awaiting_approval',
          )}
        </span>
        {unavailable && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setDismissed(pendingAction.actionId);
              setOpen(false);
            }}
          >
            {localize('com_ui_whatsapp_dismiss_reminder')}
          </Button>
        )}
      </span>
    );
  }

  const count = pendingAction.payload.action_requests.length;
  const isEmail = count === 1 && pendingAction.payload.action_requests[0]?.name === emailSendTool;
  if (isEmail) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <EmailReviewButton
          label={localize('com_ui_email_open_approval_draft')}
          testId="pending-tool-approval-button"
          onClick={() => {
            setOpenedEmailAction(pendingAction.actionId);
            setOpen(true);
            navigate(
              emailSurfaceKey(pendingAction.actionId, pendingAction.payload.action_requests),
            );
          }}
        />
        <span className="text-text-primary text-xs">
          {localize('com_ui_email_awaiting_approval')}
        </span>
      </span>
    );
  }
  const label: TranslationKeys = count === 1 ? 'com_ui_review_action' : 'com_ui_review_actions';
  return (
    <Button
      type="button"
      variant="quiet"
      size="sm"
      aria-expanded={open}
      aria-controls="pending-tool-approval-panel"
      onClick={() => setOpen((current) => !current)}
      data-testid="pending-tool-approval-button"
    >
      <span className="inline-flex items-center gap-1.5">
        <ShieldQuestion className="size-4" aria-hidden="true" />
        <span>{localize(label, { 0: count })}</span>
        {open ? (
          <ChevronDown className="size-3.5" aria-hidden="true" />
        ) : (
          <ChevronUp className="size-3.5" aria-hidden="true" />
        )}
      </span>
    </Button>
  );
});
