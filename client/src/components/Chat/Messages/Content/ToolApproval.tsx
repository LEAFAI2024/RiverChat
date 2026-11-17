import { useId, useContext, useEffect, useMemo, useState } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { Button, TextareaAutosize } from '@librechat/client';
import {
  X,
  Check,
  Pencil,
  CheckCheck,
  MessageSquare,
  ShieldQuestion,
  TriangleAlert,
} from 'lucide-react';
import type { Agents } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import {
  approvalPanelOpenFamily,
  pendingApprovalActionFamily,
  useComposerPresentsApproval,
  whatsappReviewActionFamily,
} from '~/components/Chat/approval/state';
import {
  whatsappDraft,
  validWhatsAppDraftText,
  whatsappSurfaceKey,
} from '~/components/Chat/approval/whatsapp';
import { emailSurfaceKey, isPrivateEmailSendTool } from '~/components/Chat/approval/email';
import EmailReviewButton from '~/components/Chat/approval/EmailReviewButton';
import { WhatsAppDraftSnapshot } from '~/components/Chat/approval/Draft';
import { useInteractionNavigation } from '~/components/InteractionHost';
import { boundApprovalLabel } from '~/components/Chat/approval/preview';
import { useApprovalContext, useResumeSubmit } from './ApprovalContext';
import WhatsAppMark from '~/components/Chat/approval/Mark';
import { ChatContext } from '~/Providers/ChatContext';
import { useLocalize } from '~/hooks';
import { cn, logger } from '~/utils';

/**
 * The resume route rejects an `edit` whose `editedArguments` isn't a plain object
 * (`findIncompleteDecisions`), so mirror that here — `JSON.parse` alone also accepts
 * `null`/arrays/primitives, which would enable Submit for a value that can only 400.
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type DecisionType = Agents.ToolApprovalDecisionType;

const DECISION_ICON: Record<DecisionType, React.ComponentType<{ className?: string }>> = {
  approve: Check,
  reject: X,
  edit: Pencil,
  respond: MessageSquare,
};

const DECISION_LABEL: Record<DecisionType, TranslationKeys> = {
  approve: 'com_ui_approve',
  reject: 'com_ui_reject',
  edit: 'com_ui_edit',
  respond: 'com_ui_respond',
};

/** Pretty-print tool args as JSON for the `edit` textarea seed. */
function seedArgs(args: string | Record<string, unknown> | undefined): string {
  if (args == null) {
    return '{}';
  }
  if (typeof args === 'string') {
    try {
      return JSON.stringify(JSON.parse(args), null, 2);
    } catch {
      return args;
    }
  }
  try {
    return JSON.stringify(args, null, 2);
  } catch (e) {
    logger.error('ToolApproval - failed to stringify args', e);
    return '{}';
  }
}

/**
 * Renders approve / reject / edit / respond controls for a paused tool call,
 * scoped to the decisions the server allows. Records its decision in the
 * batch {@link useApprovalContext}; the lead card additionally renders the
 * single submit button covering every paused call in the action. While the
 * composer's review panel is open on the same action, a thread card renders
 * only the record of the request: the panel owns the decisions and the submit,
 * and it overlays the tail of the thread where this card sits.
 */
