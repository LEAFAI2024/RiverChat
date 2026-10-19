import { memo } from 'react';
import type { TConversation } from 'librechat-data-provider';
import { useCompactionMarker } from '~/hooks/Chat/useCompactConversation';
import { Summary as BalanceSummary } from '~/components/Balance';
import useBalanceSummary from '~/hooks/useBalanceSummary';
import useTokenUsage from '~/hooks/Chat/useTokenUsage';
import { useGetStartupConfig } from '~/data-provider';
import { useLocalize } from '~/hooks';
import UsagePopover from './Popover';
import Gauge from './Gauge';

interface TokenUsageProps {
  index: number;
  conversation: TConversation | null;
  isSubmitting: boolean;
}

/** Keep the stream projection and compaction marker alive for the conversation,
 *  independently of the balance disclosure. Unmounting the usage reader removes
 *  shared pending usage and replay keys. */
function UsageController(props: TokenUsageProps) {
  useTokenUsage(props);
  useCompactionMarker(props.conversation?.conversationId, props.isSubmitting);
  return null;
}

/** The gauge for a deployment that turned context usage off but meters credits:
 *  its ring is the share of the balance allotment spent. */
function BalanceIndicator({ conversationId }: { conversationId: string }) {
  const localize = useLocalize();
  const { state, currency } = useBalanceSummary();
  if (state.status === 'empty') {
    return null;
  }
  const summary = state.status === 'success' ? state.summary : null;
  const usedPercent = summary?.usedPercent ?? null;
  const label = localize('com_nav_balance');

  return (
    <UsagePopover
      resetKey={conversationId}
      label={label}
      cardLabel={label}
      busy={state.status === 'loading'}
      trigger={() =>
        /** A meter has no indeterminate state: until there is a share to report
         *  (loading, failed, nothing to measure against) the ring is decoration
         *  and the button's label carries the name. */
        usedPercent != null ? (
          <span
            role="meter"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={usedPercent}
            aria-label={localize('com_ui_balance_used_label')}
            className="flex items-center justify-center"
          >
            <Gauge percent={usedPercent} indeterminate={false} tone={summary?.tone} />
          </span>
        ) : (
          <span aria-hidden="true" className="flex items-center justify-center">
            <Gauge percent={0} indeterminate />
          </span>
        )
      }
    >
      <div className="w-72 max-w-full">
        <BalanceSummary state={state} currency={currency} />
      </div>
    </UsagePopover>
  );
}

const TokenUsage = memo(function TokenUsage(props: TokenUsageProps) {
  const { data: startupConfig } = useGetStartupConfig();
  if (startupConfig == null) {
    return null;
  }
  return (
    <>
      <UsageController {...props} />
      {startupConfig.balance?.enabled === true && (
        <BalanceIndicator conversationId={props.conversation?.conversationId ?? ''} />
      )}
    </>
  );
});

export default TokenUsage;
