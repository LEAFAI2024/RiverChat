import { Button } from '@librechat/client';
import type { WhatsAppDailySummary } from 'librechat-data-provider';
import {
  useWhatsAppSummaries,
  useWhatsAppSummarySettings,
} from '~/data-provider/Leaf/whatsappSummary';
import useLocalize from '~/hooks/useLocalize';
import Status from './Status';

function SummaryCard({ summary }: { summary: WhatsAppDailySummary }) {
  const localize = useLocalize();
  return (
    <article className="border-border-light bg-surface-secondary space-y-2 rounded-lg border p-3">
      <h4 className="font-medium">{summary.date}</h4>
      {summary.state === 'stale' && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_whatsapp_summary_stale')}
        </p>
      )}
      {summary.text ? (
        <p className="text-sm whitespace-pre-wrap">{summary.text}</p>
      ) : (
        <p className="text-text-secondary text-sm">{localize('com_ui_whatsapp_summary_empty')}</p>
      )}
    </article>
  );
}

export default function DailySummary({ userId, accountId }: { userId: string; accountId: string }) {
  const localize = useLocalize();
  const settings = useWhatsAppSummarySettings(userId, accountId);
  const summaries = useWhatsAppSummaries(userId, accountId);
  const savedSummaries = summaries.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <section className="space-y-4 p-2" aria-label={localize('com_ui_whatsapp_daily_summary')}>
      <p className="text-text-secondary text-sm">
        {localize('com_ui_whatsapp_company_summary_policy')}
      </p>
      {settings.data && (
        <p className="text-text-secondary text-sm">
          {localize(
            settings.data.enabled
              ? 'com_ui_whatsapp_policy_enabled'
              : 'com_ui_whatsapp_policy_disabled',
          )}
        </p>
      )}
      {settings.data && (
        <p className="text-text-secondary text-sm">
          {localize('com_ui_whatsapp_daily_summary_schedule', {
            time: settings.data.time,
            timeZone: settings.data.timeZone,
          })}
        </p>
      )}
      <Status
        error={settings.error ?? summaries.error}
        loading={settings.isLoading || summaries.isLoading}
      />
      <p className="text-text-secondary text-sm">{localize('com_ui_whatsapp_summary_scope')}</p>
      {savedSummaries.length > 0 && (
        <div className="max-h-64 space-y-3 overflow-y-auto">
          {savedSummaries.map((item) => (
            <SummaryCard key={item.date} summary={item} />
          ))}
        </div>
      )}
      {summaries.hasNextPage && (
        <Button
          variant="outline"
          onClick={() => void summaries.fetchNextPage()}
          disabled={summaries.isFetchingNextPage}
        >
          {localize('com_ui_whatsapp_summary_more')}
        </Button>
      )}
    </section>
  );
}
