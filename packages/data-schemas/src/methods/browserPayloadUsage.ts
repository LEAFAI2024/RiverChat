import type { Collection, Document } from 'mongodb';
import { getTenantId, SYSTEM_TENANT_ID } from '~/config/tenantContext';
import type { UsageMetricsScope } from './usageMetrics';

const COLLECTION_NAME = 'browser_payload_usage';
const MAX_PAGE_SIZE = 50;
const MAX_COUNTER = 1_000_000_000;

export type BrowserPayloadMetadataStatus = 'present' | 'missing' | 'invalid';
export type BrowserPayloadOutcome = 'success' | 'failure' | 'blocked' | 'unknown';
export type BrowserPayloadTokenCountAccuracy = 'exact' | 'estimated' | 'unavailable';

export interface BrowserPayloadUsageRecord {
  eventId: string;
  tenantId?: string;
  userId: string;
  capabilityHubRunId?: string | null;
  assistantToolCallId?: string | null;
  browserCallId?: string | null;
  serverName: string;
  toolName: string;
  metadataStatus: BrowserPayloadMetadataStatus;
  variant?: string | null;
  rawVisibleTextUtf8Bytes?: number | null;
  rawDomHtmlUtf8Bytes?: number | null;
  observationUtf8Bytes?: number | null;
  toolResultUtf8Bytes?: number | null;
  candidateCount?: number | null;
  retainedCount?: number | null;
  tokenCount?: number | null;
  tokenizer?: string | null;
  tokenCountAccuracy?: BrowserPayloadTokenCountAccuracy | null;
  elapsedMs?: number | null;
  mcpCallElapsedMs?: number | null;
  outcome: BrowserPayloadOutcome;
  errorCode?: string | null;
  recordedAt: Date;
}

export interface BrowserPayloadUsageQuery {
  scope: UsageMetricsScope;
  from: Date;
  to: Date;
  page: number;
  pageSize: number;
  userId?: string;
  capabilityHubRunId?: string;
  outcome?: BrowserPayloadOutcome;
}

export interface BrowserPayloadUsageRow
  extends Omit<BrowserPayloadUsageRecord, 'eventId' | 'tenantId' | 'recordedAt'> {
  eventId: string;
  tenantId: string | null;
  capabilityHubRunId: string | null;
  assistantToolCallId: string | null;
  browserCallId: string | null;
  variant: string | null;
  rawVisibleTextUtf8Bytes: number | null;
  rawDomHtmlUtf8Bytes: number | null;
  observationUtf8Bytes: number | null;
  toolResultUtf8Bytes: number | null;
  candidateCount: number | null;
  retainedCount: number | null;
  tokenCount: number | null;
  tokenizer: string | null;
  tokenCountAccuracy: BrowserPayloadTokenCountAccuracy | null;
  elapsedMs: number | null;
  mcpCallElapsedMs: number | null;
  errorCode: string | null;
  recordedAt: string;
}

export interface BrowserPayloadMetricTotal {
  sum: number | null;
  measuredEvents: number;
}

export interface BrowserPayloadUsageSnapshot {
  period: { from: string; to: string; timeZone: 'UTC' };
  totals: {
    events: number;
    metadataPresent: number;
    metadataMissing: number;
    metadataInvalid: number;
    success: number;
    failure: number;
    blocked: number;
    unknown: number;
    rawVisibleTextUtf8Bytes: BrowserPayloadMetricTotal;
    rawDomHtmlUtf8Bytes: BrowserPayloadMetricTotal;
    observationUtf8Bytes: BrowserPayloadMetricTotal;
    toolResultUtf8Bytes: BrowserPayloadMetricTotal;
    candidateCount: BrowserPayloadMetricTotal;
    retainedCount: BrowserPayloadMetricTotal;
    tokenCount: BrowserPayloadMetricTotal;
    elapsedMs: BrowserPayloadMetricTotal;
    mcpCallElapsedMs: BrowserPayloadMetricTotal;
  };
  events: BrowserPayloadUsageRow[];
  page: number;
  pageSize: number;
  hasMore: boolean;
}

