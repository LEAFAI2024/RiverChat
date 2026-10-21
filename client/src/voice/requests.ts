import { VoiceTurnError } from '@leaf/voice-text-bridge';
import type { VoiceTextBridge, TurnRequest } from '@leaf/voice-text-bridge';
import type { TAskFunction } from '~/common';
import type { Generation } from './turn';
import { attachNativeVoice, watchNativeVoiceAnswer } from './native';
import { submitVoiceText } from './submit';
import { createVoiceTrace } from './trace';
import { createVoiceTurn } from './turn';

type Bridge = Pick<VoiceTextBridge, 'accept' | 'delta' | 'complete' | 'fail' | 'reject'>;

function createGenerationRef(requestId: string, generation: Generation): string {
  if (
    !requestId.trim() ||
    requestId.length > 64 ||
    !Number.isSafeInteger(generation.generationCreatedAt) ||
    generation.generationCreatedAt <= 0 ||
    !Number.isSafeInteger(generation.partIndex) ||
    generation.partIndex < 0
  ) {
    throw new Error('VOICE_GENERATION_REFERENCE_INVALID');
  }
  const reference = `${requestId}:${generation.generationCreatedAt}:${generation.partIndex}`;
  if (reference.length > 128) throw new Error('VOICE_GENERATION_REFERENCE_INVALID');
  return reference;
}

