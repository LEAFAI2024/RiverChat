import type { MemoryCoreCaptureRefs } from '@librechat/data-schemas';
import type { TencentMemoryRuntime } from './runtime';

export interface MemoryCoreCompletionInput extends MemoryCoreCaptureRefs {
  runtime?: TencentMemoryRuntime;
  temporary: boolean;
  unfinished: boolean;
  error: boolean;
  compaction: boolean;
  /** Private Email output must not enter the unclassified automatic Memory sink. */
  privateEmailContentRead?: boolean;
  report: (event: { code: string; state: 'failed' | 'queued' | 'ineligible' }) => void;
}

/** Called only after the host proves terminal message persistence and conversation ownership. */
export async function captureCompletedTencentTurn(input: MemoryCoreCompletionInput): Promise<void> {
  if (
    !input.runtime ||
    input.temporary ||
    input.unfinished ||
    input.error ||
    input.compaction ||
    input.privateEmailContentRead === true
  )
    return;
  const result = await input.runtime.capture({
    conversationId: input.conversationId,
    userMessageId: input.userMessageId,
    responseMessageId: input.responseMessageId,
  });
  if (result.status === 'unavailable') {
    input.report({ code: result.code, state: 'failed' });
    return;
  }
  if (result.status === 'ineligible') {
    input.report({ code: 'MEMORY_CAPTURE_SOURCE_INELIGIBLE', state: 'ineligible' });
    return;
  }
  if (result.status !== 'queued') return;
  input.report({ code: 'MEMORY_CAPTURE_QUEUED', state: 'queued' });
  // The source reference is already durable. Network delivery must not delay
  // publication of the user's completed chat response; failed work stays retryable.
  void input.runtime.drain().then(
    (outcome) => {
      if (outcome.failed > 0)
        input.report({ code: 'MEMORY_CAPTURE_DELIVERY_FAILED', state: 'failed' });
    },
    () => input.report({ code: 'MEMORY_CAPTURE_DELIVERY_FAILED', state: 'failed' }),
  );
}
