import { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { adminBrowserPayloadUsage, QueryKeys, request } from 'librechat-data-provider';
import type { AdminBrowserPayloadUsageQuery } from 'librechat-data-provider';
import { useAuthContext } from '~/hooks/AuthContext';

const nullableText = z.string().nullable();
const nullableCount = z.number().int().nonnegative().nullable();
const metricTotalSchema = z.object({
  sum: nullableCount,
  measuredEvents: z.number().int().nonnegative(),
});
const eventSchema = z.object({
  eventId: z.string().min(1),
  tenantId: nullableText,
  userId: z.string().min(1),
  capabilityHubRunId: nullableText,
  assistantToolCallId: nullableText,
  browserCallId: nullableText,
  serverName: z.string(),
  toolName: z.string(),
  metadataStatus: z.enum(['present', 'missing', 'invalid']),
  variant: nullableText,
  rawVisibleTextUtf8Bytes: nullableCount,
  rawDomHtmlUtf8Bytes: nullableCount,
  observationUtf8Bytes: nullableCount,
  toolResultUtf8Bytes: nullableCount,
  candidateCount: nullableCount,
  retainedCount: nullableCount,
  tokenCount: nullableCount,
  tokenizer: nullableText,
  tokenCountAccuracy: z.enum(['exact', 'estimated', 'unavailable']).nullable(),
  elapsedMs: nullableCount,
  mcpCallElapsedMs: nullableCount,
  outcome: z.enum(['success', 'failure', 'blocked', 'unknown']),
  errorCode: nullableText,
  recordedAt: z.string().datetime({ offset: true }),
});
const snapshotSchema = z.object({
  period: z.object({ from: z.string(), to: z.string(), timeZone: z.literal('UTC') }),
  totals: z.object({
    events: z.number().int().nonnegative(),
    metadataPresent: z.number().int().nonnegative(),
    metadataMissing: z.number().int().nonnegative(),
    metadataInvalid: z.number().int().nonnegative(),
    success: z.number().int().nonnegative(),
    failure: z.number().int().nonnegative(),
    blocked: z.number().int().nonnegative(),
    unknown: z.number().int().nonnegative(),
    rawVisibleTextUtf8Bytes: metricTotalSchema,
    rawDomHtmlUtf8Bytes: metricTotalSchema,
    observationUtf8Bytes: metricTotalSchema,
    toolResultUtf8Bytes: metricTotalSchema,
    candidateCount: metricTotalSchema,
    retainedCount: metricTotalSchema,
    tokenCount: metricTotalSchema,
    elapsedMs: metricTotalSchema,
    mcpCallElapsedMs: metricTotalSchema,
  }),
  events: z.array(eventSchema),
  page: z.number().int().nonnegative(),
  pageSize: z.number().int().positive(),
  hasMore: z.boolean(),
});

export type AdminBrowserPayloadUsageSnapshot = z.infer<typeof snapshotSchema>;

export function useAdminBrowserPayloadUsage(query: AdminBrowserPayloadUsageQuery | undefined) {
  const { user } = useAuthContext();
  return useQuery<AdminBrowserPayloadUsageSnapshot, Error>(
    [QueryKeys.adminBrowserPayloadUsage, user?.id, query],
    async () => {
      if (!query) throw new Error('Browser payload usage query is not enabled.');
      return snapshotSchema.parse(await request.get(adminBrowserPayloadUsage(query)));
    },
    { enabled: query != null && user?.id != null, retry: false },
  );
}
