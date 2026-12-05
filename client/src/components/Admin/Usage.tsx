import { useEffect, useMemo, useRef, useState } from 'react';
import { isAxiosError } from 'axios';
import { Button, Input, Label } from '@librechat/client';
import { classifyUsageWorkload, USAGE_WORKLOAD_CATEGORIES } from 'librechat-data-provider';
import type {
  AdminUsageFilters,
  AdminUsageDay,
  AdminUsageModelCall,
  AdminUsageModelCallJob,
  AdminUsageQuery,
  AdminUsageSnapshot,
  AdminUsageSourceBreakdown,
  AdminUsageToolCall,
  UsageWorkloadAttribution,
} from 'librechat-data-provider';
import type { UsageDisplayCurrency } from 'librechat-data-provider';
import type { FormEvent, KeyboardEvent } from 'react';
import { useAdminUsage, useAdminUsageProjects, useUsageFxRates } from '~/data-provider/Admin';
import BrowserPayloadUsage from './BrowserPayloadUsage';
import { formatDisplayDateTime } from '~/utils/date';
import { useLocalize } from '~/hooks';

const PAGE_SIZE = 25;
const USAGE_CURRENCIES: UsageDisplayCurrency[] = ['USD', 'MYR', 'SGD', 'TWD'];
const WORKLOAD_TABLE_CATEGORIES: UsageWorkloadAttribution[] = [...USAGE_WORKLOAD_CATEGORIES];

function preferredUsageCurrency(): UsageDisplayCurrency {
  if (typeof window === 'undefined') return 'MYR';
  try {
    const saved = window.localStorage.getItem('admin-usage-currency');
    if (USAGE_CURRENCIES.includes(saved as UsageDisplayCurrency)) {
      return saved as UsageDisplayCurrency;
    }
  } catch {
    // Use the default currency when browser storage is unavailable.
  }
  return 'MYR';
}

interface WorkloadCost {
  estimatedCostUsd: number | null;
  partialEstimatedCostUsd: number;
  modelCalls: number;
  operationCount: number;
  taskRounds: number;
  taskRoundEstimatedCostUsd: number;
  taskRoundUnpricedCalls: number;
  taskRoundInputTokens: number;
  taskRoundOutputTokens: number;
  transactionRows: number;
  unpricedRows: number;
  transactionRowsWithoutCallId: number;
  transactionRowsWithoutOperationId: number;
  inputTokens: number;
  outputTokens: number;
}

function aggregateWorkloadCosts(
  rows: AdminUsageSourceBreakdown[],
  rounds: AdminUsageSnapshot['breakdowns']['workloadRounds'],
) {
  const categories: UsageWorkloadAttribution[] = [...USAGE_WORKLOAD_CATEGORIES];
  const totals = new Map<UsageWorkloadAttribution, WorkloadCost>();
  for (const category of categories) {
    totals.set(category, {
      estimatedCostUsd: 0,
      partialEstimatedCostUsd: 0,
      modelCalls: 0,
      operationCount: 0,
      taskRounds: 0,
      taskRoundEstimatedCostUsd: 0,
      taskRoundUnpricedCalls: 0,
      taskRoundInputTokens: 0,
      taskRoundOutputTokens: 0,
      transactionRows: 0,
      unpricedRows: 0,
      transactionRowsWithoutCallId: 0,
      transactionRowsWithoutOperationId: 0,
      inputTokens: 0,
      outputTokens: 0,
    });
  }

  for (const row of rows) {
    const total = totals.get(classifyUsageWorkload(row.moduleCode, row.actionCode));
    if (!total) continue;
    if (row.estimatedCostUsd == null) total.estimatedCostUsd = null;
    else if (total.estimatedCostUsd != null) total.estimatedCostUsd += row.estimatedCostUsd;
    total.partialEstimatedCostUsd += row.partialEstimatedCostUsd;
    total.modelCalls += row.modelCalls;
    total.operationCount += row.operationCount;
    total.transactionRows += row.transactionRows;
    total.unpricedRows += row.unpricedRows;
    total.transactionRowsWithoutCallId += row.transactionRowsWithoutCallId;
    total.transactionRowsWithoutOperationId += row.transactionRowsWithoutOperationId;
    total.inputTokens += row.inputTokens;
    total.outputTokens += row.outputTokens;
  }
  for (const round of rounds) {
    const total = totals.get(round.workType as UsageWorkloadAttribution);
    if (!total) continue;
    total.taskRounds += round.taskRounds;
    total.taskRoundEstimatedCostUsd += round.partialEstimatedCostUsd;
    total.taskRoundUnpricedCalls += round.unpricedModelCalls;
    total.taskRoundInputTokens += round.inputTokens;
    total.taskRoundOutputTokens += round.outputTokens;
  }
  return totals;
}

function utcDay(date: Date) {
  return date.toISOString().slice(0, 10);
}

function initialRange() {
  return rangeForUtcDays(30);
}

function rangeForUtcDays(dayCount: number) {
  const to = utcDay(new Date());
  const from = new Date(`${to}T00:00:00.000Z`);
  from.setUTCDate(from.getUTCDate() - dayCount + 1);
  return { from: utcDay(from), to };
}

function matchesRange(
  left: Pick<AdminUsageQuery, 'from' | 'to'>,
  right: Pick<AdminUsageQuery, 'from' | 'to'>,
) {
  return left.from === right.from && left.to === right.to;
}

function formatUsd(
  value: number | null,
  unknownLabel: string,
  currency: UsageDisplayCurrency,
  rate: number,
) {
  if (value == null) return unknownLabel;
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency,
    minimumFractionDigits: currency === 'USD' ? 3 : 2,
    maximumFractionDigits: currency === 'USD' ? 3 : 2,
  }).format(value * rate);
}

function formatAggregateUsd(
  value: number | null,
  partialValue: number,
  localize: ReturnType<typeof useLocalize>,
  formatCost: (value: number | null, unknownLabel: string) => string,
) {
  const unknown = localize('com_ui_usage_unknown');
  if (value !== null) return formatCost(value, unknown);
  if (partialValue > 0) {
    return localize('com_ui_usage_partial', { 0: formatCost(partialValue, unknown) });
  }
  return unknown;
}

function modelCallUnpricedReason(
  call: AdminUsageModelCall,
  localize: ReturnType<typeof useLocalize>,
) {
  if (call.attributionConflict) {
    return localize('com_ui_usage_cost_reason_attribution_conflict');
  }
  if (call.jobAttributionConflict) {
    return localize('com_ui_usage_cost_reason_task_link_conflict');
  }
  if ((call.unpricedRows ?? 0) > 0) {
    return localize('com_ui_usage_cost_reason_unpriced_rows');
  }
  return localize('com_ui_usage_cost_reason_unpriced');
}

function errorMessage(error: Error, localize: ReturnType<typeof useLocalize>) {
  if (isAxiosError(error) && error.response?.status === 403) {
    return localize('com_ui_usage_forbidden');
  }
  if (isAxiosError(error) && error.response?.status === 400) {
    return localize('com_ui_usage_invalid_range');
  }
  return localize('com_ui_usage_unavailable');
}

function SummaryCard({
  label,
  value,
  detail,
}: {
  label: string;
  value: string | number;
  detail?: string;
}) {
  return (
    <div className="border-border-light rounded-lg border p-4">
      <p className="text-text-secondary text-sm">{label}</p>
      <p className="mt-1 text-xl font-semibold">{value}</p>
      {detail && <p className="text-text-secondary mt-1 text-xs">{detail}</p>}
    </div>
  );
}

