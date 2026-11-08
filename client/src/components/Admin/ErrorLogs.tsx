import { useMemo, useState } from 'react';
import { isAxiosError } from 'axios';
import { Button, Input, Label } from '@librechat/client';
import type { FormEvent } from 'react';
import { useAdminErrorLogs } from '~/data-provider/Admin';
import { formatDisplayDateTime } from '~/utils/date';
import { useLocalize } from '~/hooks';

const PAGE_SIZE = 50;
const MAX_OFFSET = 1000;

function utcDay(date: Date) {
  return date.toISOString().slice(0, 10);
}

function initialRange() {
  const to = new Date();
  const from = new Date(to.getTime() - 6 * 24 * 60 * 60 * 1000);
  return { from: utcDay(from), to: utcDay(to), source: '' };
}

function errorMessage(error: Error, localize: ReturnType<typeof useLocalize>) {
  if (isAxiosError<{ code?: string }>(error) && error.response?.status === 403) {
    return localize('com_ui_error_logs_forbidden');
  }
  if (isAxiosError<{ code?: string }>(error) && error.response?.status === 400) {
    return localize('com_ui_error_logs_invalid_range');
  }
  return localize('com_ui_error_logs_unavailable');
}

export default function AdminErrorLogs() {
  const localize = useLocalize();
  const [range, setRange] = useState(initialRange);
  const [filter, setFilter] = useState(range);
  const [offset, setOffset] = useState(0);
  const query = useMemo(
    () => ({
      ...filter,
      source: filter.source.trim() || undefined,
      limit: PAGE_SIZE,
      offset,
    }),
    [filter, offset],
  );
  const logs = useAdminErrorLogs(query);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setOffset(0);
    setFilter(range);
  }

  return (
    <main className="mx-auto flex h-full w-full max-w-6xl flex-col gap-6 overflow-y-auto px-4 py-6 md:px-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{localize('com_ui_error_logs_title')}</h1>
        <p className="text-text-secondary text-sm">{localize('com_ui_error_logs_description')}</p>
      </header>

      <form className="flex flex-wrap items-end gap-4" onSubmit={submit}>
        <div className="flex flex-col gap-1">
          <Label htmlFor="error-logs-from">{localize('com_ui_error_logs_from')}</Label>
          <Input
            id="error-logs-from"
            type="date"
            required
            value={range.from}
            max={range.to}
            onChange={(event) => setRange({ ...range, from: event.target.value })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="error-logs-to">{localize('com_ui_error_logs_to')}</Label>
          <Input
            id="error-logs-to"
            type="date"
            required
            value={range.to}
            min={range.from}
            onChange={(event) => setRange({ ...range, to: event.target.value })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="error-logs-source">{localize('com_ui_error_logs_source')}</Label>
          <Input
            id="error-logs-source"
            value={range.source}
            maxLength={40}
            onChange={(event) => setRange({ ...range, source: event.target.value })}
          />
        </div>
        <Button type="submit">{localize('com_ui_error_logs_apply')}</Button>
      </form>

      {logs.isLoading && <p role="status">{localize('com_ui_error_logs_loading')}</p>}
      {logs.error && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p>{errorMessage(logs.error, localize)}</p>
          <Button type="button" variant="outline" onClick={() => void logs.refetch()}>
            {localize('com_ui_error_logs_retry')}
          </Button>
        </div>
      )}
      {logs.data && (
        <section aria-labelledby="error-logs-results-heading" className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 id="error-logs-results-heading" className="font-medium">
              {localize('com_ui_error_logs_results', { 0: logs.data.total })}
            </h2>
            <p className="text-text-secondary text-sm">
              {localize('com_ui_error_logs_retention', { 0: logs.data.retentionDays })}
            </p>
          </div>
          {logs.data.total > MAX_OFFSET + PAGE_SIZE && (
            <p role="note" className="text-text-secondary text-sm">
              {localize('com_ui_error_logs_page_limit', { 0: MAX_OFFSET + PAGE_SIZE })}
            </p>
          )}
          {logs.data.records.length === 0 ? (
            <p role="status" className="border-border-light border-t py-4">
              {localize('com_ui_error_logs_empty')}
            </p>
          ) : (
            <div className="border-border-light overflow-x-auto border-y">
              <table className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">{localize('com_ui_error_logs_title')}</caption>
                <thead>
                  <tr className="border-border-light text-text-secondary border-b">
                    <th scope="col" className="px-3 py-2 font-medium">
                      {localize('com_ui_error_logs_timestamp')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {localize('com_ui_error_logs_source')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {localize('com_ui_error_logs_error')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {localize('com_ui_error_logs_code')}
                    </th>
                    <th scope="col" className="px-3 py-2 font-medium">
                      {localize('com_ui_error_logs_request_id')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {logs.data.records.map((record) => (
                    <tr
                      key={`${record.timestamp}-${record.requestId ?? record.errorName}`}
                      className="border-border-light border-b last:border-0"
                    >
                      <td className="px-3 py-2 whitespace-nowrap">
                        <time dateTime={record.timestamp}>
                          {formatDisplayDateTime(new Date(record.timestamp))}
                        </time>
                      </td>
                      <td className="px-3 py-2">{record.source}</td>
                      <td className="px-3 py-2">{record.errorName}</td>
                      <td className="px-3 py-2">{record.errorCode ?? '—'}</td>
                      <td className="px-3 py-2 font-mono text-xs">{record.requestId ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <nav aria-label={localize('com_ui_error_logs_pagination')} className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={offset === 0 || logs.isFetching}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
            >
              {localize('com_ui_error_logs_previous')}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={
                offset + PAGE_SIZE >= logs.data.total || offset >= MAX_OFFSET || logs.isFetching
              }
              onClick={() => setOffset(offset + PAGE_SIZE)}
            >
              {localize('com_ui_error_logs_next')}
            </Button>
          </nav>
        </section>
      )}
    </main>
  );
}
