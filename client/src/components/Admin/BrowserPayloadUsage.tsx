import { useState } from 'react';
import { Button } from '@librechat/client';
import type { AdminUsageModelCallJob } from 'librechat-data-provider';
import type { AdminBrowserPayloadUsageSnapshot } from '~/data-provider/Admin';
import { useAdminBrowserPayloadUsage } from '~/data-provider/Admin';
import { formatDisplayDateTime } from '~/utils/date';
import { useLocalize } from '~/hooks';

const PAGE_SIZE = 25;
const outcomeLabels = {
  success: 'com_ui_browser_payload_success',
  failure: 'com_ui_browser_payload_failure',
  blocked: 'com_ui_browser_payload_blocked',
  unknown: 'com_ui_browser_payload_unknown',
} as const;

function formatCount(value: number | null | undefined) {
  return value == null ? '—' : new Intl.NumberFormat().format(value);
}

function totalLabel(metric: AdminBrowserPayloadUsageSnapshot['totals']['observationUtf8Bytes']) {
  if (metric.sum == null) return '—';
  return `${formatCount(metric.sum)} (${formatCount(metric.measuredEvents)})`;
}

function outcomeSummary(data: AdminBrowserPayloadUsageSnapshot) {
  const { success, failure, blocked, unknown } = data.totals;
  return [success, failure, blocked, unknown].map(formatCount).join(' / ');
}

function candidateSummary(data: AdminBrowserPayloadUsageSnapshot) {
  const retained = data.totals.retainedCount;
  const candidates = data.totals.candidateCount;
  if (retained.sum == null || candidates.sum == null) return '—';
  return `${formatCount(retained.sum)} (${formatCount(retained.measuredEvents)}) / ${formatCount(
    candidates.sum,
  )} (${formatCount(candidates.measuredEvents)})`;
}

function Summary({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="bg-surface-secondary rounded-lg p-4">
      <p className="text-text-secondary text-sm">{label}</p>
      <p className="mt-1 text-xl font-semibold">{value}</p>
    </div>
  );
}

