import { Link } from 'react-router-dom';
import type { WhatsAppOutboundPresentation } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

const decisionKeys: Record<
  NonNullable<WhatsAppOutboundPresentation['assessment']>['decision'],
  TranslationKeys
> = {
  auto_execute: 'com_ui_whatsapp_crs_decision_auto',
  requires_approval: 'com_ui_whatsapp_crs_decision_review',
  blocked: 'com_ui_whatsapp_crs_decision_blocked',
  unscorable: 'com_ui_whatsapp_crs_decision_unscorable',
};

const reasonKeys: Record<string, TranslationKeys> = {
  CRS_POLICY_REQUIRED: 'com_ui_whatsapp_crs_reason_policy',
  CRS_POLICY_LOOKUP_FAILED: 'com_ui_whatsapp_crs_reason_policy_unavailable',
  CRS_POLICY_INVALID: 'com_ui_whatsapp_crs_reason_policy_unavailable',
  CRS_SCORE_REQUIRED: 'com_ui_whatsapp_crs_reason_score',
  CRS_SCORE_UNAVAILABLE: 'com_ui_whatsapp_crs_reason_score',
  CRS_SCORE_INVALID: 'com_ui_whatsapp_crs_reason_score',
  CRS_FACTORS_INVALID: 'com_ui_whatsapp_crs_reason_score',
  CRS_SCORE_OVERFLOW: 'com_ui_whatsapp_crs_reason_score',
  CRS_SCOPE_INVALID: 'com_ui_whatsapp_crs_reason_policy',
  CRS_MANDATORY_APPROVAL: 'com_ui_whatsapp_crs_reason_approval',
  CRS_FINANCIAL_APPROVAL_REQUIRED: 'com_ui_whatsapp_crs_reason_financial',
  CRS_SCORE_ABOVE_THRESHOLD: 'com_ui_whatsapp_crs_reason_threshold',
  CRS_USER_REVIEW_SELECTED: 'com_ui_whatsapp_crs_reason_user_review',
  CRS_AUTOMATION_DISABLED: 'com_ui_whatsapp_crs_reason_disabled',
  CRS_AUTO_EXECUTION_ALLOWED: 'com_ui_whatsapp_crs_reason_allowed',
};

export default function WhatsAppCrsStatus({
  presentation,
}: {
  presentation: WhatsAppOutboundPresentation;
}) {
  const localize = useLocalize();
  const assessment = presentation.assessment;
  const reasonKey = assessment
    ? (reasonKeys[assessment.reasonCode] ?? 'com_ui_whatsapp_crs_reason_other')
    : 'com_ui_whatsapp_crs_reason_other';
  const actualLink =
    presentation.status === 'awaiting_approval'
      ? presentation.draftLink
      : presentation.status === 'sent'
        ? presentation.sentLink
        : presentation.status === 'uncertain'
          ? presentation.uncertainLink
          : undefined;
  const linkLabel = 'com_ui_whatsapp_crs_open_conversation';

  return (
    <div className="text-text-secondary space-y-1 text-xs" role="status">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-text-primary font-medium">
          {localize('com_ui_whatsapp_crs_title')}
        </span>
        <span>
          {presentation.scoreAvailability === 'available' && typeof assessment?.score === 'number'
            ? localize('com_ui_whatsapp_crs_score', { score: assessment.score })
            : localize('com_ui_whatsapp_crs_score_unavailable')}
        </span>
        <span>
          {presentation.thresholdAvailability === 'available' &&
          typeof assessment?.threshold === 'number'
            ? localize('com_ui_whatsapp_crs_threshold', { threshold: assessment.threshold })
            : localize('com_ui_whatsapp_crs_threshold_unavailable')}
        </span>
      </div>
      <p>
        {localize(
          assessment
            ? decisionKeys[assessment.decision]
            : 'com_ui_whatsapp_crs_decision_unscorable',
        )}
      </p>
      <p>{localize(reasonKey)}</p>
      {actualLink ? (
        <Link className="text-text-primary underline" to={actualLink}>
          {localize(linkLabel)}
        </Link>
      ) : (
        <p className="text-text-secondary">{localize('com_ui_whatsapp_crs_link_unavailable')}</p>
      )}
    </div>
  );
}
