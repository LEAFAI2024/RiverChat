import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Checkbox, Textarea } from '@librechat/client';
import { dataService, DynamicQueryKeys } from 'librechat-data-provider';
import { parseWhatsAppOutboundPresentation } from 'librechat-data-provider';
import type { Agents } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import {
  whatsappDraft,
  whatsappRecipient,
  whatsappSurfaceKey,
  validWhatsAppDraftText,
} from './whatsapp';
import { useApprovalContext, useResumeSubmit } from '../Messages/Content/ApprovalContext';
import InteractionPanel from '~/components/InteractionPanel';
import { useAuthContext, useLocalize } from '~/hooks';
import WhatsAppCrsStatus from './Crs';
import WhatsAppMark from './Mark';

function photoReviewKey(actionId: string, toolCallId: string, fileId: string): string {
  return JSON.stringify([actionId, toolCallId, fileId]);
}

/** Read-only snapshot of the original proposal after its review has ended. */
export function WhatsAppDraftSnapshot({
  actionId,
  toolCallId,
  args,
  text,
  description,
  onClose,
}: {
  actionId: string;
  toolCallId: string;
  args: string | Record<string, unknown> | undefined;
  text: string;
  description?: string;
  onClose: () => void;
}) {
  const localize = useLocalize();
  const draft = useMemo(() => whatsappDraft('leaf_company_whatsapp_send', args), [args]);
  const presentation = useMemo(() => parseWhatsAppOutboundPresentation(description), [description]);
  return (
    <InteractionPanel
      surfaceKey={whatsappSurfaceKey(actionId, [{ tool_call_id: toolCallId }])}
      compact
      title={localize('com_ui_whatsapp_review_message')}
      target={draft ? whatsappRecipient(draft.chatId) : ''}
      onClose={onClose}
    >
      <div className="space-y-3">
        {presentation && <WhatsAppCrsStatus presentation={presentation} />}
        {draft ? (
          <p className="text-text-primary text-sm break-words whitespace-pre-wrap">{text}</p>
        ) : (
          <p role="alert">{localize('com_ui_whatsapp_draft_unavailable')}</p>
        )}
      </div>
    </InteractionPanel>
  );
}