export default function BrowserPayloadUsage({
  from,
  to,
  userId,
  jobs,
  onSelectJob,
}: {
  from: string;
  to: string;
  userId?: string;
  jobs: AdminUsageModelCallJob[];
  onSelectJob: (job: AdminUsageModelCallJob) => void;
}) {
  const localize = useLocalize();
  const [page, setPage] = useState(0);
  const query = { from, to, page, pageSize: PAGE_SIZE, ...(userId ? { userId } : {}) };
  const usage = useAdminBrowserPayloadUsage(query);
  const data = usage.data;

  return (
    <section
      aria-labelledby="browser-payload-usage-heading"
      className="space-y-4 rounded-xl border border-border-light p-5"
    >
      <header className="space-y-1">
        <h2 id="browser-payload-usage-heading" className="text-lg font-semibold">
          {localize('com_ui_browser_payload_title')}
        </h2>
        <p className="text-text-secondary text-sm">
          {localize('com_ui_browser_payload_description')}
        </p>
      </header>

      {usage.error && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-text-secondary text-sm">
            {localize('com_ui_browser_payload_unavailable')}
          </p>
          <Button type="button" variant="outline" onClick={() => void usage.refetch()}>
            {localize('com_ui_usage_retry')}
          </Button>
        </div>
      )}
      {usage.isLoading && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_browser_payload_loading')}
        </p>
      )}

      {data && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Summary
              label={localize('com_ui_browser_payload_events')}
              value={formatCount(data.totals.events)}
            />
            <Summary
              label={localize('com_ui_browser_payload_outcome_summary')}
              value={outcomeSummary(data)}
            />
            <Summary
              label={localize('com_ui_browser_payload_visible_bytes')}
              value={totalLabel(data.totals.rawVisibleTextUtf8Bytes)}
            />
            <Summary
              label={localize('com_ui_browser_payload_dom_bytes')}
              value={totalLabel(data.totals.rawDomHtmlUtf8Bytes)}
            />
            <Summary
              label={localize('com_ui_browser_payload_observation_bytes')}
              value={totalLabel(data.totals.observationUtf8Bytes)}
            />
            <Summary
              label={localize('com_ui_browser_payload_result_bytes')}
              value={totalLabel(data.totals.toolResultUtf8Bytes)}
            />
            <Summary
              label={localize('com_ui_browser_payload_elapsed_ms')}
              value={totalLabel(data.totals.elapsedMs)}
            />
            <Summary
              label={localize('com_ui_browser_payload_mcp_elapsed_ms')}
              value={totalLabel(data.totals.mcpCallElapsedMs)}
            />
            <Summary
              label={localize('com_ui_browser_payload_candidate_summary')}
              value={candidateSummary(data)}
            />
            <Summary
              label={localize('com_ui_browser_payload_token_summary')}
              value={totalLabel(data.totals.tokenCount)}
            />
            <Summary
              label={localize('com_ui_browser_payload_metadata_coverage')}
              value={`${formatCount(data.totals.metadataPresent)} / ${formatCount(data.totals.events)}`}
            />
            <Summary
              label={localize('com_ui_browser_payload_metadata_missing')}
              value={formatCount(data.totals.metadataMissing)}
            />
            <Summary
              label={localize('com_ui_browser_payload_metadata_invalid')}
              value={formatCount(data.totals.metadataInvalid)}
            />
          </div>

          <p role="note" className="text-text-secondary text-sm">
            {localize('com_ui_browser_payload_measurement_note')}
          </p>

          {data.events.length === 0 ? (
            <p className="text-text-secondary text-sm">
              {localize('com_ui_browser_payload_empty')}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1280px] text-left text-sm">
                <thead className="text-text-secondary border-b border-border-light">
                  <tr>
                    <th className="px-3 py-2 font-medium">
                      {localize('com_ui_browser_payload_time')}
                    </th>
                    <th className="px-3 py-2 font-medium">
                      {localize('com_ui_browser_payload_tool')}
                    </th>
                    <th className="px-3 py-2 font-medium">
                      {localize('com_ui_browser_payload_outcome')}
                    </th>
                    <th className="px-3 py-2 font-medium">
                      {localize('com_ui_browser_payload_visible_bytes')}
                    </th>
                    <th className="px-3 py-2 font-medium">
                      {localize('com_ui_browser_payload_dom_bytes')}
                    </th>
                    <th className="px-3 py-2 font-medium">
                      {localize('com_ui_browser_payload_observation_bytes')}
                    </th>
                    <th className="px-3 py-2 font-medium">
                      {localize('com_ui_browser_payload_result_bytes')}
                    </th>
                    <th className="px-3 py-2 font-medium">
                      {localize('com_ui_browser_payload_candidates')}
                    </th>
                    <th className="px-3 py-2 font-medium">
                      {localize('com_ui_browser_payload_elapsed_ms')}
                    </th>
                    <th className="px-3 py-2 font-medium">
                      {localize('com_ui_browser_payload_mcp_elapsed_ms')}
                    </th>
                    <th className="px-3 py-2 font-medium">
                      {localize('com_ui_browser_payload_tokens')}
                    </th>
                    <th className="px-3 py-2 font-medium">
                      {localize('com_ui_browser_payload_job')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.events.map((event) => {
                    const matchingJob = event.capabilityHubRunId
                      ? jobs.find(
                          (job) =>
                            !job.jobAttributionConflict &&
                            job.userId === event.userId &&
                            job.capabilityHubRunId === event.capabilityHubRunId,
                        )
                      : undefined;
                    return (
                      <tr
                        key={event.eventId}
                        className="border-b border-border-light last:border-0"
                      >
                        <td className="px-3 py-2 whitespace-nowrap">
                          {formatDisplayDateTime(new Date(event.recordedAt))}
                        </td>
                        <td className="px-3 py-2">
                          <span>{event.toolName}</span>
                          {event.variant && (
                            <span className="text-text-secondary block text-xs">
                              {event.variant}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2">{localize(outcomeLabels[event.outcome])}</td>
                        <td className="px-3 py-2 tabular-nums">
                          {formatCount(event.rawVisibleTextUtf8Bytes)}
                        </td>
                        <td className="px-3 py-2 tabular-nums">
                          {formatCount(event.rawDomHtmlUtf8Bytes)}
                        </td>
                        <td className="px-3 py-2 tabular-nums">
                          {formatCount(event.observationUtf8Bytes)}
                        </td>
                        <td className="px-3 py-2 tabular-nums">
                          {formatCount(event.toolResultUtf8Bytes)}
                        </td>
                        <td className="px-3 py-2 tabular-nums">
                          {event.candidateCount == null
                            ? '—'
                            : `${formatCount(event.retainedCount)} / ${formatCount(event.candidateCount)}`}
                        </td>
                        <td className="px-3 py-2 tabular-nums">{formatCount(event.elapsedMs)}</td>
                        <td className="px-3 py-2 tabular-nums">
                          {formatCount(event.mcpCallElapsedMs)}
                        </td>
                        <td className="px-3 py-2">
                          {event.tokenCountAccuracy === 'exact' ||
                          event.tokenCountAccuracy === 'estimated'
                            ? `${formatCount(event.tokenCount)} · ${localize(
                                event.tokenCountAccuracy === 'exact'
                                  ? 'com_ui_browser_payload_tokens_exact'
                                  : 'com_ui_browser_payload_tokens_estimated',
                              )}`
                            : localize('com_ui_browser_payload_tokens_unavailable')}
                        </td>
                        <td className="px-3 py-2">
                          {event.capabilityHubRunId ? (
                            <div className="flex flex-col items-start gap-1">
                              <code className="break-all">{event.capabilityHubRunId}</code>
                              {matchingJob && (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => onSelectJob(matchingJob)}
                                >
                                  {localize('com_ui_browser_payload_view_job')}
                                </Button>
                              )}
                            </div>
                          ) : (
                            <span className="text-text-secondary">
                              {localize('com_ui_browser_payload_job_unavailable')}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <nav
            aria-label={localize('com_ui_browser_payload_pages')}
            className="flex items-center justify-between"
          >
            <span className="text-text-secondary text-sm">
              {localize('com_ui_browser_payload_page', {
                0: page + 1,
                1: Math.max(1, Math.ceil(data.totals.events / PAGE_SIZE)),
              })}
            </span>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={page === 0 || usage.isFetching}
                onClick={() => setPage(Math.max(0, page - 1))}
              >
                {localize('com_ui_usage_previous')}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!data.hasMore || usage.isFetching}
                onClick={() => setPage(page + 1)}
              >
                {localize('com_ui_usage_next')}
              </Button>
            </div>
          </nav>
        </>
      )}
    </section>
  );
}
