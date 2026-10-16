import { ContentTypes } from 'librechat-data-provider';
import type { TMessage } from 'librechat-data-provider';
import type { Generation, createVoiceTurn } from './turn';

type Registration = {
  generation: Generation;
  turn: ReturnType<typeof createVoiceTurn>;
  onError: (error: Error) => void;
  onTerminal?: () => void;
};
const registrations = new Map<number, Registration>();
type PendingAnswer = {
  conversationId: string;
  clientRequestId: string;
  onAnswer: (generation: Generation) => void;
  onError: (error: Error) => void;
  onStarted?: (conversationId: string, generationCreatedAt: number) => void;
  onStartDenied?: () => void;
  generationCreatedAt?: number;
  onTerminal?: () => void;
};
// Retiring requests may still be waiting for their exact server epoch while a
// new request starts. Never replace that old observer with the current one.
const pendingAnswers = new Map<number, Map<string, PendingAnswer>>();
function pendingFor(index: number, requestId?: string) {
  return requestId == null ? undefined : pendingAnswers.get(index)?.get(requestId);
}
function removePending(index: number, pending: PendingAnswer) {
  const pane = pendingAnswers.get(index);
  if (pane?.get(pending.clientRequestId) !== pending) return;
  pane.delete(pending.clientRequestId);
  if (!pane.size) pendingAnswers.delete(index);
}

export function acknowledgeNativeVoiceStart(
  index: number,
  conversationId: string | null | undefined,
  clientRequestId: string | undefined,
  generationCreatedAt: number | null | undefined,
) {
  const pending = pendingFor(index, clientRequestId);
  if (
    !pending ||
    typeof conversationId !== 'string' ||
    pending.conversationId !== conversationId ||
    pending.clientRequestId !== clientRequestId ||
    generationCreatedAt == null ||
    !Number.isSafeInteger(generationCreatedAt) ||
    generationCreatedAt <= 0
  )
    return;
  try {
    if (pending.generationCreatedAt != null) {
      if (pending.generationCreatedAt !== generationCreatedAt)
        throw new Error('VOICE_NATIVE_GENERATION_MISMATCH');
      return;
    }
    pending.generationCreatedAt = generationCreatedAt;
    pending.onStarted?.(conversationId, generationCreatedAt);
  } catch (error) {
    pending.onError(error instanceof Error ? error : new Error('VOICE_NATIVE_START_FAILED'));
  }
}

/** End only the voice wait; native terminal/review events own the platform job. */
export function endPendingNativeVoice(
  index: number,
  conversationId: string | null | undefined,
  clientRequestId: string | undefined,
  generationCreatedAt: number | undefined,
) {
  const pending = pendingFor(index, clientRequestId);
  if (
    !pending ||
    pending.conversationId !== conversationId ||
    pending.generationCreatedAt == null ||
    pending.generationCreatedAt !== generationCreatedAt
  )
    return;
  removePending(index, pending);
  pending.onTerminal?.();
}

export function watchNativeVoiceAnswer(index: number, pending: PendingAnswer) {
  const pane = pendingAnswers.get(index) ?? new Map<string, PendingAnswer>();
  if (pane.has(pending.clientRequestId) || registrations.has(index)) {
    throw new Error('VOICE_PANE_ALREADY_BOUND');
  }
  if (pane.size >= 8) throw new Error('VOICE_PENDING_REQUEST_LIMIT');
  pane.set(pending.clientRequestId, pending);
  pendingAnswers.set(index, pane);
  return () => {
    removePending(index, pending);
  };
}

/** Only a definite 4xx admission refusal proves that no native generation exists to cancel. */
export function acknowledgeNativeVoiceStartDenied(
  index: number,
  conversationId: string | null | undefined,
  clientRequestId: string | undefined,
) {
  const pending = pendingFor(index, clientRequestId);
  if (
    !pending ||
    pending.conversationId !== conversationId ||
    pending.clientRequestId !== clientRequestId
  )
    return;
  removePending(index, pending);
  try {
    pending.onStartDenied?.();
  } catch (error) {
    pending.onError(error instanceof Error ? error : new Error('VOICE_NATIVE_DENIAL_FAILED'));
  }
}

