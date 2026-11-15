import { Link } from 'react-router-dom';
import { Button } from '@librechat/client';
import type { ActionLogItem } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks/useLocalize';
import { useActionLog } from '~/data-provider/ActionGovernance/queries';
import { formatDisplayDateTime } from '~/utils/date';
import useLocalize from '~/hooks/useLocalize';

const eventKeys: Record<ActionLogItem['eventType'], TranslationKeys> = {
  instruction: 'com_ui_action_log_event_instruction',
  action_planned: 'com_ui_action_log_event_action_planned',
  action_started: 'com_ui_action_log_event_action_started',
  action_retry: 'com_ui_action_log_event_action_retry',
  action_cancelled: 'com_ui_action_log_event_action_cancelled',
  action_blocked: 'com_ui_action_log_event_action_blocked',
  action_completed: 'com_ui_action_log_event_action_completed',
  action_failed: 'com_ui_action_log_event_action_failed',
  action_unconfirmed: 'com_ui_action_log_event_action_unconfirmed',
  approval_recorded: 'com_ui_action_log_event_approval_recorded',
  report_recorded: 'com_ui_action_log_event_report_recorded',
};
const actorKeys: Record<ActionLogItem['actor'], TranslationKeys> = {
  human: 'com_ui_action_log_actor_human',
  ai: 'com_ui_action_log_actor_ai',
  system: 'com_ui_action_log_actor_system',
};
const statusKeys: Record<ActionLogItem['status'], TranslationKeys> = {
  received: 'com_ui_action_log_status_received',
  planned: 'com_ui_action_log_status_planned',
  running: 'com_ui_action_log_status_running',
  retrying: 'com_ui_action_log_status_retrying',
  cancelled: 'com_ui_action_log_status_cancelled',
  awaiting_approval: 'com_ui_action_log_status_awaiting_approval',
  blocked: 'com_ui_action_log_status_blocked',
  completed: 'com_ui_action_log_status_completed',
  failed: 'com_ui_action_log_status_failed',
  unconfirmed: 'com_ui_action_log_status_unconfirmed',
  reported: 'com_ui_action_log_status_reported',
};
const approvalKeys: Record<NonNullable<ActionLogItem['approvalStatus']>, TranslationKeys> = {
  not_required: 'com_ui_action_log_approval_not_required',
  awaiting: 'com_ui_action_log_approval_awaiting',
  approved: 'com_ui_action_log_approval_approved',
  rejected: 'com_ui_action_log_approval_rejected',
};
const reportingKeys: Record<NonNullable<ActionLogItem['reportingStatus']>, TranslationKeys> = {
  pending: 'com_ui_action_log_reporting_pending',
  reported: 'com_ui_action_log_reporting_reported',
  failed: 'com_ui_action_log_reporting_failed',
};
const reasonKeys: Record<string, TranslationKeys> = {
  CRS_POLICY_REQUIRED: 'com_ui_action_log_reason_policy',
  CRS_POLICY_LOOKUP_FAILED: 'com_ui_action_log_reason_policy_unavailable',
  CRS_SCORE_REQUIRED: 'com_ui_action_log_reason_score',
  CRS_SCORE_UNAVAILABLE: 'com_ui_action_log_reason_score',
  CRS_SCORE_INVALID: 'com_ui_action_log_reason_score',
  CRS_SCORE_OVERFLOW: 'com_ui_action_log_reason_score',
  CRS_SCOPE_REQUIRED: 'com_ui_action_log_reason_scope',
  CRS_MANDATORY_APPROVAL: 'com_ui_action_log_reason_approval',
  CRS_FINANCIAL_CONTENT_APPROVAL: 'com_ui_whatsapp_crs_reason_financial_content',
  CRS_CLASSIFICATION_UNKNOWN: 'com_ui_whatsapp_crs_reason_classification_unknown',
  CRS_FINANCIAL_APPROVAL_REQUIRED: 'com_ui_action_log_reason_financial',
  CRS_SCORE_ABOVE_THRESHOLD: 'com_ui_action_log_reason_threshold',
  CRS_USER_REVIEW_SELECTED: 'com_ui_whatsapp_crs_reason_user_review',
  CRS_AUTOMATION_DISABLED: 'com_ui_action_log_reason_disabled',
  CRS_AUTO_EXECUTION_ALLOWED: 'com_ui_action_log_reason_allowed',
};

const contentOriginKeys: Record<NonNullable<ActionLogItem['contentOrigin']>, TranslationKeys> = {
  persisted_user_message: 'com_ui_action_log_origin_persisted',
  manual_request: 'com_ui_action_log_origin_request',
  human_edited_ai_draft: 'com_ui_action_log_origin_edited',
  ai_draft: 'com_ui_action_log_origin_ai',
};