/** Pending End retains the exact start observer until the server identity arrives. */
export function createVoiceRequests({
  index,
  conversationId,
  ask,
  bridge: transport,
  cancelNative,
  onError,
  timeoutMs,
  isNativeReady,
  onRequestActive,
}: {
  index: number;
  conversationId: string;
  ask: TAskFunction;
  bridge: Bridge;
  cancelNative: (
    generation: Pick<Generation, 'conversationId' | 'generationCreatedAt'>,
  ) => Promise<void>;
  onError: (error: Error) => void;
  timeoutMs: number;
  isNativeReady?: () => boolean;
  onRequestActive?: (requestId: string | undefined, clearedRequestId?: string) => void;
}) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000)
    throw new Error('VOICE_REQUEST_TIMEOUT_INVALID');
  let active = true;
  let nativeReady = true;
  let pendingSubmit: (() => Promise<void>) | undefined;
  const retiring = new Set<Promise<void>>();
  const cancellations = new Set<Promise<void>>();
  let nativeAbortUnconfirmed = false;
  let admitting = false;
  const trackTerminal = (operation: Promise<void>) => {
    retiring.add(operation);
    void operation.then(
      () => retiring.delete(operation),
      () => retiring.delete(operation),
    );
    return operation;
  };
  const trackCancellation = (operation: Promise<void>) => {
    cancellations.add(operation);
    void operation.then(
      () => cancellations.delete(operation),
      () => cancellations.delete(operation),
    );
    return trackTerminal(operation);
  };
  let current:
    | {
        id: string;
        cancel: (engineInitiated: boolean) => Promise<void>;
      }
    | undefined;

  const onTurn = async (request: TurnRequest) => {
    const trace = createVoiceTrace(request, transport);
    const bridge = trace.bridge;
    const reportError = (error: Error) => {
      trace.finish('native_failed', error);
      onError(error);
    };
    if (!active) return;
    if (
      request.platform_context_ref !== conversationId ||
      current ||
      admitting ||
      nativeAbortUnconfirmed
    ) {
      await bridge.reject(request.request_id, 'PLATFORM_UNAVAILABLE');
      return;
    }
    admitting = true;
    if (cancellations.size) await Promise.allSettled([...cancellations]);
    if (!active) {
      admitting = false;
      return;
    }
    if (current || nativeAbortUnconfirmed) {
      admitting = false;
      await bridge.reject(request.request_id, 'PLATFORM_UNAVAILABLE');
      return;
    }
    admitting = false;
    let cancelled = false;
    let submitted = false;
    let startDenied = false;
    let engineCancelled = false;
    let epoch: number | undefined;
    let turn: ReturnType<typeof createVoiceTurn> | undefined;
    let detachTurn: (() => void) | undefined;
    let cancellation: Promise<void> | undefined;
    const cancelGeneration = async (
      generation: Pick<Generation, 'conversationId' | 'generationCreatedAt'>,
    ) => {
      try {
        await cancelNative(generation);
      } catch (cause) {
        nativeAbortUnconfirmed = true;
        const error = new VoiceTurnError('VOICE_NATIVE_CANCELLATION_FAILED', request.request_id);
        error.cause = cause;
        throw error;
      }
    };
    let resolveStart: (value: number) => void = () => {
      throw new Error('VOICE_START_NOT_INITIALIZED');
    };
    let rejectStart: (error: Error) => void = () => {
      throw new Error('VOICE_START_NOT_INITIALIZED');
    };
    const started = new Promise<number>((resolve, reject) => {
      resolveStart = resolve;
      rejectStart = reject;
    });
    // A timeout is observed immediately, even if no End is requested.
    void started.catch(reportError);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const detachPending = watchNativeVoiceAnswer(index, {
      conversationId,
      clientRequestId: request.request_id,
      onError: reportError,
      onStarted: (_conversationId, serverEpoch) => {
        clearTimeout(timer);
        epoch = serverEpoch;
        trace.mark('native.started');
        resolveStart(serverEpoch);
      },
      onTerminal: () => {
        void owned.cancel(false, true).catch(reportError);
      },
      onStartDenied: () => {
        if (epoch != null) return;
        startDenied = true;
        clearTimeout(timer);
        rejectStart(new VoiceTurnError('VOICE_NATIVE_START_DENIED', request.request_id));
        void owned.cancel(false).catch(reportError);
      },
      onAnswer: (generation) => {
        if (cancelled || !active) return;
        clearTimeout(timer);
        const generationRef = createGenerationRef(request.request_id, generation);
        trace.mark('native.main_answer_bound', {
          response_message_id: generation.responseMessageId,
          generation_created_at: generation.generationCreatedAt,
        });
        turn = createVoiceTurn({
          requestId: request.request_id,
          generationRef,
          generation,
          bridge: {
            ...bridge,
            complete: (id) => {
              // The SDK releases admission before its terminal send settles.
              if (current === owned) current = undefined;
              return trackTerminal(bridge.complete(id));
            },
          },
          cancelNative: cancelGeneration,
        });
        detachTurn = attachNativeVoice(index, {
          generation,
          turn,
          onError: reportError,
          onTerminal: () => {
            if (current === owned) current = undefined;
          },
        });
        void turn.ready.catch(reportError);
      },
    });
    const owned = {
      id: request.request_id,
      cancel: (engineInitiated: boolean, nativeAlreadyStopping = false) => {
        cancelled = true;
        engineCancelled ||= engineInitiated;
        if (cancellation) return cancellation;
        trace.mark('native.cancel_start', {
          bridge_callback_initiated: engineCancelled,
          native_already_stopping: nativeAlreadyStopping,
        });
        if (pendingSubmit === submit) pendingSubmit = undefined;
        if (!submitted) {
          startDenied = true;
          rejectStart(new VoiceTurnError('VOICE_TURN_CANCELLED', request.request_id));
        }
        // Fence callbacks and free the slot synchronously, without waiting for
        // the old HTTP abort. Keep its pending start observer for exact cleanup.
        detachTurn?.();
        if (current === owned) {
          current = undefined;
          onRequestActive?.(undefined, owned.id);
        }
        cancellation = (async () => {
          try {
            // Off closes the Room concurrently; do not send terminal text into its disposed bridge.
            if (turn) await turn.cancel(engineCancelled || !active, nativeAlreadyStopping);
            else {
              let exactEpoch: number;
              try {
                exactEpoch = epoch ?? (await started);
              } catch (error) {
                if (!startDenied) throw error;
                if (!engineCancelled && active)
                  await bridge.reject(request.request_id, 'PLATFORM_ERROR');
                return;
              }
              if (!nativeAlreadyStopping)
                await cancelGeneration({ conversationId, generationCreatedAt: exactEpoch });
              if (!engineCancelled && active) await bridge.reject(request.request_id, 'CANCELLED');
            }
            trace.finish('native.cancel_complete');
          } catch (error) {
            trace.finish('native.cancel_failed', error);
            throw error;
          } finally {
            clearTimeout(timer);
            detachPending();
            detachTurn?.();
            if (current === owned) current = undefined;
          }
        })();
        return trackCancellation(cancellation);
      },
    };
    current = owned;
    onRequestActive?.(owned.id);
    const submit = async () => {
      if (cancelled || !active || current !== owned) return;
      submitted = true;
      timer = setTimeout(() => {
        detachPending();
        rejectStart(new Error('VOICE_NATIVE_START_UNCONFIRMED'));
      }, timeoutMs);
      try {
        trace.mark('native.submit_start');
        submitVoiceText(ask, request.text, conversationId, request.request_id);
        trace.mark('native.submit_returned');
      } catch (error) {
        clearTimeout(timer);
        detachPending();
        const failure = error instanceof Error ? error : new Error('VOICE_SUBMISSION_FAILED');
        rejectStart(failure);
        if (current === owned) {
          current = undefined;
          onRequestActive?.(undefined, owned.id);
        }
        await bridge.reject(request.request_id, 'PLATFORM_ERROR');
        if (failure instanceof VoiceTurnError && failure.message === 'VOICE_SUBMISSION_REFUSED')
          return;
        throw error;
      }
    };
    if (isNativeReady ? isNativeReady() : nativeReady) await submit();
    else {
      trace.mark('native.waiting_for_submission_ready');
      pendingSubmit = submit;
    }
  };
  return {
    onTurn,
    setNativeReady: (ready: boolean) => {
      nativeReady = ready;
      if (!ready || !active || !pendingSubmit || (isNativeReady && !isNativeReady())) return;
      const submit = pendingSubmit;
      pendingSubmit = undefined;
      void submit().catch(onError);
    },
    onCancel: (requestId: string) =>
      current?.id === requestId ? current.cancel(true) : Promise.resolve(),
    close: () => {
      active = false;
      if (current) current.cancel(false);
      return Promise.all([...retiring]).then(() => {
        if (nativeAbortUnconfirmed) throw new Error('VOICE_NATIVE_CANCELLATION_FAILED');
      });
    },
  };
}
