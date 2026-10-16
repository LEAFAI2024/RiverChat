import type { VoiceTextBridge } from '@leaf/voice-text-bridge';
import { VoiceTurnError } from '@leaf/voice-text-bridge';
import { createAnswerForwarder } from './answer';

export type Generation = Readonly<{
  conversationId: string;
  generationCreatedAt: number;
  responseMessageId: string;
  partIndex: number;
}>;
type Bridge = Pick<VoiceTextBridge, 'accept' | 'delta' | 'complete' | 'fail' | 'reject'>;

/** Created only after native start acknowledges the exact generation and main-answer part. */
export function createVoiceTurn({
  requestId,
  generationRef,
  generation,
  bridge,
  cancelNative,
}: {
  requestId: string;
  generationRef: string;
  generation: Generation;
  bridge: Bridge;
  cancelNative: (generation: Generation) => Promise<void>;
}) {
  if (
    !requestId.trim() ||
    !generationRef.trim() ||
    !generation.conversationId.trim() ||
    !generation.responseMessageId.trim() ||
    !Number.isSafeInteger(generation.generationCreatedAt) ||
    generation.generationCreatedAt <= 0 ||
    !Number.isSafeInteger(generation.partIndex) ||
    generation.partIndex < 0
  )
    throw new Error('VOICE_GENERATION_INVALID');
  const bound = Object.freeze({ ...generation });
  let state: 'active' | 'completing' | 'completed' | 'cancelled' | 'failed' = 'active';
  let termination: Promise<void> | undefined;
  let completion: Promise<void> | undefined;
  let terminalSendStarted = false;
  let engineCancelled = false;
  let acceptanceSent = false;
  let acceptanceStarted = false;
  let acceptanceError: unknown;
  const accepted = Promise.resolve()
    .then(() => {
      if (state !== 'active') throw new Error('VOICE_TURN_NOT_ACTIVE');
      acceptanceStarted = true;
      return bridge.accept(requestId, generationRef);
    })
    .then(
      () => true,
      (error: unknown) => {
        acceptanceError = error;
        return false;
      },
    );
  const answer = createAnswerForwarder(async (text) => {
    if (!(await accepted))
      throw acceptanceError instanceof Error
        ? acceptanceError
        : new Error('VOICE_ACCEPTANCE_FAILED');
    if (state !== 'active' && state !== 'completing')
      throw new VoiceTurnError('VOICE_TURN_CANCELLED', requestId, generationRef);
    await bridge.delta(requestId, text);
  });
  const cancelledError = (error: unknown) => {
    if (
      (engineCancelled || termination != null) &&
      error instanceof Error &&
      ['VOICE_ANSWER_CLOSED', 'VOICE_TURN_NOT_ACTIVE', 'VOICE_TURN_CANCELLED'].includes(
        error.message,
      )
    )
      return new VoiceTurnError('VOICE_TURN_CANCELLED', requestId, generationRef);
    return error;
  };
  const matches = (value: Generation) =>
    value.conversationId === bound.conversationId &&
    value.generationCreatedAt === bound.generationCreatedAt &&
    value.responseMessageId === bound.responseMessageId &&
    value.partIndex === bound.partIndex;
  const isCorrelatedTerminal = (error: unknown) =>
    error instanceof VoiceTurnError &&
    error.requestId === requestId &&
    error.generationRef === generationRef &&
    ['VOICE_TURN_CANCELLED', 'STALE_TURN_REJECTED', 'TERMINAL_TURN_REJECTED'].includes(
      error.message,
    );
  const terminate = (
    reason: 'cancelled' | 'failed',
    engineInitiated = false,
    nativeAlreadyStopping = false,
  ) => {
    engineCancelled ||= engineInitiated;
    if (termination) return termination;
    if (state === 'completed') return Promise.reject(new Error('VOICE_TURN_COMPLETED'));
    state = reason;
    answer.close();
    termination = Promise.allSettled([
      Promise.resolve().then(() => {
        if (!nativeAlreadyStopping) return cancelNative(bound);
      }),
      (async () => {
        // The SDK deletes an Engine-cancelled turn before invoking onCancel.
        const success = await accepted;
        if (engineCancelled) return;
        if (!success) {
          if (!acceptanceStarted) await bridge.reject(requestId, 'CANCELLED');
          return;
        }
        await Promise.allSettled([answer.drain()]);
        if (engineCancelled) return;
        await bridge.fail(requestId, reason === 'cancelled' ? 'CANCELLED' : 'PLATFORM_ERROR');
      })(),
    ]).then((results) => {
      if (
        results[0].status === 'fulfilled' &&
        results[1].status === 'rejected' &&
        isCorrelatedTerminal(results[1].reason)
      )
        throw results[1].reason;
      if (results[0].status === 'rejected' && results[1].status === 'fulfilled') {
        if (results[0].reason instanceof VoiceTurnError) throw results[0].reason;
        if (reason === 'cancelled') {
          const error = new VoiceTurnError(
            'VOICE_NATIVE_CANCELLATION_FAILED',
            requestId,
            generationRef,
          );
          error.cause = results[0].reason;
          throw error;
        }
      }
      const failures = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      );
      if (failures.length) throw new AggregateError(failures, 'VOICE_TURN_TERMINATION_FAILED');
    });
    return termination;
  };
  const ready = accepted.then(async (success) => {
    if (!success) {
      await terminate('failed');
      if (!acceptanceStarted)
        throw new VoiceTurnError('VOICE_TURN_CANCELLED', requestId, generationRef);
      throw cancelledError(
        acceptanceError instanceof Error ? acceptanceError : new Error('VOICE_ACCEPTANCE_FAILED'),
      );
    }
    if (state !== 'active') {
      await termination;
      throw new VoiceTurnError('VOICE_TURN_CANCELLED', requestId, generationRef);
    }
    acceptanceSent = true;
  });
  const live = async (value: Generation, cumulative: string) => {
    if (!matches(value)) throw new Error('VOICE_GENERATION_MISMATCH');
    if (state !== 'active')
      throw new VoiceTurnError('VOICE_TURN_NOT_ACTIVE', requestId, generationRef);
    try {
      await answer.append(cumulative);
    } catch (error) {
      await terminate('failed');
      throw cancelledError(error);
    }
  };
  const finish = async (value: Generation, persisted: boolean) => {
    if (!matches(value)) throw new Error('VOICE_GENERATION_MISMATCH');
    if (state !== 'active')
      throw new VoiceTurnError('VOICE_TURN_NOT_ACTIVE', requestId, generationRef);
    if (!acceptanceSent) throw new Error('VOICE_TURN_NOT_ACTIVE');
    if (!persisted) {
      await terminate('failed');
      throw new VoiceTurnError('VOICE_TURN_NOT_PERSISTED', requestId, generationRef);
    }
    state = 'completing';
    try {
      if (!(await accepted)) throw new Error('VOICE_ACCEPTANCE_FAILED');
      await answer.drain();
      if (state !== 'completing') throw new Error('VOICE_TURN_NOT_ACTIVE');
      if (!answer.hasDelivered())
        throw new VoiceTurnError('VOICE_ANSWER_EMPTY', requestId, generationRef);
      terminalSendStarted = true;
      await bridge.complete(requestId);
      if (state !== 'completing') throw new Error('VOICE_TURN_NOT_ACTIVE');
      state = 'completed';
      answer.close();
    } catch (error) {
      const remoteTerminal =
        error instanceof VoiceTurnError &&
        error.requestId === requestId &&
        error.generationRef === generationRef &&
        ['STALE_TURN_REJECTED', 'TERMINAL_TURN_REJECTED'].includes(error.message);
      await terminate('failed', remoteTerminal, remoteTerminal);
      throw cancelledError(error);
    }
  };
  return {
    ready,
    live,
    complete: (value: Generation, persisted: boolean) => {
      if (completion) return Promise.reject(new Error('VOICE_TURN_NOT_ACTIVE'));
      completion = finish(value, persisted);
      return completion;
    },
    cancel: (engineInitiated = false, nativeAlreadyStopping = false) => {
      engineCancelled ||= engineInitiated;
      if (terminalSendStarted && completion) {
        return completion.then(() => {
          if (engineInitiated) return;
          throw new Error('VOICE_TURN_COMPLETED');
        });
      }
      return terminate('cancelled', engineInitiated, nativeAlreadyStopping);
    },
  };
}