export default function ToolApproval({
  approval,
  toolCallId,
  args,
  toolName,
  surface = 'thread',
}: {
  approval: NonNullable<Agents.ToolCall['approval']>;
  toolCallId: string;
  toolName?: string;
  args: string | Record<string, unknown> | undefined;
  /** The composer panel owns one batch submit; thread cards keep the lead button. */
  surface?: 'thread' | 'composer';
}) {
  const localize = useLocalize();
  const isWhatsApp = toolName === 'leaf_company_whatsapp_send';
  const isEmail = isPrivateEmailSendTool(toolName);
  const draft = useMemo(() => whatsappDraft(toolName, args), [toolName, args]);
  const invalidJsonId = useId();
  const allowAlwaysHintId = useId();
  const { actionId, allowed_decisions: allowedDecisions, description } = approval;
  const [snapshotOpen, setSnapshotOpen] = useState(false);
  const rememberScope = approval.remember_scope;
  const rememberUnavailable = approval.remember_unavailable;
  const unavailableLabels: Record<NonNullable<typeof rememberUnavailable>, TranslationKeys> = {
    connection: 'com_ui_tool_approval_connection_unavailable',
    disabled: 'com_ui_tool_approval_remember_disabled',
    storage: 'com_ui_tool_approval_storage_unavailable',
    background: 'com_ui_tool_approval_background_unavailable',
  };
  const conversationId = useContext(ChatContext)?.conversation?.conversationId;
  const navigate = useInteractionNavigation();
  const [, setPanelOpen] = useAtom(approvalPanelOpenFamily(conversationId ?? ''));
  const [, setOpenedWhatsAppAction] = useAtom(whatsappReviewActionFamily(conversationId ?? ''));
  const pendingAction = useAtomValue(pendingApprovalActionFamily(conversationId ?? ''));
  const composerPresents = useComposerPresentsApproval(conversationId, actionId);
  const deferToComposer = surface === 'thread' && composerPresents;
  const canAllowAlways = approval.allow_always === true && allowedDecisions.includes('approve');
  const {
    registerToolCall,
    unregisterToolCall,
    setDecision,
    getDecision,
    getDecisionDraft,
    setDecisionDraft,
    isReady,
    getStatus,
    isActionCurrent,
    getLeadToolCallId,
    getRegisteredCount,
  } = useApprovalContext();
  const { submitToolApproval } = useResumeSubmit();

  const retainedDecision = getDecision(actionId, toolCallId);
  const initialDecision =
    retainedDecision != null && allowedDecisions.includes(retainedDecision.decision)
      ? retainedDecision
      : undefined;
  const retainedDraft =
    initialDecision?.decision === 'edit'
      ? whatsappDraft(toolName, initialDecision.editedArguments)
      : null;
  let initialEditText: string;
  if (isWhatsApp) {
    initialEditText = retainedDraft?.text ?? draft?.text ?? '';
  } else if (initialDecision?.decision === 'edit') {
    initialEditText = JSON.stringify(initialDecision.editedArguments, null, 2) ?? '{}';
  } else {
    initialEditText = seedArgs(args);
  }
  const decisionDraft = getDecisionDraft(actionId, toolCallId) ?? {
    active: initialDecision?.decision ?? null,
    allowAlways: canAllowAlways && initialDecision?.scope === 'session',
    editText: initialEditText,
    responseText:
      initialDecision?.decision === 'respond' ? (initialDecision.responseText ?? '') : '',
    reason: initialDecision?.decision === 'reject' ? (initialDecision.reason ?? '') : '',
  };
  const { active, editText, responseText, reason } = decisionDraft;
  const allowAlways = canAllowAlways && active === 'approve' && decisionDraft.allowAlways === true;
  const updateDecisionDraft = (updates: Partial<typeof decisionDraft>) =>
    setDecisionDraft(actionId, toolCallId, { ...decisionDraft, ...updates });

  useEffect(() => {
    registerToolCall(actionId, toolCallId);
    // Drop the registration when this card unmounts (e.g. the tool resolved and the
    // card was replaced) so a stale entry can't keep the batch's `isReady` false.
    return () => unregisterToolCall(actionId, toolCallId);
  }, [registerToolCall, unregisterToolCall, actionId, toolCallId]);

  const status = getStatus(actionId);
  const locked = status === 'submitting' || status === 'submitted' || status === 'expired';
  const safeDescription =
    description == null ? undefined : boundApprovalLabel(description, 1024).label;

  /** Recompute and store this card's decision whenever inputs change. A null
   *  resolution (e.g. invalid edit JSON) clears it so submit stays disabled. */
  useEffect(() => {
    // WhatsApp's thread is a callout, never a second decision form.
    if ((isWhatsApp || isEmail) && surface === 'thread') return;
    if (locked) {
      return;
    }
    if (active == null) {
      setDecision(actionId, toolCallId, null);
      return;
    }
    if (
      isWhatsApp &&
      (draft == null || !validWhatsAppDraftText(draft.text)) &&
      active === 'approve'
    ) {
      setDecision(actionId, toolCallId, null);
      return;
    }
    if (active === 'approve') {
      setDecision(actionId, toolCallId, {
        tool_call_id: toolCallId,
        decision: 'approve',
        ...(allowAlways && { scope: 'session' }),
      });
      return;
    }
    if (active === 'reject') {
      setDecision(actionId, toolCallId, {
        tool_call_id: toolCallId,
        decision: 'reject',
        reason: reason.trim() || undefined,
      });
      return;
    }
    if (active === 'respond') {
      const trimmed = responseText.trim();
      setDecision(
        actionId,
        toolCallId,
        trimmed.length > 0
          ? { tool_call_id: toolCallId, decision: 'respond', responseText: trimmed }
          : null,
      );
      return;
    }
    if (active === 'edit') {
      if (isWhatsApp) {
        setDecision(
          actionId,
          toolCallId,
          draft != null && validWhatsAppDraftText(editText)
            ? {
                tool_call_id: toolCallId,
                decision: 'edit',
                editedArguments: { ...draft, text: editText },
              }
            : null,
        );
        return;
      }
      try {
        const parsed = JSON.parse(editText) as unknown;
        setDecision(
          actionId,
          toolCallId,
          isPlainObject(parsed)
            ? { tool_call_id: toolCallId, decision: 'edit', editedArguments: parsed }
            : null,
        );
      } catch {
        setDecision(actionId, toolCallId, null);
      }
    }
  }, [
    active,
    draft,
    isWhatsApp,
    isEmail,
    allowAlways,
    editText,
    responseText,
    reason,
    locked,
    setDecision,
    actionId,
    toolCallId,
    surface,
  ]);

  const editIsValid = useMemo(() => {
    if (active !== 'edit') {
      return true;
    }
    if (isWhatsApp) return draft != null && validWhatsAppDraftText(editText);
    try {
      return isPlainObject(JSON.parse(editText));
    } catch {
      return false;
    }
  }, [active, editText, draft, isWhatsApp]);

  const isLead = getLeadToolCallId(actionId) === toolCallId;
  const count = getRegisteredCount(actionId);
  const ready = isReady(actionId);

  const submitLabel = useMemo(() => {
    if (status === 'submitting') {
      return localize('com_ui_submitting');
    }
    if (count > 1) {
      return localize('com_ui_submit_decisions', { 0: count });
    }
    return localize('com_ui_submit');
  }, [status, count, localize]);

  if (status === 'submitted' && !isWhatsApp) {
    return null;
  }

  if (isWhatsApp && surface === 'thread') {
    const current =
      pendingAction?.actionId === actionId &&
      pendingAction.payload.type === 'tool_approval' &&
      isActionCurrent(actionId) &&
      !locked;
    return (
      <div className="my-2 flex flex-wrap items-center gap-2 text-sm" data-testid="tool-approval">
        <WhatsAppMark />
        <span className="text-text-primary">{localize('com_ui_whatsapp_draft_ready')}</span>
        <Button
          variant="hyperlink"
          size="bare"
          disabled={!current && draft == null}
          onClick={() => {
            if (current && pendingAction?.payload.type === 'tool_approval') {
              setOpenedWhatsAppAction(actionId);
              setPanelOpen(true);
              navigate(whatsappSurfaceKey(actionId, pendingAction.payload.action_requests));
            } else if (draft != null) setSnapshotOpen(true);
          }}
        >
          {localize('com_ui_whatsapp_view_draft')}
        </Button>
        {snapshotOpen && !current && (
          <WhatsAppDraftSnapshot
            actionId={actionId}
            toolCallId={toolCallId}
            args={args}
            text={draft?.text ?? ''}
            description={description}
            onClose={() => setSnapshotOpen(false)}
          />
        )}
      </div>
    );
  }

  if (isEmail && surface === 'thread') {
    const current =
      pendingAction?.actionId === actionId &&
      pendingAction.payload.type === 'tool_approval' &&
      pendingAction.payload.action_requests.some(
        (request) => request.tool_call_id === toolCallId && request.name === toolName,
      ) &&
      isActionCurrent(actionId);
    return (
      <div
        className="border-border-light bg-surface-secondary my-2 flex flex-wrap items-center gap-3 rounded-lg border p-4 text-sm"
        data-testid="tool-approval"
      >
        <span className="text-text-primary font-medium">
          {localize('com_ui_email_draft_ready')}
        </span>
        <EmailReviewButton
          label={localize('com_ui_email_view_draft')}
          disabled={!current || locked}
          onClick={() => {
            if (
              !current ||
              locked ||
              pendingAction == null ||
              pendingAction.payload.type !== 'tool_approval'
            )
              return;
            setPanelOpen(true);
            navigate(emailSurfaceKey(actionId, pendingAction.payload.action_requests));
          }}
        />
        <span className="text-text-secondary">
          {localize(current ? 'com_ui_email_awaiting_approval' : 'com_ui_email_review_unavailable')}
        </span>
      </div>
    );
  }

  const descriptionNode = safeDescription != null && safeDescription.length > 0 && (
    <p className="text-text-secondary text-sm">{safeDescription}</p>
  );

  if (deferToComposer) {
    return (
      <div
        className="border-border-light bg-surface-secondary my-2 flex w-full flex-col gap-2 rounded-lg border p-3"
        data-testid="tool-approval"
        data-tool-call-id={toolCallId}
      >
        {descriptionNode}
        <p className="text-text-secondary flex items-center gap-1.5 text-xs">
          <ShieldQuestion className="size-4 shrink-0" aria-hidden="true" />
          {localize('com_ui_approval_review_in_composer')}
        </p>
      </div>
    );
  }

  return (
    <div
      className={
        isWhatsApp && surface === 'composer'
          ? 'mt-3 flex w-full flex-col gap-2'
          : 'border-border-light bg-surface-secondary my-2 flex w-full flex-col gap-2 rounded-lg border p-3'
      }
      data-testid="tool-approval"
      data-tool-call-id={toolCallId}
    >
      {descriptionNode}
      {rememberUnavailable && (
        <p className="text-text-warning text-xs" role="status">
          {localize(unavailableLabels[rememberUnavailable])}
        </p>
      )}
      {rememberScope && (
        <p className="text-text-secondary text-xs">
          {localize(
            rememberScope === 'chat'
              ? 'com_ui_tool_approval_remember_chat'
              : 'com_ui_tool_approval_remember_always',
          )}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {allowedDecisions.map((decision) => {
          const Icon = DECISION_ICON[decision];
          const pressed = active === decision && (decision !== 'approve' || !allowAlways);
          return (
            <Button
              key={decision}
              size="sm"
              variant={pressed ? 'default' : 'outline'}
              disabled={locked || (isWhatsApp && draft == null && decision !== 'reject')}
              aria-pressed={pressed}
              onClick={() =>
                updateDecisionDraft({ active: pressed ? null : decision, allowAlways: false })
              }
              className="inline-flex items-center gap-1.5"
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {localize(
                isWhatsApp && decision === 'edit'
                  ? 'com_ui_whatsapp_edit_message'
                  : DECISION_LABEL[decision],
              )}
            </Button>
          );
        })}
        {canAllowAlways && (
          <Button
            size="sm"
            variant={allowAlways ? 'default' : 'outline'}
            disabled={locked}
            aria-pressed={allowAlways}
            aria-describedby={allowAlwaysHintId}
            onClick={() =>
              updateDecisionDraft({
                active: allowAlways ? null : 'approve',
                allowAlways: !allowAlways,
              })
            }
          >
            <CheckCheck className="h-4 w-4" aria-hidden="true" />
            {localize('com_ui_approve_always')}
          </Button>
        )}
      </div>
      {canAllowAlways && (
        <p
          id={allowAlwaysHintId}
          className={cn('text-text-secondary text-xs', !allowAlways && 'sr-only')}
        >
          {localize('com_ui_approve_always_hint')}
        </p>
      )}

      {isWhatsApp && (
        <p className="text-text-secondary text-xs">
          {localize(
            draft == null
              ? 'com_ui_whatsapp_draft_unavailable'
              : 'com_ui_whatsapp_final_draft_hint',
          )}
        </p>
      )}
      {active === 'edit' && (
        <div className="flex flex-col gap-1">
          <TextareaAutosize
            value={editText}
            disabled={locked}
            onChange={(e) => updateDecisionDraft({ editText: e.target.value })}
            minRows={3}
            maxRows={16}
            variant="framed"
            aria-label={localize(isWhatsApp ? 'com_ui_whatsapp_approval_text' : 'com_ui_edit')}
            aria-invalid={!editIsValid}
            aria-describedby={editIsValid ? undefined : invalidJsonId}
          />
          {!editIsValid && (
            <span id={invalidJsonId} className="text-text-warning text-xs">
              {localize(isWhatsApp ? 'com_ui_whatsapp_invalid_message' : 'com_ui_invalid_json')}
            </span>
          )}
        </div>
      )}

      {active === 'respond' && (
        <TextareaAutosize
          value={responseText}
          disabled={locked}
          onChange={(e) => updateDecisionDraft({ responseText: e.target.value })}
          minRows={2}
          maxRows={12}
          placeholder={localize('com_ui_tool_response_placeholder')}
          variant="framed"
          aria-label={localize('com_ui_respond')}
        />
      )}

      {active === 'reject' && (
        <TextareaAutosize
          value={reason}
          disabled={locked}
          onChange={(e) => updateDecisionDraft({ reason: e.target.value })}
          minRows={1}
          maxRows={6}
          placeholder={localize('com_ui_reject_reason_placeholder')}
          variant="framed"
          aria-label={localize('com_ui_reject')}
        />
      )}

      {surface === 'thread' && isLead && (
        <div className="mt-1 flex items-center gap-3">
          <Button
            size="sm"
            variant="submit"
            disabled={!ready || locked}
            onClick={() => submitToolApproval(actionId)}
          >
            {submitLabel}
          </Button>
          {status === 'expired' && (
            <span className="text-text-warning flex items-center text-xs">
              <TriangleAlert className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {localize('com_ui_approval_expired')}
            </span>
          )}
          {status === 'error' && (
            <span className="text-text-warning flex items-center text-xs">
              <TriangleAlert className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {localize('com_ui_approval_error')}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