/** Human review uses the native action envelope; closing never submits a decision. */
export default function WhatsAppDraft({
  action,
  onClose,
}: {
  action: Agents.PendingAction & { payload: Agents.ToolApprovalInterruptPayload };
  onClose: () => void;
}) {
  const localize = useLocalize();
  const {
    getStatus,
    getDecision,
    getDecisionDraft,
    setDecisionDraft,
    setDecision,
    isActionCurrent,
  } = useApprovalContext();
  const { submitToolApproval } = useResumeSubmit();
  const [reviewedPhotos, setReviewedPhotos] = useState<Set<string>>(() => new Set());
  const reviews = useMemo(
    () =>
      action.payload.action_requests.map((request) => {
        const configs = action.payload.review_configs.filter(
          (config) => config.tool_call_id === request.tool_call_id,
        );
        return {
          request,
          config: configs.length === 1 ? configs[0] : undefined,
          draft: whatsappDraft(request.name, request.arguments),
          crs: parseWhatsAppOutboundPresentation(request.description),
        };
      }),
    [action],
  );
  const status = getStatus(action.actionId);
  const current = isActionCurrent(action.actionId);
  const locked =
    !current || status === 'submitting' || status === 'submitted' || status === 'expired';
  const complete =
    reviews.length > 0 &&
    new Set(reviews.map(({ request }) => request.tool_call_id)).size === reviews.length;
  const multiple = reviews.length > 1;
  const decisionFor = (review: (typeof reviews)[number]): Agents.ToolApprovalResolution | null => {
    const { request, config, draft } = review;
    if (!config) return null;
    const retained = getDecision(action.actionId, request.tool_call_id);
    if (retained?.decision === 'reject')
      return config.allowed_decisions.includes('reject') ? retained : null;
    if (
      draft?.imageFileId !== undefined &&
      !reviewedPhotos.has(photoReviewKey(action.actionId, request.tool_call_id, draft.imageFileId))
    )
      return null;
    const editing = getDecisionDraft(action.actionId, request.tool_call_id);
    if (editing?.active === 'edit') {
      if (
        !draft ||
        !config.allowed_decisions.includes('edit') ||
        !validWhatsAppDraftText(editing.editText, draft.imageFileId !== undefined)
      )
        return null;
      const decision: Agents.ToolApprovalResolution = {
        tool_call_id: request.tool_call_id,
        decision: 'edit',
        editedArguments: {
          ...draft,
          text: editing.editText,
        },
      };
      if (draft.imageFileId !== undefined) Object.assign(decision, { photoReviewed: true });
      return decision;
    }
    if (!draft || !validWhatsAppDraftText(draft.text, draft.imageFileId !== undefined)) return null;
    if (draft.imageFileId !== undefined) {
      if (!config.allowed_decisions.includes('edit')) return null;
      const decision: Agents.ToolApprovalResolution = {
        tool_call_id: request.tool_call_id,
        decision: 'edit',
        editedArguments: { ...draft },
      };
      return Object.assign(decision, { photoReviewed: true });
    }
    if (!config.allowed_decisions.includes('approve')) return null;
    return { tool_call_id: request.tool_call_id, decision: 'approve' };
  };
  const canSend =
    complete &&
    reviews.every((review) => decisionFor(review) != null) &&
    reviews.some(
      ({ request }) => getDecision(action.actionId, request.tool_call_id)?.decision !== 'reject',
    );
  const canCancel =
    complete && reviews.every(({ config }) => config?.allowed_decisions.includes('reject'));
  const submit = (cancel: boolean) => {
    if (locked || !complete || (cancel ? !canCancel : !canSend)) return;
    // "Send all" explicitly approves every included draft; exclusions stay explicit
    // rejections. The SDK always receives the entire authoritative decision map.
    const decisions = reviews.map((review): Agents.ToolApprovalResolution | null =>
      cancel
        ? { tool_call_id: review.request.tool_call_id, decision: 'reject' }
        : decisionFor(review),
    );
    if (decisions.some((decision) => decision == null)) return;
    for (const decision of decisions) {
      if (decision) setDecision(action.actionId, decision.tool_call_id, decision);
    }
    submitToolApproval(action.actionId, { requirePendingAction: true });
  };
  const singleDraft = reviews.length === 1 ? reviews[0].draft : null;
  let sendLabel: TranslationKeys = 'com_ui_whatsapp_send_message';
  if (status === 'submitting') sendLabel = 'com_ui_submitting';
  else if (multiple) sendLabel = 'com_ui_whatsapp_send_all';
  let feedback: TranslationKeys | undefined;
  if (status === 'expired') feedback = 'com_ui_approval_expired';
  else if (!current) feedback = 'com_ui_approval_unavailable';
  else if (status === 'error') feedback = 'com_ui_approval_error';
  return (
    <InteractionPanel
      surfaceKey={whatsappSurfaceKey(action.actionId, action.payload.action_requests)}
      activateOnMount={false}
      compact
      title={localize('com_ui_whatsapp_review_message')}
      target={
        singleDraft
          ? whatsappRecipient(singleDraft.chatId)
          : localize('com_ui_whatsapp_review_count', { 0: reviews.length })
      }
      onClose={onClose}
    >
      <div className="space-y-3">
        {reviews.map(({ request, config, draft, crs }) => {
          const form = getDecisionDraft(action.actionId, request.tool_call_id);
          const photoFileId = draft?.imageFileId;
          const editing = form?.active === 'edit';
          const excluded =
            getDecision(action.actionId, request.tool_call_id)?.decision === 'reject';
          return (
            <section key={request.tool_call_id} className="space-y-2">
              {multiple && draft && (
                <h3 className="text-text-primary text-sm font-medium">
                  {whatsappRecipient(draft.chatId)}
                </h3>
              )}
              {draft ? (
                <>
                  {editing ? (
                    <Textarea
                      value={form.editText}
                      maxLength={65536}
                      disabled={locked || excluded}
                      aria-label={localize('com_ui_whatsapp_approval_text')}
                      aria-invalid={
                        !validWhatsAppDraftText(form.editText, draft.imageFileId !== undefined)
                      }
                      onChange={(event) =>
                        setDecisionDraft(action.actionId, request.tool_call_id, {
                          ...form,
                          editText: event.target.value,
                        })
                      }
                    />
                  ) : (
                    <div className="border-border-light bg-surface-secondary rounded-lg border p-3">
                      <p className="text-text-secondary mb-1 text-xs font-medium">
                        {localize('com_ui_whatsapp_approval_text')}
                      </p>
                      <div className="flex items-start gap-2">
                        <WhatsAppMark />
                        <p className="text-text-primary max-h-52 overflow-auto text-sm break-words whitespace-pre-wrap">
                          {draft.text}
                        </p>
                      </div>
                    </div>
                  )}
                  {typeof photoFileId === 'string' && (
                    <WhatsAppPhotoPreview
                      fileId={photoFileId}
                      reviewed={reviewedPhotos.has(
                        photoReviewKey(action.actionId, request.tool_call_id, photoFileId),
                      )}
                      onLoaded={() =>
                        setReviewedPhotos((current) =>
                          new Set(current).add(
                            photoReviewKey(action.actionId, request.tool_call_id, photoFileId),
                          ),
                        )
                      }
                    />
                  )}
                  {config?.allowed_decisions.includes('edit') && !editing && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={locked || excluded}
                      onClick={() =>
                        setDecisionDraft(action.actionId, request.tool_call_id, {
                          active: 'edit',
                          editText: draft.text,
                          responseText: '',
                          reason: '',
                        })
                      }
                    >
                      {localize('com_ui_whatsapp_edit_message')}
                    </Button>
                  )}
                  {editing &&
                    !validWhatsAppDraftText(form.editText, draft.imageFileId !== undefined) && (
                      <p role="alert">{localize('com_ui_whatsapp_invalid_message')}</p>
                    )}
                </>
              ) : (
                <p role="alert">{localize('com_ui_whatsapp_draft_unavailable')}</p>
              )}
              {crs && <WhatsAppCrsStatus presentation={crs} />}
              {!config && <p role="alert">{localize('com_ui_approval_unavailable')}</p>}
              {multiple && config?.allowed_decisions.includes('reject') && (
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    aria-label={localize('com_ui_whatsapp_exclude_draft')}
                    checked={excluded}
                    disabled={locked}
                    onCheckedChange={(checked) =>
                      setDecision(
                        action.actionId,
                        request.tool_call_id,
                        checked === true
                          ? { tool_call_id: request.tool_call_id, decision: 'reject' }
                          : null,
                      )
                    }
                  />
                  {localize('com_ui_whatsapp_exclude_draft')}
                </label>
              )}
            </section>
          );
        })}
        {feedback && (
          <p role="alert" className="text-text-warning text-sm">
            {localize(feedback)}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={locked || !canCancel}
            onClick={() => submit(true)}
          >
            {localize(multiple ? 'com_ui_whatsapp_cancel_all' : 'com_ui_whatsapp_cancel_message')}
          </Button>
          <Button
            size="sm"
            variant="submit"
            disabled={locked || !canSend}
            onClick={() => submit(false)}
          >
            {localize(sendLabel)}
          </Button>
        </div>
      </div>
    </InteractionPanel>
  );
}

function WhatsAppPhotoPreview({
  fileId,
  reviewed,
  onLoaded,
}: {
  fileId: string;
  reviewed: boolean;
  onLoaded: () => void;
}) {
  const localize = useLocalize();
  const { user } = useAuthContext();
  const userId = user?.id;
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [imageReady, setImageReady] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const photo = useQuery({
    queryKey: DynamicQueryKeys.whatsappActionPhotoPreview(userId ?? '', fileId),
    queryFn: async () => {
      if (!userId) throw new Error('User session unavailable');
      const response = await dataService.getFileDownload(userId, fileId);
      return response.data as Blob;
    },
    enabled: false,
    retry: false,
    staleTime: 0,
  });

  useEffect(() => {
    if (!photo.data) return;
    const url = window.URL.createObjectURL(photo.data);
    setPreviewUrl(url);
    return () => window.URL.revokeObjectURL(url);
  }, [photo.data]);

  if (previewUrl) {
    return (
      <figure className="space-y-2">
        <img
          src={previewUrl}
          alt={localize('com_ui_whatsapp_photo_preview_alt')}
          className="max-h-64 max-w-full rounded-md object-contain"
          onLoad={() => {
            setImageFailed(false);
            setImageReady(true);
          }}
          onError={() => {
            setImageReady(false);
            setImageFailed(true);
          }}
        />
        <figcaption className="text-text-secondary text-sm">
          {localize('com_ui_whatsapp_photo_from_current_message')}
        </figcaption>
        {imageFailed && <p role="alert">{localize('com_ui_whatsapp_photo_preview_failed')}</p>}
        {imageReady && (
          <Button size="sm" variant="outline" disabled={reviewed} onClick={onLoaded}>
            {localize(
              reviewed ? 'com_ui_whatsapp_photo_reviewed' : 'com_ui_whatsapp_photo_review_confirm',
            )}
          </Button>
        )}
        {imageFailed && (
          <Button
            size="sm"
            variant="outline"
            disabled={!userId || photo.isFetching}
            onClick={() => {
              setPreviewUrl(undefined);
              setImageFailed(false);
              void photo.refetch();
            }}
          >
            {localize('com_ui_whatsapp_photo_preview_open')}
          </Button>
        )}
      </figure>
    );
  }

  return (
    <div className="space-y-2">
      <p className="text-text-secondary text-sm">
        {localize('com_ui_whatsapp_photo_from_current_message')}
      </p>
      {(photo.isError || imageFailed) && (
        <p role="alert">{localize('com_ui_whatsapp_photo_preview_failed')}</p>
      )}
      <Button
        size="sm"
        variant="outline"
        disabled={!userId || photo.isFetching}
        onClick={() => void photo.refetch()}
      >
        {localize(
          photo.isFetching
            ? 'com_ui_whatsapp_photo_preview_loading'
            : 'com_ui_whatsapp_photo_preview_open',
        )}
      </Button>
    </div>
  );
}
