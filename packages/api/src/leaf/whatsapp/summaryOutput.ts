import { z } from 'zod';
import type {
  WhatsAppDailySummary,
  WhatsAppMessage,
  WhatsAppSummarySourceRef,
} from 'librechat-data-provider';
import type { SummaryModel } from './summaryModel';
import { FoundationError } from '../foundation/types';

/** Both personal archives and company summaries enforce the same model provenance and citations. */
export function createDailySummary(
  snapshot: { messages: WhatsAppMessage[]; sourceRefs: WhatsAppSummarySourceRef[]; hash: string },
  generated: Awaited<ReturnType<SummaryModel['summarize']>>,
  date: string,
  timeZone: string,
): WhatsAppDailySummary {
  const metrics = z
    .object({ calls: z.number().int().positive().max(64), chunks: z.number().int().positive() })
    .refine((value) => value.chunks <= value.calls)
    .safeParse({ calls: generated.calls, chunks: generated.chunks });
  if (!metrics.success) throw new FoundationError('WHATSAPP_SUMMARY_MODEL_OUTPUT_INVALID');
  const allowed = new Set(
    snapshot.sourceRefs.map((ref) => JSON.stringify([ref.chatId, ref.messageId])),
  );
  if (
    !generated.text.trim() ||
    !generated.citedRefs.length ||
    generated.citedRefs.some((ref) => !allowed.has(JSON.stringify([ref.chatId, ref.messageId])))
  )
    throw new FoundationError('WHATSAPP_SUMMARY_SOURCE_REF_INVALID');
  return {
    date,
    timeZone,
    state: 'current',
    text: generated.text,
    sourceHash: snapshot.hash,
    sourceRefs: snapshot.sourceRefs,
    citedRefs: generated.citedRefs,
    generatedAt: new Date().toISOString(),
    provenance: {
      kind: 'ai_generated',
      verified: false,
      model: 'gpt-6-luna',
      promptVersion: 'whatsapp-day-v1',
      calls: generated.calls,
      chunks: generated.chunks,
      messageCount: snapshot.messages.length,
      coverage: 'all_captured_messages_for_local_day',
      mediaUnderstanding: false,
      ...(generated.providerCalls?.length ? { providerCalls: generated.providerCalls } : {}),
    },
  };
}
