import { z } from 'zod';
import { useQuery } from '@tanstack/react-query';
import { adminErrorLogs, QueryKeys, request } from 'librechat-data-provider';
import type { AdminErrorLogPage, AdminErrorLogQuery } from 'librechat-data-provider';

const timestampSchema = z.string().datetime({ offset: true });
const recordSchema = z
  .object({
    timestamp: timestampSchema,
    source: z.string().min(1).max(40),
    errorName: z.string().min(1).max(80),
    errorCode: z.string().max(100).nullable(),
    requestId: z.string().max(128).nullable(),
  })
  .strict();
const pageSchema = z
  .object({
    records: z.array(recordSchema).max(100),
    total: z.number().int().nonnegative().safe(),
    limit: z.number().int().positive().safe().max(100),
    offset: z.number().int().nonnegative().safe().max(1000),
    retentionDays: z.number().int().positive().safe().max(14),
    rawDetailsExposed: z.literal(false),
  })
  .strict();

export function validateAdminErrorLogPage(response: unknown): AdminErrorLogPage {
  return pageSchema.parse(response);
}

export function useAdminErrorLogs(query: AdminErrorLogQuery) {
  return useQuery<AdminErrorLogPage, Error>(
    [QueryKeys.adminErrorLogs, query],
    async () => validateAdminErrorLogPage(await request.get(adminErrorLogs(query))),
    { retry: false, keepPreviousData: true },
  );
}
