import { z } from 'zod';
import { request } from 'librechat-data-provider';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import type {
  WhatsAppSummarySettings,
  WhatsAppSummaryGeneration,
  WhatsAppDailySummary,
} from 'librechat-data-provider';
import { useWhatsAppOwnerScope, whatsappAccountUrl } from './whatsappConnection';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  });
const timestamp = z.string().datetime({ offset: true });
const reference = z.object({ chatId: z.string().min(1), messageId: z.string().min(1) }).strict();
const timeZone = z
  .string()
  .min(1)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value });
      return true;
    } catch (error) {
      if (error instanceof RangeError) return false;
      throw error;
    }
  }, 'WHATSAPP_TIME_ZONE_INVALID');
const summary = z
  .object({
    date,
    timeZone,
    state: z.enum(['current', 'stale']),
    text: z.string().nullable(),
    sourceHash: z.string().min(1),
    sourceRefs: z.array(reference.extend({ hash: z.string().min(1) })),
    citedRefs: z.array(reference),
    generatedAt: timestamp,
    provenance: z
      .object({
        kind: z.literal('ai_generated'),
        verified: z.literal(false),
        model: z.literal('gpt-4o'),
        promptVersion: z.literal('whatsapp-day-v1'),
        calls: z.number().int().nonnegative(),
        chunks: z.number().int().nonnegative(),
        messageCount: z.number().int().nonnegative(),
        coverage: z.literal('all_captured_messages_for_local_day'),
        mediaUnderstanding: z.literal(false),
      })
      .strict(),
  })
  .strict();
const settingsSchema = z
  .object({
    enabled: z.boolean(),
    revision: z.number().int().nonnegative().safe(),
    time: z.literal('22:00'),
    timeZone,
    enabledAt: timestamp.nullable(),
    nextDate: date.nullable(),
    lastError: z.string().nullable(),
  })
  .strict()
  .refine((value) => !value.enabled || (value.enabledAt !== null && value.nextDate !== null));

export function useWhatsAppSummarySettings(userId: string, accountId: string) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const url = `${whatsappAccountUrl(accountId)}/summary-settings`;
  const query = useQuery<WhatsAppSummarySettings, Error>(
    [...scope.key, 'summary-settings'],
    async () => {
      scope.check();
      const result = settingsSchema.parse(await request.get(url));
      scope.check();
      return result;
    },
    { enabled: scope.active, retry: false, cacheTime: 0 },
  );
  const mutation = useMutation<
    WhatsAppSummarySettings,
    Error,
    { enabled: boolean; expectedRevision: number }
  >(
    async (input) => {
      scope.check();
      const result = settingsSchema.parse(await request.patch(url, input));
      scope.check();
      if (result.enabled !== input.enabled || result.revision !== input.expectedRevision + 1)
        throw new Error('WHATSAPP_SUMMARY_SETTINGS_RESPONSE_INVALID');
      await scope.queryClient.invalidateQueries([...scope.key, 'summary-settings']);
      scope.check();
      return result;
    },
    { retry: false },
  );
  return { ...query, data: scope.active ? query.data : undefined, save: mutation };
}

export function useWhatsAppSummaries(userId: string, accountId: string) {
  const scope = useWhatsAppOwnerScope(userId, accountId);
  const url = `${whatsappAccountUrl(accountId)}/summaries`;
  const query = useInfiniteQuery<
    { items: WhatsAppDailySummary[]; nextCursor: string | null },
    Error
  >(
    [...scope.key, 'summaries'],
    async ({ pageParam }: { pageParam?: string }) => {
      scope.check();
      const result = z
        .object({ items: z.array(summary), nextCursor: z.string().min(1).nullable() })
        .strict()
        .parse(
          await request.get(`${url}${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`),
        );
      scope.check();
      if (pageParam && result.nextCursor === pageParam) throw new Error('WHATSAPP_CURSOR_INVALID');
      return result;
    },
    {
      enabled: scope.active,
      retry: false,
      cacheTime: 0,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    },
  );
  const generate = useMutation<WhatsAppSummaryGeneration, Error, string>(
    async (selectedDate) => {
      scope.check();
      const result = z
        .union([
          z.object({ outcome: z.enum(['generated', 'unchanged']), summary }).strict(),
          z.object({ outcome: z.literal('empty'), date, messageCount: z.literal(0) }).strict(),
        ])
        .parse(await request.post(url, { date: date.parse(selectedDate) }));
      scope.check();
      if ((result.outcome === 'empty' ? result.date : result.summary.date) !== selectedDate)
        throw new Error('WHATSAPP_SUMMARY_RESPONSE_INVALID');
      await scope.queryClient.invalidateQueries([...scope.key, 'summaries']);
      scope.check();
      return result;
    },
    { retry: false },
  );
  return { ...query, data: scope.active ? query.data : undefined, generate };
}