function ActionEvent({ item }: { item: ActionLogItem }) {
  const localize = useLocalize();
  const score = item.crs?.score;
  const crsReason = item.crs?.reasonCode;
  const instruction = item.eventType === 'instruction';
  const whatsappSend = item.toolName === 'leaf_company_whatsapp_send';
  let delivery: string | undefined;
  let sent = false;
  if (whatsappSend && item.eventType === 'action_completed' && item.executionEvidence) {
    try {
      const evidence: unknown = JSON.parse(item.executionEvidence);
      if (typeof evidence === 'object' && evidence !== null && 'delivery' in evidence) {
        sent = 'state' in evidence && evidence.state === 'sent';
        const value = evidence.delivery;
        if (value === 'delivered' || value === 'not_confirmed') delivery = value;
      }
    } catch {
      // Older records may not contain structured delivery evidence.
    }
  }
  const title =
    whatsappSend && sent && item.approvalStatus === 'approved'
      ? 'com_ui_action_log_whatsapp_approved_sent'
      : eventKeys[item.eventType];
  return (
    <li className="border-border-light min-w-0 space-y-3 border-b py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-medium break-words">{localize(title)}</h3>
        <time className="text-text-secondary text-xs" dateTime={item.createdAt}>
          {formatDisplayDateTime(new Date(item.createdAt))}
        </time>
      </div>
      {instruction ? (
        <div className="space-y-1">
          {item.contentOrigin && (
            <p className="text-text-secondary text-sm font-medium">
              {localize(contentOriginKeys[item.contentOrigin])}
            </p>
          )}
          {typeof item.content === 'string' ? (
            <p className="text-sm break-words whitespace-pre-wrap">{item.content}</p>
          ) : (
            <p className="text-text-secondary text-sm">
              {localize('com_ui_action_log_content_missing')}
            </p>
          )}
        </div>
      ) : (
        typeof item.content === 'string' &&
        item.eventType !== 'report_recorded' &&
        (!whatsappSend || item.eventType === 'approval_recorded') && (
          <div className="space-y-1">
            <p className="text-text-secondary text-sm font-medium">
              {localize('com_ui_action_log_action_details')}
            </p>
            <p className="text-sm break-words whitespace-pre-wrap">{item.content}</p>
          </div>
        )
      )}
      <dl className="text-text-secondary flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <div>
          <dt className="inline font-medium">{localize('com_ui_action_log_actor')}: </dt>
          <dd className="inline">{localize(actorKeys[item.actor])}</dd>
        </div>
        <div>
          <dt className="inline font-medium">{localize('com_ui_action_log_status')}: </dt>
          <dd className="inline">{localize(statusKeys[item.status])}</dd>
        </div>
        <div>
          <dt className="inline font-medium">{localize('com_ui_action_log_approval')}: </dt>
          <dd className="inline">
            {item.approvalStatus
              ? localize(approvalKeys[item.approvalStatus])
              : localize('com_ui_action_log_not_recorded')}
          </dd>
        </div>
        <div>
          <dt className="inline font-medium">{localize('com_ui_action_log_reporting')}: </dt>
          <dd className="inline">
            {item.reportingStatus
              ? localize(reportingKeys[item.reportingStatus])
              : localize('com_ui_action_log_not_recorded')}
          </dd>
        </div>
        <div>
          <dt className="inline font-medium">{localize('com_ui_action_log_crs')}: </dt>
          <dd className="inline">
            {typeof score === 'number' ? (
              <>
                {localize('com_ui_action_log_score', { score })}
                {typeof item.crs?.threshold === 'number' && (
                  <>
                    {' '}
                    · {localize('com_ui_action_log_threshold', { threshold: item.crs.threshold })}
                  </>
                )}
                {crsReason && (
                  <> · {localize(reasonKeys[crsReason] ?? 'com_ui_action_log_reason_review')}</>
                )}
              </>
            ) : (
              localize('com_ui_action_log_unscored')
            )}
          </dd>
        </div>
        {item.reportedOutcome && (
          <div>
            <dt className="inline font-medium">
              {localize('com_ui_action_log_reported_outcome')}:{' '}
            </dt>
            <dd className="inline">{localize(statusKeys[item.reportedOutcome])}</dd>
          </div>
        )}
      </dl>
      {whatsappSend && sent && delivery === 'delivered' && (
        <p className="text-text-secondary text-sm">
          {localize('com_ui_action_log_delivery_delivered')}
        </p>
      )}
      {item.sourceKind === 'message' && item.conversationId && (
        <Link className="text-sm underline" to={`/c/${encodeURIComponent(item.conversationId)}`}>
          {localize('com_ui_action_log_open_source')}
        </Link>
      )}
      {item.sourceKind === 'whatsapp_request' && (
        <p className="text-text-secondary text-xs">
          {localize('com_ui_action_log_origin_request')}
        </p>
      )}
    </li>
  );
}

export default function ActionLog({ userId }: { userId: string | undefined }) {
  const localize = useLocalize();
  const query = useActionLog(userId);
  const items = query.isSuccess ? query.data?.pages.flatMap((page) => page.items) : undefined;
  if (!userId) return <p role="alert">{localize('com_ui_action_log_sign_in')}</p>;
  return (
    <section aria-label={localize('com_ui_action_log_title')} className="min-w-0 space-y-3">
      <p className="text-text-secondary text-sm">{localize('com_ui_action_log_description')}</p>
      <Button
        type="button"
        variant="outline"
        disabled={query.isFetching}
        aria-busy={query.isFetching}
        onClick={() => void query.refetch()}
      >
        {localize(query.isFetching ? 'com_ui_action_log_refreshing' : 'com_ui_action_log_refresh')}
      </Button>
      {query.isLoading && <p role="status">{localize('com_ui_loading')}</p>}
      {query.isError && (
        <div role="alert" className="space-y-2">
          <p>{localize('com_ui_action_log_read_error')}</p>
          <Button
            type="button"
            variant="outline"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {localize('com_ui_retry')}
          </Button>
        </div>
      )}
      {query.isSuccess && items?.length === 0 && !query.hasNextPage && (
        <p className="text-text-secondary py-8">{localize('com_ui_action_log_empty')}</p>
      )}
      <ul className="divide-border-light divide-y">
        {items?.map((item) => (
          <ActionEvent key={item.eventId} item={item} />
        ))}
      </ul>
      {query.isSuccess && query.hasNextPage && (
        <Button
          type="button"
          variant="outline"
          disabled={query.isFetching}
          onClick={() => void query.fetchNextPage()}
        >
          {localize(query.isFetchingNextPage ? 'com_ui_loading' : 'com_ui_notebook_more')}
        </Button>
      )}
    </section>
  );
}
