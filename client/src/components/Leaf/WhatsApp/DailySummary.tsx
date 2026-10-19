import { useEffect, useId, useState } from 'react';
import { Button, Input, Label, Switch } from '@librechat/client';
import type { WhatsAppDailySummary, WhatsAppSummaryGeneration } from 'librechat-data-provider';
import {
  useWhatsAppSummaries,
  useWhatsAppSummarySettings,
} from '~/data-provider/Leaf/whatsappSummary';
import useLocalize from '~/hooks/useLocalize';
import Status from './Status';

function dateInTimeZone(timeZone: string): string | undefined {
  try {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const year = parts.find((part) => part.type === 'year')?.value;
    const month = parts.find((part) => part.type === 'month')?.value;
    const day = parts.find((part) => part.type === 'day')?.value;
    if (!year || !month || !day) return undefined;
    return `${year}-${month}-${day}`;
  } catch {
    return undefined;
  }
}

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
        <p className="whitespace-pre-wrap text-sm">{summary.text}</p>
      ) : (
        <p className="text-text-secondary text-sm">{localize('com_ui_whatsapp_summary_empty')}</p>
      )}
    </article>
  );
}

export default function DailySummary({ userId, accountId }: { userId: string; accountId: string }) {
  const localize = useLocalize();
  const id = useId();
  const settings = useWhatsAppSummarySettings(userId, accountId);
  const summaries = useWhatsAppSummaries(userId, accountId);
  const [enabled, setEnabled] = useState(false);
  const [selectedDate, setSelectedDate] = useState('');
  const [generation, setGeneration] = useState<WhatsAppSummaryGeneration>();
  const today = settings.data ? dateInTimeZone(settings.data.timeZone) : undefined;
  const date = selectedDate || today || '';
  const savedForDate = summaries.data?.pages
    .flatMap((page) => page.items)
    .find((item) => item.date === date);
  const generatedForDate =
    generation && generation.outcome !== 'empty' && generation.summary.date === date
      ? generation.summary
      : undefined;
  const visibleSummary = generatedForDate ?? savedForDate;
  const emptyForDate = generation?.outcome === 'empty' && generation.date === date;

  useEffect(() => {
    if (settings.data) setEnabled(settings.data.enabled);
  }, [settings.data]);

  const changeEnabled = (nextEnabled: boolean) => {
    const current = settings.data;
    if (!current) return;
    setEnabled(nextEnabled);
    settings.save.reset();
    settings.save.mutate(
      { enabled: nextEnabled, expectedRevision: current.revision },
      {
        onSuccess: (result) => setEnabled(result.enabled),
        onError: () => setEnabled(current.enabled),
      },
    );
  };

  return (
    <section className="space-y-4 p-2" aria-label={localize('com_ui_whatsapp_daily_summary')}>
      <p className="text-text-secondary text-sm">
        {localize('com_ui_whatsapp_summary_contact_scope')}
      </p>
      <div className="flex max-w-xl items-center justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor={`${id}-enabled`}>
            {localize('com_ui_whatsapp_daily_summary_enable')}
          </Label>
          {settings.data && (
            <p className="text-text-secondary text-sm">
              {localize('com_ui_whatsapp_daily_summary_schedule', {
                time: settings.data.time,
                timeZone: settings.data.timeZone,
              })}
            </p>
          )}
        </div>
        <Switch
          id={`${id}-enabled`}
          aria-label={localize('com_ui_whatsapp_daily_summary_enable')}
          checked={enabled}
          disabled={!settings.data || settings.isLoading || settings.save.isLoading}
          onCheckedChange={changeEnabled}
        />
      </div>
      {settings.data?.lastError && (
        <p role="alert" className="text-text-secondary break-words text-sm">
          {settings.data.lastError}
        </p>
      )}
      <Status
        error={settings.error ?? summaries.error}
        loading={settings.isLoading || summaries.isLoading}
      />
      <Status error={settings.save.error} loading={settings.save.isLoading} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full space-y-2 sm:w-48">
          <Label htmlFor={`${id}-date`}>{localize('com_ui_whatsapp_summary_date')}</Label>
          <Input
            id={`${id}-date`}
            type="date"
            value={date}
            disabled={!today}
            onChange={(event) => {
              setSelectedDate(event.target.value);
              setGeneration(undefined);
            }}
          />
        </div>
        <Button
          onClick={() => {
            setGeneration(undefined);
            summaries.generate.mutate(date, { onSuccess: setGeneration });
          }}
          disabled={!date || !today || summaries.generate.isLoading}
        >
          {localize('com_ui_whatsapp_generate_summary')}
        </Button>
      </div>
      <p className="text-text-secondary text-sm">{localize('com_ui_whatsapp_summary_scope')}</p>
      <Status error={summaries.generate.error} loading={summaries.generate.isLoading} />
      {emptyForDate && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_whatsapp_summary_empty')}
        </p>
      )}
      {visibleSummary && <SummaryCard summary={visibleSummary} />}
      {summaries.data?.pages.flatMap((page) => page.items).filter((item) => item.date !== date)
        .length ? (
        <div className="max-h-64 space-y-3 overflow-y-auto">
          {summaries.data.pages
            .flatMap((page) => page.items)
            .filter((item) => item.date !== date)
            .map((item) => (
              <SummaryCard key={item.date} summary={item} />
            ))}
        </div>
      ) : null}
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