function SourceCostChart({
  rows,
  localize,
  formatCost,
}: {
  rows: Array<{
    moduleCode: string;
    actionCode: string;
    estimatedCostUsd: number | null;
    partialEstimatedCostUsd: number;
    modelCalls: number;
    transactionRows: number;
    unpricedRows: number;
  }>;
  localize: ReturnType<typeof useLocalize>;
  formatCost: (value: number | null, unknownLabel: string) => string;
}) {
  const chartRows = rows
    .map((row) => ({
      ...row,
      label: `${row.moduleCode} · ${row.actionCode}`,
      knownCost: row.estimatedCostUsd ?? row.partialEstimatedCostUsd,
    }))
    .filter((row) => row.transactionRows > 0 || row.modelCalls > 0)
    .sort((a, b) => b.knownCost - a.knownCost)
    .slice(0, 10);
  const maxCost = Math.max(0, ...chartRows.map((row) => row.knownCost));

  return (
    <section aria-labelledby="usage-source-chart-heading" className="space-y-3">
      <h2 id="usage-source-chart-heading" className="font-medium">
        {localize('com_ui_usage_source_chart_title')}
      </h2>
      <p className="text-text-secondary text-sm">{localize('com_ui_usage_source_chart_note')}</p>
      {chartRows.length === 0 ? (
        <p role="status" className="border-border-light border-t py-4">
          {localize('com_ui_usage_no_recorded_usage')}
        </p>
      ) : (
        <ol className="space-y-3">
          {chartRows.map((row) => (
            <li
              key={`${row.moduleCode}|${row.actionCode}`}
              className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[minmax(10rem,1fr)_minmax(8rem,2fr)_auto]"
            >
              <span className="truncate font-mono text-xs" title={row.label}>
                {row.label}
              </span>
              <div
                aria-hidden="true"
                className="bg-surface-secondary h-3 overflow-hidden rounded-full"
              >
                <div
                  className="bg-text-primary h-full rounded-full"
                  style={{
                    width: `${maxCost === 0 ? 0 : (row.knownCost / maxCost) * 100}%`,
                  }}
                />
              </div>
              <span className="text-sm tabular-nums sm:text-right">
                {row.estimatedCostUsd == null
                  ? `${localize('com_ui_usage_known_partial')}: ${formatCost(
                      row.knownCost,
                      localize('com_ui_usage_unknown'),
                    )}`
                  : formatCost(row.estimatedCostUsd, localize('com_ui_usage_unknown'))}
                <span className="text-text-secondary ml-2 text-xs">
                  {localize('com_ui_usage_model_calls')}: {row.modelCalls}
                  {row.unpricedRows > 0 &&
                    ` · ${localize('com_ui_usage_unpriced_rows')}: ${row.unpricedRows}`}
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function DailyCostChart({
  days,
  from,
  to,
  localize,
  formatCost,
}: {
  days: AdminUsageDay[];
  from: string;
  to: string;
  localize: ReturnType<typeof useLocalize>;
  formatCost: (value: number | null, unknownLabel: string) => string;
}) {
  const valuesByDate = new Map(days.map((day) => [day.date, day]));
  const dates: string[] = [];
  const cursor = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  for (let guard = 0; cursor <= end && guard < 367; guard += 1) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  const width = 900;
  const height = 220;
  const padding = { top: 18, right: 18, bottom: 34, left: 72 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const knownValues = dates.flatMap((date) => {
    const day = valuesByDate.get(date);
    const value = day?.estimatedCostUsd ?? (day?.partialEstimatedCostUsd || 0);
    return value == null ? [] : [value];
  });
  const max = Math.max(0, ...knownValues);
  const scaleMax = max || 1;
  const y = (value: number) => padding.top + (1 - value / scaleMax) * plotHeight;
  const slotWidth = plotWidth / Math.max(1, dates.length);
  const barWidth = Math.min(48, Math.max(2, slotWidth - 4));
  const bars = dates.map((date, index) => {
    const day = valuesByDate.get(date);
    const value = day?.estimatedCostUsd ?? (day?.partialEstimatedCostUsd || 0);
    const barHeight = value > 0 ? Math.max(1, (value / scaleMax) * plotHeight) : 0;
    return {
      date,
      value,
      partial: day?.estimatedCostUsd == null && (day?.partialEstimatedCostUsd ?? 0) > 0,
      x: padding.left + index * slotWidth + (slotWidth - barWidth) / 2,
      y: padding.top + plotHeight - barHeight,
      height: barHeight,
    };
  });
  const gridValues = [0, scaleMax / 2, scaleMax];
  const labelCount = Math.min(dates.length, Math.max(1, Math.floor(plotWidth / 100)));
  const labelIndexes =
    labelCount <= 1
      ? [0]
      : Array.from({ length: labelCount }, (_, index) =>
          Math.round((index * (dates.length - 1)) / (labelCount - 1)),
        );

  return (
    <div
      role="region"
      tabIndex={0}
      aria-label={localize('com_ui_usage_daily_cost_chart')}
      className="border-border-light min-w-0 rounded-md border"
    >
      <svg
        role="img"
        aria-label={localize('com_ui_usage_daily_cost_chart')}
        viewBox={`0 0 ${width} ${height}`}
        className="block h-56 w-full"
      >
        {gridValues.map((value, index) => {
          const lineY = y(value);
          return (
            <g key={`${value}-${index}`}>
              <line
                x1={padding.left}
                x2={width - padding.right}
                y1={lineY}
                y2={lineY}
                stroke="currentColor"
                strokeOpacity="0.15"
              />
              <text
                x={padding.left - 8}
                y={lineY + 4}
                textAnchor="end"
                fontSize="11"
                fill="currentColor"
              >
                {formatCost(value, localize('com_ui_usage_unknown'))}
              </text>
            </g>
          );
        })}
        {bars.map((bar) => (
          <g key={bar.date}>
            <rect
              x={bar.x}
              y={bar.y}
              width={barWidth}
              height={bar.height}
              rx="3"
              fill="currentColor"
              fillOpacity={bar.partial ? 0.45 : 0.8}
            >
              <title>
                {bar.date}: {formatCost(bar.value, localize('com_ui_usage_unknown'))}
                {bar.partial
                  ? ` · ${localize('com_ui_usage_partial', {
                      0: formatCost(bar.value, localize('com_ui_usage_unknown')),
                    })}`
                  : ''}
              </title>
            </rect>
            {dates.length <= 14 && (
              <text
                x={bar.x + barWidth / 2}
                y={Math.max(padding.top + 12, bar.y - 5)}
                textAnchor="middle"
                fontSize="10"
                fill="currentColor"
              >
                {formatCost(bar.value, localize('com_ui_usage_unknown'))}
                {bar.partial ? '*' : ''}
              </text>
            )}
          </g>
        ))}
        {labelIndexes.map((index) => {
          const date = dates[index];
          if (!date) return null;
          let textAnchor: 'start' | 'end' | 'middle' = 'middle';
          if (index === 0) textAnchor = 'start';
          else if (index === dates.length - 1) textAnchor = 'end';
          return (
            <text
              key={date}
              x={padding.left + index * slotWidth + slotWidth / 2}
              y={height - 10}
              textAnchor={textAnchor}
              fontSize="11"
              fill="currentColor"
            >
              {date}
            </text>
          );
        })}
      </svg>
    </div>
  );
}

function compactFilters(filters: AdminUsageFilters): AdminUsageFilters {
  return Object.fromEntries(
    Object.entries(filters).filter(([, value]) => typeof value === 'string' && value.length > 0),
  ) as AdminUsageFilters;
}

function usageSourceDisplay(
  value: string | null | undefined,
  localize: ReturnType<typeof useLocalize>,
): string {
  return value == null ||
    value === '' ||
    value === 'unclassified' ||
    value === 'legacy_usage' ||
    value === 'source_not_persisted'
    ? localize('com_ui_usage_workload_source_not_recorded')
    : value;
}

function JobRow({
  job,
  selected,
  localize,
  formatCost,
  onSelect,
}: {
  job: AdminUsageModelCallJob;
  selected: boolean;
  localize: ReturnType<typeof useLocalize>;
  formatCost: (value: number | null, unknownLabel: string) => string;
  onSelect: () => void;
}) {
  return (
    <tr className="border-border-light border-b last:border-0">
      <td className="px-3 py-2 font-mono text-xs">
        <span>
          {job.jobAttributionConflict
            ? localize('com_ui_usage_job_id_conflict')
            : (job.capabilityHubRunId ?? localize('com_ui_usage_task_run_not_linked'))}
        </span>
        {job.conversationId && (
          <span className="text-text-secondary block font-sans">
            {localize('com_ui_usage_conversation_id')}: {job.conversationId}
          </span>
        )}
      </td>
      <td className="px-3 py-2 text-right">{job.modelCallCount}</td>
      <td className="px-3 py-2 text-right">
        {formatCost(job.estimatedCostUsd, localize('com_ui_usage_unknown'))}
        {job.unpricedCalls > 0 && (
          <span className="text-text-secondary block text-xs">
            {localize('com_ui_usage_partial', {
              0: formatCost(job.partialEstimatedCostUsd, localize('com_ui_usage_unknown')),
            })}
          </span>
        )}
      </td>
      <td className="px-3 py-2 text-right">{job.unpricedCalls}</td>
      <td className="px-3 py-2 whitespace-nowrap">
        {formatDisplayDateTime(new Date(job.latestCallAt))}
      </td>
      <td className="px-3 py-2 text-right">
        <Button
          type="button"
          variant={selected ? 'default' : 'outline'}
          size="sm"
          onClick={onSelect}
        >
          {localize(selected ? 'com_ui_usage_viewing_calls' : 'com_ui_usage_view_calls')}
        </Button>
      </td>
    </tr>
  );
}

function CallRows({
  calls,
  localize,
  formatCost,
  sourceFiltered = false,
}: {
  calls: AdminUsageModelCall[];
  localize: ReturnType<typeof useLocalize>;
  formatCost: (value: number | null, unknownLabel: string) => string;
  sourceFiltered?: boolean;
}) {
  if (calls.length === 0) {
    return (
      <p role="status" className="border-border-light border-t py-4">
        {localize(sourceFiltered ? 'com_ui_usage_source_no_calls' : 'com_ui_usage_no_calls')}
      </p>
    );
  }
  return (
    <div className="border-border-light overflow-x-auto border-y">
      <table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">
          {localize(
            sourceFiltered ? 'com_ui_usage_source_calls_title' : 'com_ui_usage_calls_title',
          )}
        </caption>
        <thead>
          <tr className="border-border-light text-text-secondary border-b">
            <th scope="col" className="px-3 py-2 font-medium">
              {localize('com_ui_usage_time')}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {localize('com_ui_usage_model')}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {localize('com_ui_usage_provider')}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {localize('com_ui_usage_type')}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {localize('com_ui_usage_module')}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {localize('com_ui_usage_source_action')}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {localize('com_ui_usage_tokens')}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {localize('com_ui_usage_cost')}
            </th>
          </tr>
        </thead>
        <tbody>
          {calls.map((call) => (
            <tr
              key={`${call.tenantId ?? 'legacy'}-${call.tenantIdMissing}-${call.userId ?? 'unknown'}-${call.modelCallRunId}-${call.modelCallSeq}`}
              className="border-border-light border-b last:border-0"
            >
              <td className="px-3 py-2 whitespace-nowrap">
                {formatDisplayDateTime(new Date(call.createdAt))}
              </td>
              <td className="px-3 py-2">{call.model ?? '—'}</td>
              <td className="px-3 py-2">{call.provider ?? '—'}</td>
              <td className="px-3 py-2">{call.usageType ?? '—'}</td>
              <td className="px-3 py-2 font-mono text-xs">
                {usageSourceDisplay(call.moduleCode, localize)}
              </td>
              <td className="px-3 py-2 font-mono text-xs">
                {usageSourceDisplay(call.actionCode, localize)}
              </td>
              <td className="px-3 py-2 text-right whitespace-nowrap">
                {call.inputTokens.toLocaleString()} / {call.outputTokens.toLocaleString()}
              </td>
              <td className="px-3 py-2 text-right whitespace-nowrap">
                {formatCost(call.estimatedCostUsd, localize('com_ui_usage_unknown'))}
                {call.costBasis === 'configured_rate_estimate' && (
                  <span className="text-text-secondary block text-xs">
                    {localize('com_ui_usage_configured_rate')}
                  </span>
                )}
                {call.estimatedCostUsd == null && (
                  <span className="text-text-secondary block text-xs">
                    {modelCallUnpricedReason(call, localize)}
                    {(call.unpricedRows ?? 0) > 0 &&
                      ` · ${localize('com_ui_usage_unpriced_rows')}: ${call.unpricedRows}`}
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function formatToolDuration(durationMs: number | null, unknownLabel: string) {
  if (durationMs == null) return unknownLabel;
  return durationMs < 1000 ? `${Math.round(durationMs)} ms` : `${(durationMs / 1000).toFixed(2)} s`;
}

function ToolCallRows({
  calls,
  localize,
  sourceFiltered = false,
}: {
  calls: AdminUsageToolCall[];
  localize: ReturnType<typeof useLocalize>;
  sourceFiltered?: boolean;
}) {
  if (calls.length === 0) {
    return (
      <p role="status" className="border-border-light border-t py-4">
        {localize(
          sourceFiltered ? 'com_ui_usage_source_no_tool_actions' : 'com_ui_usage_no_tool_actions',
        )}
      </p>
    );
  }
  return (
    <div className="border-border-light overflow-x-auto border-y">
      <table className="w-full border-collapse text-left text-sm">
        <caption className="sr-only">
          {localize(
            sourceFiltered
              ? 'com_ui_usage_source_tool_actions_title'
              : 'com_ui_usage_tool_actions_title',
          )}
        </caption>
        <thead>
          <tr className="border-border-light text-text-secondary border-b">
            <th scope="col" className="px-3 py-2 font-medium">
              {localize('com_ui_usage_time')}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {localize('com_ui_usage_tool')}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {localize('com_ui_usage_tool_server')}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {localize('com_ui_usage_tool_status')}
            </th>
            <th scope="col" className="px-3 py-2 text-right font-medium">
              {localize('com_ui_usage_tool_duration')}
            </th>
          </tr>
        </thead>
        <tbody>
          {calls.map((call) => (
            <tr
              key={`${call.messageId}:${call.toolCallId}`}
              className="border-border-light border-b last:border-0"
            >
              <td className="px-3 py-2 whitespace-nowrap">
                {formatDisplayDateTime(new Date(call.createdAt))}
              </td>
              <td className="px-3 py-2">{call.name ?? localize('com_ui_usage_unknown')}</td>
              <td className="px-3 py-2">{call.mcpServerName ?? '—'}</td>
              <td className="px-3 py-2">{localize(`com_ui_usage_tool_status_${call.status}`)}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap">
                {formatToolDuration(call.durationMs, localize('com_ui_usage_unknown'))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AdminUsage() {
  const localize = useLocalize();
  const [selectedCurrency, setSelectedCurrency] = useState(preferredUsageCurrency);
  const fxRates = useUsageFxRates();
  const displayCurrency: UsageDisplayCurrency =
    selectedCurrency === 'USD' || fxRates.data == null || fxRates.isError
      ? 'USD'
      : selectedCurrency;
  const conversionRate =
    selectedCurrency === 'USD' ? 1 : (fxRates.data?.rates[selectedCurrency] ?? 1);
  const formatCost = (value: number | null, unknownLabel: string) =>
    formatUsd(value, unknownLabel, displayCurrency, conversionRate);
  let fxStatus = localize('com_ui_usage_fx_usd');
  if (selectedCurrency !== displayCurrency) {
    fxStatus = fxRates.isLoading
      ? localize('com_ui_usage_fx_loading')
      : localize('com_ui_usage_fx_unavailable');
  } else if (displayCurrency !== 'USD') {
    fxStatus = localize('com_ui_usage_fx_note', {
      currency: displayCurrency,
      date: fxRates.data?.date ?? '—',
    });
  }
  const [range, setRange] = useState(initialRange);
  const [filter, setFilter] = useState(range);
  const [draftFilters, setDraftFilters] = useState<Required<AdminUsageFilters>>({
    userId: '',
    model: '',
    groupId: '',
    capabilityId: '',
  });
  const [appliedFilters, setAppliedFilters] = useState<AdminUsageFilters>({});
  const [selectedJob, setSelectedJob] = useState<AdminUsageModelCallJob>();
  const [selectedSource, setSelectedSource] =
    useState<Pick<AdminUsageSourceBreakdown, 'moduleCode' | 'actionCode'>>();
  const [activeTab, setActiveTab] = useState<'overview' | 'workloads' | 'browser'>('workloads');
  const overviewTabRef = useRef<HTMLButtonElement>(null);
  const workloadsTabRef = useRef<HTMLButtonElement>(null);
  const browserTabRef = useRef<HTMLButtonElement>(null);
  const [modelCallPage, setModelCallPage] = useState(0);
  const [jobPage, setJobPage] = useState(0);
  const baseQuery = useMemo<AdminUsageQuery>(
    () => ({
      ...filter,
      ...compactFilters(appliedFilters),
      modelCallPageSize: PAGE_SIZE,
    }),
    [appliedFilters, filter],
  );
  const detailQuery = useMemo<AdminUsageQuery | undefined>(() => {
    if (selectedJob) {
      return {
        ...filter,
        ...compactFilters(appliedFilters),
        usageTenantId: selectedJob.tenantId ?? undefined,
        usageTenantUnscoped: selectedJob.tenantIdMissing,
        usageTenantExplicitNull: selectedJob.tenantId == null && !selectedJob.tenantIdMissing,
        usageUserId: selectedJob.userId ?? undefined,
        usageUserUnassigned: selectedJob.userId == null,
        ...(selectedJob.jobAttributionConflict
          ? {}
          : {
              capabilityHubRunId: selectedJob.capabilityHubRunId ?? undefined,
            }),
        unattributedJob: selectedJob.jobAttributionConflict,
        view: 'model_calls',
        modelCallPage,
        modelCallPageSize: PAGE_SIZE,
      };
    }
    if (selectedSource) {
      return {
        ...filter,
        ...compactFilters(appliedFilters),
        sourceModuleCode: selectedSource.moduleCode,
        sourceActionCode: selectedSource.actionCode,
        view: 'model_calls',
        modelCallPage,
        modelCallPageSize: PAGE_SIZE,
      };
    }
    return undefined;
  }, [appliedFilters, filter, modelCallPage, selectedJob, selectedSource]);
  const jobPageQuery = useMemo<AdminUsageQuery | undefined>(
    () =>
      jobPage > 0
        ? {
            ...filter,
            ...compactFilters(appliedFilters),
            view: 'model_call_jobs',
            modelCallJobsPage: jobPage,
            modelCallPageSize: PAGE_SIZE,
          }
        : undefined,
    [appliedFilters, filter, jobPage],
  );
  const overview = useAdminUsage(baseQuery);
  const detail = useAdminUsage(detailQuery);
  const jobPageDetail = useAdminUsage(jobPageQuery);
  const projectDirectory = useAdminUsageProjects();

  useEffect(() => {
    try {
      window.localStorage.setItem('admin-usage-currency', selectedCurrency);
    } catch {
      // Keep the in-memory selection when browser storage is unavailable.
    }
  }, [selectedCurrency]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSelectedJob(undefined);
    setSelectedSource(undefined);
    setModelCallPage(0);
    setJobPage(0);
    setFilter(range);
    setAppliedFilters(compactFilters(draftFilters));
  }

  function applyQuickRange(dayCount: number) {
    const nextRange = rangeForUtcDays(dayCount);
    setRange(nextRange);
    setFilter(nextRange);
    setSelectedJob(undefined);
    setSelectedSource(undefined);
    setModelCallPage(0);
    setJobPage(0);
  }

  function selectJob(job: AdminUsageModelCallJob) {
    setSelectedJob(job);
    setSelectedSource(undefined);
    setModelCallPage(0);
  }

  function selectSource(source: AdminUsageSourceBreakdown) {
    setSelectedJob(undefined);
    setSelectedSource({ moduleCode: source.moduleCode, actionCode: source.actionCode });
    setModelCallPage(0);
  }

  function selectJobFromBrowser(job: AdminUsageModelCallJob) {
    selectJob(job);
    setActiveTab('overview');
    overviewTabRef.current?.focus();
  }

  function onReportTabKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const tabs = ['overview', 'workloads', 'browser'] as const;
    const currentIndex = tabs.indexOf(activeTab);
    let nextIndex: number;
    if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = tabs.length - 1;
    } else {
      const direction = event.key === 'ArrowRight' ? 1 : tabs.length - 1;
      nextIndex = (currentIndex + direction) % tabs.length;
    }
    const nextTab = tabs[nextIndex];
    setActiveTab(nextTab);
    const tabRefs = {
      overview: overviewTabRef,
      workloads: workloadsTabRef,
      browser: browserTabRef,
    };
    tabRefs[nextTab].current?.focus();
  }

  const usage = overview.data;
  const workloadTotals = aggregateWorkloadCosts(
    usage?.breakdowns.sourceBreakdowns ?? [],
    usage?.breakdowns.workloadRounds ?? [],
  );
  const allWorkloadTotals = [...workloadTotals.values()];
  const totalWorkloadInputTokens = allWorkloadTotals.reduce((sum, row) => sum + row.inputTokens, 0);
  const totalWorkloadOutputTokens = allWorkloadTotals.reduce(
    (sum, row) => sum + row.outputTokens,
    0,
  );
  const unpricedModelCallCount = (usage?.breakdowns.sourceBreakdowns ?? []).reduce(
    (sum, row) => sum + row.unpricedModelCalls,
    0,
  );
  const totalWorkloadTokens = totalWorkloadInputTokens + totalWorkloadOutputTokens;
  const totalWorkloadRounds = allWorkloadTotals.reduce((sum, row) => sum + row.taskRounds, 0);
  const totalTaskRoundCost = allWorkloadTotals.reduce(
    (sum, row) => sum + row.taskRoundEstimatedCostUsd,
    0,
  );
  const totalTaskRoundUnpricedCalls = allWorkloadTotals.reduce(
    (sum, row) => sum + row.taskRoundUnpricedCalls,
    0,
  );
  const browserInvolvedRounds = (usage?.breakdowns.workloadRounds ?? []).reduce(
    (sum, row) => sum + row.browserInvolvedRounds,
    0,
  );
  const quickRanges = [
    { dayCount: 7, label: localize('com_ui_usage_quick_range_7') },
    { dayCount: 30, label: localize('com_ui_usage_quick_range_30') },
    { dayCount: 90, label: localize('com_ui_usage_quick_range_90') },
  ];
  const detailData = selectedJob || selectedSource ? detail.data : undefined;
  let detailContextLabel = '';
  if (selectedJob) {
    if (selectedJob.jobAttributionConflict || selectedJob.capabilityHubRunId == null) {
      detailContextLabel = localize('com_ui_usage_context_not_recorded');
    } else {
      detailContextLabel = selectedJob.capabilityHubRunId;
    }
  } else if (selectedSource) {
    detailContextLabel = `${selectedSource.moduleCode} · ${selectedSource.actionCode}`;
  }
  const jobPageUsage = jobPage === 0 ? usage : jobPageDetail.data;
  const visibleJobs = jobPageUsage?.breakdowns.modelCallJobs ?? [];
  const coverage = usage?.recordingCoverage?.status;
  const projectNames = new Map(
    (projectDirectory.data?.projects ?? []).map((project) => [project.groupId, project.name]),
  );
  const projectOptions = new Map(
    (projectDirectory.data?.projects ?? []).map((project) => [project.groupId, project.name]),
  );
  for (const group of overview.data?.breakdowns.groups ?? []) {
    if (!projectOptions.has(group.groupId)) {
      projectOptions.set(group.groupId, projectNames.get(group.groupId) ?? group.groupId);
    }
  }

  return (
    <main className="mx-auto flex h-full w-full max-w-7xl flex-col gap-6 overflow-y-auto px-4 py-6 md:px-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{localize('com_ui_usage_title')}</h1>
        <p className="text-text-secondary text-sm">{localize('com_ui_usage_description')}</p>
      </header>

      {projectDirectory.error && !overview.isLoading && (
        <p role="status" className="text-text-secondary text-sm">
          {localize('com_ui_usage_projects_unavailable')}
        </p>
      )}

      <form className="flex flex-wrap items-end gap-4" onSubmit={submit}>
        <fieldset className="flex flex-col gap-1">
          <legend className="text-sm">{localize('com_ui_usage_quick_range')}</legend>
          <div className="flex gap-2">
            {quickRanges.map(({ dayCount, label }) => {
              const presetRange = rangeForUtcDays(dayCount);
              const selected =
                matchesRange(range, presetRange) && matchesRange(filter, presetRange);
              return (
                <button
                  key={dayCount}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => applyQuickRange(dayCount)}
                  className={`border-border-light h-10 rounded-full border px-4 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 ${selected ? 'bg-surface-active font-semibold' : 'bg-surface-primary'}`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </fieldset>
        <div className="flex flex-col gap-1">
          <Label htmlFor="usage-from">{localize('com_ui_usage_from')}</Label>
          <Input
            id="usage-from"
            type="date"
            required
            value={range.from}
            max={range.to}
            onChange={(event) => setRange({ ...range, from: event.target.value })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="usage-to">{localize('com_ui_usage_to')}</Label>
          <Input
            id="usage-to"
            type="date"
            required
            value={range.to}
            min={range.from}
            onChange={(event) => setRange({ ...range, to: event.target.value })}
          />
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="usage-currency">{localize('com_ui_usage_display_currency')}</Label>
          <select
            id="usage-currency"
            className="border-border-light bg-surface-primary h-10 rounded-md border px-3"
            value={selectedCurrency}
            onChange={(event) => setSelectedCurrency(event.target.value as UsageDisplayCurrency)}
          >
            {USAGE_CURRENCIES.map((currency) => (
              <option key={currency} value={currency}>
                {currency}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="usage-user">{localize('com_ui_usage_user_filter')}</Label>
          <select
            id="usage-user"
            className="border-border-light bg-surface-primary h-10 rounded-md border px-3"
            value={draftFilters.userId}
            onChange={(event) => setDraftFilters({ ...draftFilters, userId: event.target.value })}
          >
            <option value="">{localize('com_ui_usage_all_filter')}</option>
            {(overview.data?.breakdowns.users ?? []).map((user) => (
              <option key={user.userId} value={user.userId}>
                {user.username ? `${user.name} (${user.username})` : user.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="usage-model">{localize('com_ui_usage_model_filter')}</Label>
          <select
            id="usage-model"
            className="border-border-light bg-surface-primary h-10 rounded-md border px-3"
            value={draftFilters.model}
            onChange={(event) => setDraftFilters({ ...draftFilters, model: event.target.value })}
          >
            <option value="">{localize('com_ui_usage_all_filter')}</option>
            {(overview.data?.breakdowns.models ?? [])
              .filter((item) => item.model != null)
              .map((item) => (
                <option key={item.model} value={item.model ?? ''}>
                  {item.model}
                </option>
              ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="usage-group">{localize('com_ui_usage_project_filter')}</Label>
          <select
            id="usage-group"
            className="border-border-light bg-surface-primary h-10 rounded-md border px-3"
            value={draftFilters.groupId}
            onChange={(event) => setDraftFilters({ ...draftFilters, groupId: event.target.value })}
          >
            <option value="">{localize('com_ui_usage_all_filter')}</option>
            {[...projectOptions.entries()].map(([groupId, projectName]) => (
              <option key={groupId} value={groupId}>
                {projectName === groupId ? projectName : `${projectName} (${groupId})`}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <Label htmlFor="usage-capability">{localize('com_ui_usage_capability_filter')}</Label>
          <select
            id="usage-capability"
            className="border-border-light bg-surface-primary h-10 rounded-md border px-3"
            value={draftFilters.capabilityId}
            onChange={(event) =>
              setDraftFilters({
                ...draftFilters,
                capabilityId: event.target.value,
              })
            }
          >
            <option value="">{localize('com_ui_usage_all_filter')}</option>
            {(overview.data?.breakdowns.capabilities ?? []).map((capability) => (
              <option key={capability.capabilityId} value={capability.capabilityId}>
                {usageSourceDisplay(capability.capabilityId, localize)}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit">{localize('com_ui_usage_apply')}</Button>
      </form>
      <p aria-live="polite" className="text-text-secondary text-xs">
        {fxStatus}
      </p>

      <div
        role="tablist"
        aria-label={localize('com_ui_usage_tabs_label')}
        className="border-border-light flex w-fit max-w-full gap-2 overflow-x-auto border-b"
      >
        <button
          ref={overviewTabRef}
          id="usage-tab-overview"
          type="button"
          role="tab"
          aria-selected={activeTab === 'overview'}
          tabIndex={activeTab === 'overview' ? 0 : -1}
          onClick={() => setActiveTab('overview')}
          onKeyDown={onReportTabKeyDown}
          className={`min-h-10 shrink-0 border-b-2 border-transparent px-4 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 ${activeTab === 'overview' ? 'border-b-text-primary font-semibold' : 'text-text-secondary'}`}
        >
          {localize('com_ui_usage_title')}
        </button>
        <button
          ref={workloadsTabRef}
          id="usage-tab-workloads"
          type="button"
          role="tab"
          aria-selected={activeTab === 'workloads'}
          tabIndex={activeTab === 'workloads' ? 0 : -1}
          onClick={() => setActiveTab('workloads')}
          onKeyDown={onReportTabKeyDown}
          className={`min-h-10 shrink-0 border-b-2 border-transparent px-4 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 ${activeTab === 'workloads' ? 'border-b-text-primary font-semibold' : 'text-text-secondary'}`}
        >
          {localize('com_ui_usage_workloads_tab')}
        </button>
        <button
          ref={browserTabRef}
          id="usage-tab-browser"
          type="button"
          role="tab"
          aria-selected={activeTab === 'browser'}
          tabIndex={activeTab === 'browser' ? 0 : -1}
          onClick={() => setActiveTab('browser')}
          onKeyDown={onReportTabKeyDown}
          className={`min-h-10 shrink-0 border-b-2 border-transparent px-4 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 ${activeTab === 'browser' ? 'border-b-text-primary font-semibold' : 'text-text-secondary'}`}
        >
          {localize('com_ui_browser_payload_title')}
        </button>
      </div>

      {overview.isLoading && <p role="status">{localize('com_ui_usage_loading')}</p>}
      {overview.error && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p>{errorMessage(overview.error, localize)}</p>
          <Button type="button" variant="outline" onClick={() => void overview.refetch()}>
            {localize('com_ui_usage_retry')}
          </Button>
        </div>
      )}

      <section
        role="tabpanel"
        id="usage-panel-browser"
        aria-labelledby="usage-tab-browser"
        hidden={activeTab !== 'browser'}
        tabIndex={activeTab === 'browser' ? 0 : -1}
      >
        {activeTab === 'browser' && (
          <div className="space-y-4">
            <p className="text-text-secondary text-sm">
              {localize('com_ui_browser_payload_cost_note')}
            </p>
            <BrowserPayloadUsage
              key={`${filter.from}:${filter.to}:${appliedFilters.userId ?? ''}`}
              from={filter.from}
              to={filter.to}
              userId={appliedFilters.userId}
              jobs={visibleJobs}
              onSelectJob={selectJobFromBrowser}
            />
          </div>
        )}
      </section>

      <section
        role="tabpanel"
        id="usage-panel-workloads"
        aria-labelledby="usage-tab-workloads"
        hidden={activeTab !== 'workloads'}
        tabIndex={activeTab === 'workloads' ? 0 : -1}
      >
        {usage && activeTab === 'workloads' && (
          <section aria-labelledby="usage-workloads-heading" className="space-y-3">
            <h2 id="usage-workloads-heading" className="font-medium">
              {localize('com_ui_usage_workloads_title')}
            </h2>
            <p className="text-text-secondary text-sm">{localize('com_ui_usage_workloads_note')}</p>
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <SummaryCard
                label={localize('com_ui_usage_workload_total_cost')}
                value={formatAggregateUsd(
                  usage.estimatedCostUsd,
                  usage.partialEstimatedCostUsd,
                  localize,
                  formatCost,
                )}
              />
              <div className="border-border-light rounded-lg border p-4">
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_usage_browser_involved_rounds_label')}
                </p>
                <p className="text-xl font-semibold tabular-nums">
                  {browserInvolvedRounds.toLocaleString()}
                </p>
                <p className="text-text-secondary text-xs">
                  {localize('com_ui_usage_browser_involved_rounds_note')}
                </p>
              </div>
              <SummaryCard
                label={localize('com_ui_usage_workload_total_rounds')}
                value={totalWorkloadRounds.toLocaleString()}
              />
              <div className="border-border-light rounded-lg border p-4">
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_usage_workload_total_tokens')}
                </p>
                <p className="text-xl font-semibold tabular-nums">
                  {totalWorkloadTokens.toLocaleString()}
                </p>
                <p className="text-text-secondary text-xs">
                  {localize('com_ui_usage_workload_token_split', {
                    input: totalWorkloadInputTokens.toLocaleString(),
                    output: totalWorkloadOutputTokens.toLocaleString(),
                  })}
                </p>
              </div>
            </div>
            <section aria-labelledby="usage-daily-heading" className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <h3 id="usage-daily-heading" className="font-medium">
                  {localize('com_ui_usage_daily_cost_title')}
                </h3>
                <span className="text-text-secondary text-xs">
                  {localize('com_ui_usage_usd_utc', { currency: displayCurrency })}
                </span>
              </div>
              <p className="text-text-secondary text-xs">
                {localize('com_ui_usage_daily_cost_note')}
              </p>
              <DailyCostChart
                days={usage.breakdowns.days}
                from={filter.from}
                to={filter.to}
                localize={localize}
                formatCost={formatCost}
              />
            </section>
            <div
              role="region"
              tabIndex={0}
              aria-label={localize('com_ui_usage_workloads_table')}
              className="border-border-light overflow-x-auto border-y"
            >
              <table className="w-full border-collapse text-left text-sm">
                <caption className="sr-only">{localize('com_ui_usage_workloads_title')}</caption>
                <thead>
                  <tr className="border-border-light text-text-secondary border-b">
                    <th scope="col" className="px-3 py-2 font-medium">
                      {localize('com_ui_usage_workload_category')}
                    </th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">
                      {localize('com_ui_usage_cost')}
                    </th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">
                      {localize('com_ui_usage_average_per_task_round')}
                    </th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">
                      {localize('com_ui_usage_task_rounds')}
                    </th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">
                      {localize('com_ui_usage_tokens')}
                    </th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">
                      {localize('com_ui_usage_average_tokens_per_operation')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {WORKLOAD_TABLE_CATEGORIES.map((category) => {
                    const totals = workloadTotals.get(category);
                    if (!totals) return null;
                    const hasRows =
                      totals.transactionRows > 0 || totals.modelCalls > 0 || totals.taskRounds > 0;
                    const averageCostUsd =
                      totals.taskRounds > 0 && totals.taskRoundUnpricedCalls === 0
                        ? totals.taskRoundEstimatedCostUsd / totals.taskRounds
                        : null;
                    const averageInputTokens =
                      totals.taskRounds > 0
                        ? Math.round(totals.taskRoundInputTokens / totals.taskRounds)
                        : null;
                    const averageOutputTokens =
                      totals.taskRounds > 0
                        ? Math.round(totals.taskRoundOutputTokens / totals.taskRounds)
                        : null;
                    let averageCostLabel = '—';
                    if (averageCostUsd != null) {
                      averageCostLabel = formatCost(
                        averageCostUsd,
                        localize('com_ui_usage_unknown'),
                      );
                    } else if (hasRows) {
                      averageCostLabel = localize('com_ui_usage_unknown');
                    }
                    let taskRoundCountLabel = '—';
                    if (totals.taskRounds > 0) {
                      taskRoundCountLabel = totals.taskRounds.toLocaleString();
                    } else if (hasRows) {
                      taskRoundCountLabel = localize('com_ui_usage_unknown');
                    }
                    let averageTokensLabel = '—';
                    if (averageInputTokens != null && averageOutputTokens != null) {
                      averageTokensLabel = `${averageInputTokens.toLocaleString()} / ${averageOutputTokens.toLocaleString()}`;
                    } else if (hasRows) {
                      averageTokensLabel = localize('com_ui_usage_unknown');
                    }
                    return (
                      <tr key={category} className="border-border-light border-b last:border-0">
                        <th scope="row" className="px-3 py-2 font-medium">
                          {localize(`com_ui_usage_workload_${category}`)}
                        </th>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {hasRows
                            ? formatAggregateUsd(
                                totals.estimatedCostUsd,
                                totals.partialEstimatedCostUsd,
                                localize,
                                formatCost,
                              )
                            : localize('com_ui_usage_no_recorded_usage')}
                          {hasRows &&
                            (totals.taskRoundUnpricedCalls > 0 || totals.unpricedRows > 0) && (
                              <p className="text-text-secondary mt-1 text-xs">
                                {totals.taskRoundUnpricedCalls > 0 &&
                                  `${localize('com_ui_usage_unpriced_calls')}: ${totals.taskRoundUnpricedCalls.toLocaleString()}`}
                                {totals.taskRoundUnpricedCalls > 0 && totals.unpricedRows > 0
                                  ? ' · '
                                  : ''}
                                {totals.unpricedRows > 0 &&
                                  `${localize('com_ui_usage_unpriced_rows')}: ${totals.unpricedRows.toLocaleString()}`}
                              </p>
                            )}
                        </td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {averageCostLabel}
                        </td>
                        <td className="px-3 py-2 text-right">{taskRoundCountLabel}</td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {totals.taskRounds > 0
                            ? `${totals.taskRoundInputTokens.toLocaleString()} / ${totals.taskRoundOutputTokens.toLocaleString()}`
                            : '—'}
                        </td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          {averageTokensLabel}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-border-light border-t-2 font-semibold">
                    <th scope="row" className="px-3 py-2">
                      {localize('com_ui_usage_total')}
                    </th>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {formatAggregateUsd(
                        usage.estimatedCostUsd,
                        usage.partialEstimatedCostUsd,
                        localize,
                        formatCost,
                      )}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {totalWorkloadRounds > 0 && totalTaskRoundUnpricedCalls === 0
                        ? formatCost(
                            totalTaskRoundCost / totalWorkloadRounds,
                            localize('com_ui_usage_unknown'),
                          )
                        : '—'}
                    </td>
                    <td className="px-3 py-2 text-right">{totalWorkloadRounds.toLocaleString()}</td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {`${totalWorkloadInputTokens.toLocaleString()} / ${totalWorkloadOutputTokens.toLocaleString()}`}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {totalWorkloadRounds > 0
                        ? `${Math.round(totalWorkloadInputTokens / totalWorkloadRounds).toLocaleString()} / ${Math.round(totalWorkloadOutputTokens / totalWorkloadRounds).toLocaleString()}`
                        : '—'}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        )}
      </section>

      <section
        role="tabpanel"
        id="usage-panel-overview"
        aria-labelledby="usage-tab-overview"
        hidden={activeTab !== 'overview'}
        tabIndex={activeTab === 'overview' ? 0 : -1}
      >
        {usage && (
          <>
            <aside className="border-border-light bg-surface-secondary rounded-lg border p-4 text-sm">
              <p>{localize('com_ui_usage_estimate_note')}</p>
              <p className="mt-2">{localize('com_ui_usage_project_scope_note')}</p>
              {coverage === 'disabled_for_tenant' && (
                <p className="mt-2">{localize('com_ui_usage_coverage_disabled')}</p>
              )}
              {coverage === 'not_assessed_for_system_scope' && (
                <p className="mt-2">{localize('com_ui_usage_coverage_unknown')}</p>
              )}
              {coverage === 'enabled_for_tenant' && (
                <p className="mt-2">{localize('com_ui_usage_coverage_enabled')}</p>
              )}
            </aside>

            <section
              aria-label={localize('com_ui_usage_summary')}
              className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
            >
              <SummaryCard
                label={localize('com_ui_usage_estimated_cost')}
                value={
                  usage.transactionRows === 0
                    ? localize('com_ui_usage_no_recorded_usage')
                    : formatAggregateUsd(
                        usage.estimatedCostUsd,
                        usage.partialEstimatedCostUsd,
                        localize,
                        formatCost,
                      )
                }
                detail={
                  usage?.estimatedCostUsd == null && usage?.transactionRows !== 0
                    ? localize('com_ui_usage_cost_incomplete_detail', {
                        calls: unpricedModelCallCount.toLocaleString(),
                        rows: usage?.unpricedRows.toLocaleString() ?? '0',
                      })
                    : undefined
                }
              />
              <SummaryCard label={localize('com_ui_usage_model_jobs')} value={visibleJobs.length} />
              <SummaryCard
                label={localize('com_ui_usage_token_io')}
                value={`${usage.inputTokens.toLocaleString()} / ${usage.outputTokens.toLocaleString()}`}
              />
              <SummaryCard
                label={localize('com_ui_usage_unpriced_rows')}
                value={usage.unpricedRows}
              />
              <SummaryCard
                label={localize('com_ui_usage_multi_project_cost')}
                value={formatAggregateUsd(
                  usage.breakdowns.multiGroupScope.estimatedCostUsd,
                  usage.breakdowns.multiGroupScope.partialEstimatedCostUsd,
                  localize,
                  formatCost,
                )}
              />
              <SummaryCard
                label={localize('com_ui_usage_unattributed_cost')}
                value={formatAggregateUsd(
                  usage.breakdowns.unattributed.estimatedCostUsd,
                  usage.breakdowns.unattributed.partialEstimatedCostUsd,
                  localize,
                  formatCost,
                )}
              />
            </section>

            <section aria-labelledby="usage-modules-heading" className="space-y-3">
              <h2 id="usage-modules-heading" className="font-medium">
                {localize('com_ui_usage_modules_title')}
              </h2>
              {usage.breakdowns.capabilities.length === 0 ? (
                <p role="status" className="border-border-light border-t py-4">
                  {localize('com_ui_usage_no_recorded_usage')}
                </p>
              ) : (
                <div
                  role="region"
                  tabIndex={0}
                  aria-label={localize('com_ui_usage_modules_table')}
                  className="border-border-light overflow-x-auto border-y"
                >
                  <table className="w-full border-collapse text-left text-sm">
                    <caption className="sr-only">{localize('com_ui_usage_modules_title')}</caption>
                    <thead>
                      <tr className="border-border-light text-text-secondary border-b">
                        <th scope="col" className="px-3 py-2 font-medium">
                          {localize('com_ui_usage_module')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_cost')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_average_per_operation')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_transaction_rows')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_unpriced_rows')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_token_io')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.breakdowns.capabilities.map((module) => (
                        <tr
                          key={module.capabilityId}
                          className="border-border-light border-b last:border-0"
                        >
                          <th scope="row" className="px-3 py-2 font-mono text-xs font-medium">
                            {usageSourceDisplay(module.capabilityId, localize)}
                          </th>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatAggregateUsd(
                              module.estimatedCostUsd,
                              module.partialEstimatedCostUsd,
                              localize,
                              formatCost,
                            )}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatCost(
                              module.averageCostPerOperationUsd,
                              localize('com_ui_usage_unknown'),
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">{module.transactionRows}</td>
                          <td className="px-3 py-2 text-right">{module.unpricedRows}</td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {module.inputTokens.toLocaleString()} /{' '}
                            {module.outputTokens.toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {usage.breakdowns.capabilitiesTruncated && (
                <p role="note" className="text-text-secondary text-sm">
                  {localize('com_ui_usage_breakdown_limit_note')}
                </p>
              )}
            </section>

            <section aria-labelledby="usage-actions-heading" className="space-y-3">
              <h2 id="usage-actions-heading" className="font-medium">
                {localize('com_ui_usage_actions_title')}
              </h2>
              <p className="text-text-secondary text-sm">
                {localize('com_ui_usage_action_attribution_note')}
              </p>
              {usage.breakdowns.executions.length === 0 ? (
                <p role="status" className="border-border-light border-t py-4">
                  {localize('com_ui_usage_no_recorded_usage')}
                </p>
              ) : (
                <div
                  role="region"
                  tabIndex={0}
                  aria-label={localize('com_ui_usage_actions_table')}
                  className="border-border-light overflow-x-auto border-y"
                >
                  <table className="w-full border-collapse text-left text-sm">
                    <caption className="sr-only">{localize('com_ui_usage_actions_title')}</caption>
                    <thead>
                      <tr className="border-border-light text-text-secondary border-b">
                        <th scope="col" className="px-3 py-2 font-medium">
                          {localize('com_ui_usage_module')}
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          {localize('com_ui_usage_execution')}
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          {localize('com_ui_usage_action_id')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_cost')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_unpriced_rows')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.breakdowns.executions.map((action) => (
                        <tr
                          key={[
                            action.capabilityId,
                            action.capabilityExecutionId,
                            action.operationId,
                          ].join('|')}
                          className="border-border-light border-b last:border-0"
                        >
                          <th scope="row" className="px-3 py-2 font-mono text-xs font-medium">
                            {usageSourceDisplay(action.capabilityId, localize)}
                          </th>
                          <td className="px-3 py-2 font-mono text-xs whitespace-nowrap">
                            {usageSourceDisplay(action.capabilityExecutionId, localize)}
                          </td>
                          <td className="px-3 py-2 font-mono text-xs whitespace-nowrap">
                            {usageSourceDisplay(action.operationId, localize)}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatAggregateUsd(
                              action.estimatedCostUsd,
                              action.partialEstimatedCostUsd,
                              localize,
                              formatCost,
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">{action.unpricedRows}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {usage.breakdowns.executionsTruncated && (
                <p role="note" className="text-text-secondary text-sm">
                  {localize('com_ui_usage_breakdown_limit_note')}
                </p>
              )}
            </section>

            <section aria-labelledby="usage-source-costs-heading" className="space-y-3">
              <h2 id="usage-source-costs-heading" className="font-medium">
                {localize('com_ui_usage_source_costs_title')}
              </h2>
              <p className="text-text-secondary text-sm">
                {localize('com_ui_usage_source_costs_note')}
              </p>
              {usage.breakdowns.sourceBreakdowns.length === 0 ? (
                <p role="status" className="border-border-light border-t py-4">
                  {localize('com_ui_usage_no_recorded_usage')}
                </p>
              ) : (
                <div
                  role="region"
                  tabIndex={0}
                  aria-label={localize('com_ui_usage_source_costs_table')}
                  className="border-border-light overflow-x-auto border-y"
                >
                  <table className="w-full border-collapse text-left text-sm">
                    <caption className="sr-only">
                      {localize('com_ui_usage_source_costs_title')}
                    </caption>
                    <thead>
                      <tr className="border-border-light text-text-secondary border-b">
                        <th scope="col" className="px-3 py-2 font-medium">
                          {localize('com_ui_usage_module')}
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          {localize('com_ui_usage_source_action')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_cost')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_model_calls')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_average_per_call')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_unpriced_calls')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_rows_without_call_id')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_token_io')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_view_calls')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.breakdowns.sourceBreakdowns.map((source) => (
                        <tr
                          key={`${source.moduleCode}|${source.actionCode}`}
                          className="border-border-light border-b last:border-0"
                        >
                          <th scope="row" className="px-3 py-2 font-mono text-xs font-medium">
                            {usageSourceDisplay(source.moduleCode, localize)}
                          </th>
                          <td className="px-3 py-2 font-mono text-xs">
                            {usageSourceDisplay(source.actionCode, localize)}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatAggregateUsd(
                              source.estimatedCostUsd,
                              source.partialEstimatedCostUsd,
                              localize,
                              formatCost,
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">{source.modelCalls}</td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {formatCost(
                              source.estimatedCostUsd != null &&
                                source.modelCalls > 0 &&
                                source.transactionRowsWithoutCallId === 0
                                ? source.estimatedCostUsd / source.modelCalls
                                : null,
                              localize('com_ui_usage_unknown'),
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">{source.unpricedModelCalls}</td>
                          <td className="px-3 py-2 text-right">
                            {source.transactionRowsWithoutCallId}
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {source.inputTokens.toLocaleString()} /{' '}
                            {source.outputTokens.toLocaleString()}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => selectSource(source)}
                            >
                              {localize('com_ui_usage_view_calls')}
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <SourceCostChart
              rows={usage.breakdowns.sourceBreakdowns}
              localize={localize}
              formatCost={formatCost}
            />

            <section aria-labelledby="usage-projects-heading" className="space-y-3">
              <h2 id="usage-projects-heading" className="font-medium">
                {localize('com_ui_usage_projects_title')}
              </h2>
              {usage.breakdowns.groups.length === 0 ? (
                <p role="status" className="border-border-light border-t py-4">
                  {localize('com_ui_usage_no_projects')}
                </p>
              ) : (
                <div className="border-border-light overflow-x-auto border-y">
                  <table className="w-full border-collapse text-left text-sm">
                    <caption className="sr-only">{localize('com_ui_usage_projects_title')}</caption>
                    <thead>
                      <tr className="border-border-light text-text-secondary border-b">
                        <th scope="col" className="px-3 py-2 font-medium">
                          {localize('com_ui_usage_project')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_cost')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_unpriced_rows')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_token_io')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {usage.breakdowns.groups.map((group) => (
                        <tr
                          key={group.groupId}
                          className="border-border-light border-b last:border-0"
                        >
                          <th scope="row" className="px-3 py-2 font-medium">
                            {projectNames.get(group.groupId) ?? group.groupId}
                            {projectNames.has(group.groupId) && (
                              <span className="text-text-secondary block font-mono text-xs">
                                {group.groupId}
                              </span>
                            )}
                          </th>
                          <td className="px-3 py-2 text-right">
                            {formatAggregateUsd(
                              group.estimatedCostUsd,
                              group.partialEstimatedCostUsd,
                              localize,
                              formatCost,
                            )}
                          </td>
                          <td className="px-3 py-2 text-right">{group.unpricedRows}</td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            {group.inputTokens.toLocaleString()} /{' '}
                            {group.outputTokens.toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {usage.breakdowns.groupsTruncated && (
                <p role="note" className="text-text-secondary text-sm">
                  {localize('com_ui_usage_project_limit_note')}
                </p>
              )}
            </section>

            {usage.breakdowns.unassignedToJob.transactionRows > 0 && (
              <aside role="note" className="border-border-light rounded-lg border p-4 text-sm">
                <p>{localize('com_ui_usage_unassigned_job_note')}</p>
                <p className="mt-2">
                  {localize('com_ui_usage_unassigned_job_count', {
                    0: usage.breakdowns.unassignedToJob.transactionRows,
                    1: formatAggregateUsd(
                      usage.breakdowns.unassignedToJob.estimatedCostUsd,
                      usage.breakdowns.unassignedToJob.partialEstimatedCostUsd,
                      localize,
                      formatCost,
                    ),
                    2: usage.breakdowns.unassignedToJob.unpricedRows,
                  })}
                </p>
              </aside>
            )}

            <section aria-labelledby="usage-jobs-heading" className="space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="usage-jobs-heading" className="font-medium">
                  {localize('com_ui_usage_jobs_title')}
                </h2>
                <p className="text-text-secondary text-sm">
                  {localize('com_ui_usage_jobs_page', { 0: jobPage + 1 })}
                </p>
              </div>
              {jobPage > 0 && jobPageDetail.isLoading && (
                <p role="status">{localize('com_ui_usage_loading')}</p>
              )}
              {jobPage > 0 && jobPageDetail.error && (
                <p role="alert">{errorMessage(jobPageDetail.error, localize)}</p>
              )}
              {visibleJobs.length === 0 ? (
                <p role="status" className="border-border-light border-t py-4">
                  {localize('com_ui_usage_no_jobs')}
                </p>
              ) : (
                <div className="border-border-light overflow-x-auto border-y">
                  <table className="w-full border-collapse text-left text-sm">
                    <caption className="sr-only">{localize('com_ui_usage_jobs_title')}</caption>
                    <thead>
                      <tr className="border-border-light text-text-secondary border-b">
                        <th scope="col" className="px-3 py-2 font-medium">
                          {localize('com_ui_usage_job_id')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_calls')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_cost')}
                        </th>
                        <th scope="col" className="px-3 py-2 text-right font-medium">
                          {localize('com_ui_usage_unpriced')}
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          {localize('com_ui_usage_latest_call')}
                        </th>
                        <th scope="col" className="px-3 py-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {visibleJobs.map((job) => (
                        <JobRow
                          key={`${job.tenantId ?? 'legacy'}-${job.tenantIdMissing}-${job.userId ?? 'unknown'}-${job.jobAttributionConflict ? 'unattributed' : job.capabilityHubRunId}`}
                          job={job}
                          formatCost={formatCost}
                          selected={
                            selectedJob != null &&
                            job.tenantId === selectedJob.tenantId &&
                            job.tenantIdMissing === selectedJob.tenantIdMissing &&
                            job.userId === selectedJob.userId &&
                            job.capabilityHubRunId === selectedJob.capabilityHubRunId &&
                            job.jobAttributionConflict === selectedJob.jobAttributionConflict
                          }
                          localize={localize}
                          onSelect={() => selectJob(job)}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {visibleJobs.length > 0 && (
                <nav aria-label={localize('com_ui_usage_job_pages')} className="flex gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={jobPage === 0 || jobPageDetail.isFetching}
                    onClick={() => setJobPage(Math.max(0, jobPage - 1))}
                  >
                    {localize('com_ui_usage_previous')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={
                      !jobPageUsage?.breakdowns.modelCallJobsHasMore || jobPageDetail.isFetching
                    }
                    onClick={() => setJobPage(jobPage + 1)}
                  >
                    {localize('com_ui_usage_next')}
                  </Button>
                </nav>
              )}
            </section>

            {(selectedJob || selectedSource) && (
              <section aria-labelledby="usage-calls-heading" className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 id="usage-calls-heading" className="font-medium">
                      {localize(
                        selectedSource
                          ? 'com_ui_usage_source_calls_title'
                          : 'com_ui_usage_calls_title',
                      )}
                    </h2>
                    <p className="text-text-secondary font-mono text-xs">{detailContextLabel}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setSelectedJob(undefined);
                      setSelectedSource(undefined);
                    }}
                  >
                    {localize(
                      selectedSource ? 'com_ui_usage_back_to_sources' : 'com_ui_usage_back_to_jobs',
                    )}
                  </Button>
                </div>
                {detail.isLoading && <p role="status">{localize('com_ui_usage_loading')}</p>}
                {detail.error && <p role="alert">{errorMessage(detail.error, localize)}</p>}
                {detailData && (
                  <>
                    <CallRows
                      calls={detailData.breakdowns.modelCalls}
                      localize={localize}
                      formatCost={formatCost}
                      sourceFiltered={selectedSource != null}
                    />
                    <section aria-labelledby="usage-tool-actions-heading" className="space-y-3">
                      <div>
                        <h3 id="usage-tool-actions-heading" className="font-medium">
                          {localize(
                            selectedSource
                              ? 'com_ui_usage_source_tool_actions_title'
                              : 'com_ui_usage_tool_actions_title',
                          )}
                        </h3>
                        <p className="text-text-secondary text-sm">
                          {localize(
                            selectedSource
                              ? 'com_ui_usage_source_tool_actions_note'
                              : 'com_ui_usage_tool_actions_note',
                          )}
                        </p>
                      </div>
                      {selectedJob &&
                      (selectedJob.jobAttributionConflict ||
                        selectedJob.capabilityHubRunId == null) ? (
                        <p role="status" className="text-text-secondary text-sm">
                          {localize('com_ui_usage_tool_actions_unavailable')}
                        </p>
                      ) : (
                        <>
                          <ToolCallRows
                            calls={detailData.breakdowns.toolCalls}
                            localize={localize}
                            sourceFiltered={selectedSource != null}
                          />
                          {detailData.breakdowns.toolCallsHasMore && (
                            <p role="status" className="text-text-secondary text-sm">
                              {localize('com_ui_usage_tool_actions_truncated')}
                            </p>
                          )}
                        </>
                      )}
                    </section>
                    <nav aria-label={localize('com_ui_usage_call_pages')} className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        disabled={modelCallPage === 0 || detail.isFetching}
                        onClick={() => setModelCallPage(Math.max(0, modelCallPage - 1))}
                      >
                        {localize('com_ui_usage_previous')}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        disabled={!detailData.breakdowns.modelCallsHasMore || detail.isFetching}
                        onClick={() => setModelCallPage(modelCallPage + 1)}
                      >
                        {localize('com_ui_usage_next')}
                      </Button>
                    </nav>
                  </>
                )}
              </section>
            )}
          </>
        )}
      </section>
    </main>
  );
}
