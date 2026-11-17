import { Link } from 'react-router-dom';
import type { WhatsAppOutboundPresentation } from 'librechat-data-provider';
import type { TranslationKeys } from '~/hooks';
import { useLocalize } from '~/hooks';

const decisionKeys: Record<
  NonNullable<WhatsAppOutboundPresentation['assessment']>['decision'],
  TranslationKeys
> = {
  auto_execute: 'com_ui_whatsapp_crs_decision_auto_short',
  requires_approval: 'com_ui_whatsapp_crs_decision_review_short',
  blocked: 'com_ui_whatsapp_crs_decision_blocked_short',
  unscorable: 'com_ui_whatsapp_crs_decision_unscorable_short',
};

const scopeKeys: Record<'group' | 'role' | 'project', TranslationKeys> = {
  group: 'com_ui_whatsapp_crs_scope_group',
  role: 'com_ui_whatsapp_crs_scope_role',
  project: 'com_ui_whatsapp_crs_scope_project',
};

export default function WhatsAppCrsStatus({
  presentation,
}: {
  presentation: WhatsAppOutboundPresentation;
}) {
  const localize = useLocalize();
  const assessment = presentation.assessment;
  const scopeTypes = [...new Set(assessment?.scopeTypes ?? [])];
  const scope =
    scopeTypes.length > 0
      ? scopeTypes.map((scopeType) => localize(scopeKeys[scopeType])).join(' / ')
      : localize('com_ui_whatsapp_crs_scope_unavailable');
  const score =
    presentation.scoreAvailability === 'available' && typeof assessment?.score === 'number'
      ? String(assessment.score)
      : localize('com_ui_whatsapp_crs_score_unavailable_short');
  const threshold =
    presentation.thresholdAvailability === 'available' && typeof assessment?.threshold === 'number'
      ? String(assessment.threshold)
      : localize('com_ui_whatsapp_crs_threshold_unavailable_short');
  const decision = localize(
    assessment
      ? decisionKeys[assessment.decision]
      : 'com_ui_whatsapp_crs_decision_unscorable_short',
  );
  let actualLink: string | undefined;
  switch (presentation.status) {
    case 'awaiting_approval':
      actualLink = presentation.draftLink;
      break;
    case 'sent':
      actualLink = presentation.sentLink;
      break;
    case 'uncertain':
      actualLink = presentation.uncertainLink;
      break;
  }

  return (
    <div
      className="text-text-secondary flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"
      role="status"
    >
      <span className="text-text-primary font-medium">
        {localize('com_ui_whatsapp_crs_summary', { scope, score, threshold, decision })}
      </span>
      {actualLink && (
        <Link className="text-text-primary underline" to={actualLink}>
          {localize('com_ui_whatsapp_crs_open_conversation')}
        </Link>
      )}
    </div>
  );
}