export interface BrowserPayloadUsageMethods {
  recordBrowserPayloadUsage: (record: BrowserPayloadUsageRecord) => Promise<void>;
  listBrowserPayloadUsage: (
    query: BrowserPayloadUsageQuery,
  ) => Promise<BrowserPayloadUsageSnapshot>;
}

type BrowserPayloadDocument = Omit<Document, '_id'> &
  Omit<BrowserPayloadUsageRecord, 'tenantId'> & {
    _id: string;
    tenantId?: string;
  };

function validCounter(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_COUNTER;
}

function validAggregate(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function optionalCounter(value: unknown): number | null {
  return value == null || !validCounter(value) ? null : value;
}

function boundedString(value: unknown, max = 200): string | undefined {
  return typeof value === 'string' &&
    value.trim() === value &&
    value.length > 0 &&
    value.length <= max
    ? value
    : undefined;
}

function scopedTenantMatch(scope: UsageMetricsScope): Record<string, unknown> {
  const contextTenantId = getTenantId();
  if (scope.kind === 'tenant') {
    if (
      !scope.tenantId ||
      scope.tenantId === SYSTEM_TENANT_ID ||
      contextTenantId !== scope.tenantId
    ) {
      throw new Error('BROWSER_PAYLOAD_USAGE_TENANT_SCOPE_MISMATCH');
    }
    return { tenantId: scope.tenantId };
  }
  if (scope.kind === 'legacy_unscoped') {
    if (contextTenantId !== undefined) {
      throw new Error('BROWSER_PAYLOAD_USAGE_TENANT_SCOPE_MISMATCH');
    }
    return { tenantId: { $exists: false } };
  }
  if (contextTenantId !== SYSTEM_TENANT_ID) {
    throw new Error('BROWSER_PAYLOAD_USAGE_TENANT_SCOPE_MISMATCH');
  }
  return {};
}

function metricTotal(sum: unknown, count: unknown): BrowserPayloadMetricTotal {
  const measuredEvents = validCounter(count) ? count : 0;
  return {
    sum: measuredEvents > 0 && validAggregate(sum) ? sum : null,
    measuredEvents,
  };
}

function toRow(document: BrowserPayloadDocument): BrowserPayloadUsageRow {
  return {
    eventId: document.eventId,
    ...(typeof document.tenantId === 'string'
      ? { tenantId: document.tenantId }
      : { tenantId: null }),
    userId: document.userId,
    capabilityHubRunId: document.capabilityHubRunId ?? null,
    assistantToolCallId: document.assistantToolCallId ?? null,
    browserCallId: document.browserCallId ?? null,
    serverName: document.serverName,
    toolName: document.toolName,
    metadataStatus: document.metadataStatus,
    variant: document.variant ?? null,
    rawVisibleTextUtf8Bytes: optionalCounter(document.rawVisibleTextUtf8Bytes),
    rawDomHtmlUtf8Bytes: optionalCounter(document.rawDomHtmlUtf8Bytes),
    observationUtf8Bytes: optionalCounter(document.observationUtf8Bytes),
    toolResultUtf8Bytes: optionalCounter(document.toolResultUtf8Bytes),
    candidateCount: optionalCounter(document.candidateCount),
    retainedCount: optionalCounter(document.retainedCount),
    tokenCount: optionalCounter(document.tokenCount),
    tokenizer: document.tokenizer ?? null,
    tokenCountAccuracy: document.tokenCountAccuracy ?? null,
    elapsedMs: optionalCounter(document.elapsedMs),
    mcpCallElapsedMs: optionalCounter(document.mcpCallElapsedMs),
    outcome: document.outcome,
    errorCode: document.errorCode ?? null,
    recordedAt: new Date(document.recordedAt).toISOString(),
  };
}

export function createBrowserPayloadUsageMethods(
  mongoose: typeof import('mongoose'),
): BrowserPayloadUsageMethods {
  let indexPromise: Promise<Collection<BrowserPayloadDocument>> | undefined;
  async function getCollection(): Promise<Collection<BrowserPayloadDocument>> {
    if (!indexPromise) {
      const database = mongoose.connection.db;
      if (!database) throw new Error('BROWSER_PAYLOAD_USAGE_DATABASE_UNAVAILABLE');
      indexPromise = (async () => {
        const collection = database.collection<BrowserPayloadDocument>(COLLECTION_NAME);
        await collection.createIndex({ tenantId: 1, recordedAt: -1, capabilityHubRunId: 1 });
        return collection;
      })().catch((error: unknown) => {
        indexPromise = undefined;
        throw error;
      });
    }
    return indexPromise;
  }

  async function recordBrowserPayloadUsage(record: BrowserPayloadUsageRecord): Promise<void> {
    const eventId = boundedString(record.eventId, 100);
    const userId = boundedString(record.userId, 200);
    const serverName = boundedString(record.serverName, 128);
    const toolName = boundedString(record.toolName, 128);
    const contextTenantId = getTenantId();
    if (
      !eventId ||
      !userId ||
      !serverName ||
      !toolName ||
      !record.recordedAt ||
      Number.isNaN(record.recordedAt.getTime()) ||
      (record.tenantId != null && record.tenantId !== contextTenantId) ||
      contextTenantId === SYSTEM_TENANT_ID ||
      !['present', 'missing', 'invalid'].includes(record.metadataStatus) ||
      !['success', 'failure', 'blocked', 'unknown'].includes(record.outcome)
    ) {
      throw new Error('BROWSER_PAYLOAD_USAGE_RECORD_INVALID');
    }
    const tenantId = contextTenantId;
    if (tenantId && tenantId === SYSTEM_TENANT_ID) {
      throw new Error('BROWSER_PAYLOAD_USAGE_RECORD_INVALID');
    }
    const counters = [
      record.rawVisibleTextUtf8Bytes,
      record.rawDomHtmlUtf8Bytes,
      record.observationUtf8Bytes,
      record.toolResultUtf8Bytes,
      record.candidateCount,
      record.retainedCount,
      record.tokenCount,
      record.elapsedMs,
      record.mcpCallElapsedMs,
    ];
    if (counters.some((value) => value != null && !validCounter(value))) {
      throw new Error('BROWSER_PAYLOAD_USAGE_RECORD_INVALID');
    }
    if (
      record.tokenCountAccuracy != null &&
      !['exact', 'estimated', 'unavailable'].includes(record.tokenCountAccuracy)
    ) {
      throw new Error('BROWSER_PAYLOAD_USAGE_RECORD_INVALID');
    }
    const row: BrowserPayloadDocument = {
      _id: eventId,
      eventId,
      ...(tenantId ? { tenantId } : {}),
      userId,
      capabilityHubRunId: boundedString(record.capabilityHubRunId, 200) ?? null,
      assistantToolCallId: boundedString(record.assistantToolCallId, 200) ?? null,
      browserCallId: boundedString(record.browserCallId, 200) ?? null,
      serverName,
      toolName,
      metadataStatus: record.metadataStatus,
      variant: boundedString(record.variant, 80) ?? null,
      rawVisibleTextUtf8Bytes: optionalCounter(record.rawVisibleTextUtf8Bytes),
      rawDomHtmlUtf8Bytes: optionalCounter(record.rawDomHtmlUtf8Bytes),
      observationUtf8Bytes: optionalCounter(record.observationUtf8Bytes),
      toolResultUtf8Bytes: optionalCounter(record.toolResultUtf8Bytes),
      candidateCount: optionalCounter(record.candidateCount),
      retainedCount: optionalCounter(record.retainedCount),
      tokenCount: optionalCounter(record.tokenCount),
      tokenizer: boundedString(record.tokenizer, 80) ?? null,
      tokenCountAccuracy: record.tokenCountAccuracy ?? null,
      elapsedMs: optionalCounter(record.elapsedMs),
      mcpCallElapsedMs: optionalCounter(record.mcpCallElapsedMs),
      outcome: record.outcome,
      errorCode: boundedString(record.errorCode, 100) ?? null,
      recordedAt: record.recordedAt,
    };
    const collection = await getCollection();
    await collection.updateOne({ _id: eventId }, { $setOnInsert: row }, { upsert: true });
  }

  async function listBrowserPayloadUsage(
    query: BrowserPayloadUsageQuery,
  ): Promise<BrowserPayloadUsageSnapshot> {
    const tenantMatch = scopedTenantMatch(query.scope);
    if (
      !Number.isSafeInteger(query.page) ||
      query.page < 0 ||
      !Number.isSafeInteger(query.pageSize) ||
      query.pageSize < 1 ||
      query.pageSize > MAX_PAGE_SIZE ||
      Number.isNaN(query.from.getTime()) ||
      Number.isNaN(query.to.getTime()) ||
      query.to <= query.from
    ) {
      throw new Error('BROWSER_PAYLOAD_USAGE_QUERY_INVALID');
    }
    const filter: Record<string, unknown> = {
      ...tenantMatch,
      recordedAt: { $gte: query.from, $lt: query.to },
      ...(query.userId ? { userId: query.userId } : {}),
      ...(query.capabilityHubRunId ? { capabilityHubRunId: query.capabilityHubRunId } : {}),
      ...(query.outcome ? { outcome: query.outcome } : {}),
    };
    const collection = await getCollection();
    const offset = query.page * query.pageSize;
    const [events, eventCount, aggregate] = await Promise.all([
      collection
        .find(filter)
        .sort({ recordedAt: -1, _id: -1 })
        .skip(offset)
        .limit(query.pageSize + 1)
        .toArray(),
      collection.countDocuments(filter),
      collection
        .aggregate<{
          _id?: null;
          metadataPresent?: number;
          metadataMissing?: number;
          metadataInvalid?: number;
          success?: number;
          failure?: number;
          blocked?: number;
          unknown?: number;
          rawVisibleTextSum?: number;
          rawVisibleTextCount?: number;
          rawDomHtmlSum?: number;
          rawDomHtmlCount?: number;
          observationSum?: number;
          observationCount?: number;
          toolResultSum?: number;
          toolResultCount?: number;
          candidateSum?: number;
          candidateCount?: number;
          retainedSum?: number;
          retainedCount?: number;
          tokenSum?: number;
          tokenCountCount?: number;
          elapsedSum?: number;
          elapsedCount?: number;
          mcpCallElapsedSum?: number;
          mcpCallElapsedCount?: number;
        }>([
          { $match: filter },
          {
            $group: {
              _id: null,
              metadataPresent: { $sum: { $cond: [{ $eq: ['$metadataStatus', 'present'] }, 1, 0] } },
              metadataMissing: { $sum: { $cond: [{ $eq: ['$metadataStatus', 'missing'] }, 1, 0] } },
              metadataInvalid: { $sum: { $cond: [{ $eq: ['$metadataStatus', 'invalid'] }, 1, 0] } },
              success: { $sum: { $cond: [{ $eq: ['$outcome', 'success'] }, 1, 0] } },
              failure: { $sum: { $cond: [{ $eq: ['$outcome', 'failure'] }, 1, 0] } },
              blocked: { $sum: { $cond: [{ $eq: ['$outcome', 'blocked'] }, 1, 0] } },
              unknown: { $sum: { $cond: [{ $eq: ['$outcome', 'unknown'] }, 1, 0] } },
              rawVisibleTextSum: { $sum: { $ifNull: ['$rawVisibleTextUtf8Bytes', 0] } },
              rawVisibleTextCount: {
                $sum: { $cond: [{ $isNumber: '$rawVisibleTextUtf8Bytes' }, 1, 0] },
              },
              rawDomHtmlSum: { $sum: { $ifNull: ['$rawDomHtmlUtf8Bytes', 0] } },
              rawDomHtmlCount: { $sum: { $cond: [{ $isNumber: '$rawDomHtmlUtf8Bytes' }, 1, 0] } },
              observationSum: { $sum: { $ifNull: ['$observationUtf8Bytes', 0] } },
              observationCount: { $sum: { $cond: [{ $isNumber: '$observationUtf8Bytes' }, 1, 0] } },
              toolResultSum: { $sum: { $ifNull: ['$toolResultUtf8Bytes', 0] } },
              toolResultCount: { $sum: { $cond: [{ $isNumber: '$toolResultUtf8Bytes' }, 1, 0] } },
              candidateSum: { $sum: { $ifNull: ['$candidateCount', 0] } },
              candidateCount: { $sum: { $cond: [{ $isNumber: '$candidateCount' }, 1, 0] } },
              retainedSum: { $sum: { $ifNull: ['$retainedCount', 0] } },
              retainedCount: { $sum: { $cond: [{ $isNumber: '$retainedCount' }, 1, 0] } },
              tokenSum: { $sum: { $ifNull: ['$tokenCount', 0] } },
              tokenCountCount: { $sum: { $cond: [{ $isNumber: '$tokenCount' }, 1, 0] } },
              elapsedSum: { $sum: { $ifNull: ['$elapsedMs', 0] } },
              elapsedCount: { $sum: { $cond: [{ $isNumber: '$elapsedMs' }, 1, 0] } },
              mcpCallElapsedSum: { $sum: { $ifNull: ['$mcpCallElapsedMs', 0] } },
              mcpCallElapsedCount: { $sum: { $cond: [{ $isNumber: '$mcpCallElapsedMs' }, 1, 0] } },
            },
          },
        ])
        .toArray(),
    ]);
    const totals = aggregate[0] ?? {};
    const visibleEvents = events.slice(0, query.pageSize).map(toRow);
    return {
      period: { from: query.from.toISOString(), to: query.to.toISOString(), timeZone: 'UTC' },
      totals: {
        events: eventCount,
        metadataPresent: totals.metadataPresent ?? 0,
        metadataMissing: totals.metadataMissing ?? 0,
        metadataInvalid: totals.metadataInvalid ?? 0,
        success: totals.success ?? 0,
        failure: totals.failure ?? 0,
        blocked: totals.blocked ?? 0,
        unknown: totals.unknown ?? 0,
        rawVisibleTextUtf8Bytes: metricTotal(totals.rawVisibleTextSum, totals.rawVisibleTextCount),
        rawDomHtmlUtf8Bytes: metricTotal(totals.rawDomHtmlSum, totals.rawDomHtmlCount),
        observationUtf8Bytes: metricTotal(totals.observationSum, totals.observationCount),
        toolResultUtf8Bytes: metricTotal(totals.toolResultSum, totals.toolResultCount),
        candidateCount: metricTotal(totals.candidateSum, totals.candidateCount),
        retainedCount: metricTotal(totals.retainedSum, totals.retainedCount),
        tokenCount: metricTotal(totals.tokenSum, totals.tokenCountCount),
        elapsedMs: metricTotal(totals.elapsedSum, totals.elapsedCount),
        mcpCallElapsedMs: metricTotal(totals.mcpCallElapsedSum, totals.mcpCallElapsedCount),
      },
      events: visibleEvents,
      page: query.page,
      pageSize: query.pageSize,
      hasMore: offset + visibleEvents.length < eventCount,
    };
  }

  return { recordBrowserPayloadUsage, listBrowserPayloadUsage };
}