export function needsNativeVoiceAnswer(index: number, clientRequestId?: string) {
  return pendingFor(index, clientRequestId) != null;
}

export function acknowledgeNativeVoiceAnswer(
  index: number,
  conversationId: string | null | undefined,
  clientRequestId: string | undefined,
  generationCreatedAt: number | undefined,
  answers: { responseMessageId: string; partIndex: number }[] | undefined,
) {
  const pending = pendingFor(index, clientRequestId);
  if (
    !pending ||
    typeof conversationId !== 'string' ||
    pending.clientRequestId !== clientRequestId ||
    pending.conversationId !== conversationId ||
    generationCreatedAt == null ||
    !Number.isSafeInteger(generationCreatedAt) ||
    generationCreatedAt <= 0 ||
    !answers?.length
  )
    return;
  try {
    if (pending.generationCreatedAt != null && pending.generationCreatedAt !== generationCreatedAt)
      throw new Error('VOICE_NATIVE_GENERATION_MISMATCH');
    removePending(index, pending);
    pending.onAnswer({ conversationId, generationCreatedAt, ...answers[0] });
  } catch (error) {
    pending.onError(error instanceof Error ? error : new Error('VOICE_NATIVE_ACK_FAILED'));
  }
}

/** Session owner must register only an acknowledged native generation and verified main-answer part. */
export function attachNativeVoice(index: number, registration: Registration) {
  if (registrations.has(index)) throw new Error('VOICE_PANE_ALREADY_BOUND');
  registrations.set(index, registration);
  return () => {
    if (registrations.get(index) === registration) registrations.delete(index);
  };
}

function matching(index: number, conversationId: string | null | undefined, epoch?: number) {
  const registration = registrations.get(index);
  if (!registration) return;
  if (
    registration.generation.conversationId !== conversationId ||
    registration.generation.generationCreatedAt !== epoch
  )
    return;
  return registration;
}

function observe(registration: Registration, operation: Promise<void>) {
  void operation.catch((error: Error) => registration.onError(error));
}

function finalAnswerText(message: TMessage, partIndex: number) {
  const part = message.content?.[partIndex];
  if (part?.type !== ContentTypes.TEXT || part.phase !== 'final_answer') return;
  const text = typeof part.text === 'string' ? part.text : part.text?.value;
  return typeof text === 'string' ? text : undefined;
}

export function forwardNativeVoice(
  index: number,
  conversationId: string | null | undefined,
  epoch: number | undefined,
  getMessages: () => TMessage[] | undefined,
  flush?: () => void,
) {
  const registration = matching(index, conversationId, epoch);
  if (!registration) return;
  flush?.();
  const message = getMessages()?.find(
    (item) => item.messageId === registration.generation.responseMessageId,
  );
  if (
    !message ||
    message.conversationId !== conversationId ||
    message.isCreatedByUser ||
    message.error
  )
    return;
  const text = finalAnswerText(message, registration.generation.partIndex);
  if (text == null) return;
  observe(registration, registration.turn.live(registration.generation, text));
}

export function finishNativeVoice(
  index: number,
  conversationId: string | null | undefined,
  epoch: number | undefined,
  response: TMessage | undefined,
  persisted: boolean,
) {
  const registration = matching(index, conversationId, epoch);
  if (!registration) return;
  registrations.delete(index);
  const completed =
    persisted &&
    response?.messageId === registration.generation.responseMessageId &&
    response.conversationId === conversationId &&
    !response.isCreatedByUser &&
    !response.error &&
    !response.unfinished;
  const finalText =
    completed && response
      ? finalAnswerText(response, registration.generation.partIndex)
      : undefined;
  observe(
    registration,
    registration.turn.ready
      .then(async () => {
        if (finalText != null) await registration.turn.live(registration.generation, finalText);
        await registration.turn.complete(registration.generation, completed);
      })
      .finally(registration.onTerminal),
  );
}

export function stopNativeVoice(
  index: number,
  conversationId: string | null | undefined,
  epoch?: number,
  nativeAlreadyStopping = false,
) {
  const registration = matching(index, conversationId, epoch);
  if (!registration) return;
  registrations.delete(index);
  observe(
    registration,
    registration.turn.cancel(false, nativeAlreadyStopping).finally(registration.onTerminal),
  );
}
