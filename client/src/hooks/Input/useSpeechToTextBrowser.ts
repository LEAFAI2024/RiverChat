// SpeechRecognition reads this global while its module is evaluated, not on microphone use.
import '~/polyfills/regeneratorRuntime';
import { useState, useCallback, useEffect, useRef } from 'react';
import { useRecoilState } from 'recoil';
import { useToastContext } from '@librechat/client';
import { useGetCustomConfigSpeechQuery } from 'librechat-data-provider/react-query';
import SpeechRecognitionImport, { useSpeechRecognition } from 'react-speech-recognition';
import { useLocalize } from '~/hooks';
import store from '~/store';

/** `abortListening` stays optional: it is not part of what makes a module a
 *  usable controller, so a build without it must still count as supported. */
type SpeechRecognitionController = Pick<
  typeof SpeechRecognitionImport,
  'startListening' | 'stopListening'
> &
  Partial<Pick<typeof SpeechRecognitionImport, 'abortListening'>> & {
    getRecognition?: () => EventTarget | null;
  };
type SpeechRecognitionModule = Partial<SpeechRecognitionController> & {
  default?: Partial<SpeechRecognitionController>;
};
type PendingCapture = { generation: number; takeId?: number };
type PendingStop = {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
const CJK_CHARACTER = /[\u2E80-\u2FFF\u3000-\u30FF\u3100-\u31FF\u3400-\u9FFF\uF900-\uFAFF]/u;
const STARTS_WITH_PUNCTUATION_OR_SYMBOL = /^[\p{P}\p{S}]/u;

const combineTranscriptParts = (
  finalTranscript: string | null,
  interimTranscript: string | null,
) => {
  const committed = finalTranscript?.trim() ?? '';
  const draft = interimTranscript?.trim() ?? '';
  if (!committed) return draft;
  if (!draft) return committed;

  if (draft.toLocaleLowerCase().startsWith(committed.toLocaleLowerCase())) {
    return draft;
  }
  if (committed.toLocaleLowerCase().startsWith(draft.toLocaleLowerCase())) {
    return committed;
  }

  const endsWithCjk = CJK_CHARACTER.test(committed.slice(-1));
  const startsWithCjkOrPunctuation =
    CJK_CHARACTER.test(draft.slice(0, 1)) || STARTS_WITH_PUNCTUATION_OR_SYMBOL.test(draft);
  const separator = endsWithCjk || startsWithCjkOrPunctuation ? '' : ' ';

  return `${committed}${separator}${draft}`;
};

const hasSpeechRecognitionController = (
  controller?: Partial<SpeechRecognitionController>,
): controller is SpeechRecognitionController =>
  typeof controller?.startListening === 'function' &&
  typeof controller.stopListening === 'function';

const abortNativeRecognition = (recognition: EventTarget | null) => {
  if (!recognition) return;
  if ('continuous' in recognition && typeof recognition.continuous === 'boolean') {
    recognition.continuous = false;
  }
  if ('abort' in recognition && typeof recognition.abort === 'function') {
    try {
      recognition.abort();
    } catch {
      console.error('[SpeechToText] Browser recognizer native abort failed');
    }
  }
};

const speechRecognitionModule = SpeechRecognitionImport as SpeechRecognitionModule;
const SpeechRecognition = hasSpeechRecognitionController(speechRecognitionModule)
  ? speechRecognitionModule
  : speechRecognitionModule.default;

const useSpeechToTextBrowser = (
  setText: (text: string, takeId?: number) => void,
  onTranscriptionComplete: (text: string, takeId?: number) => void,
  onTranscriptionSettled: (takeId?: number) => void,
  autoSendText: number,
) => {
  const localize = useLocalize();
  const { showToast } = useToastContext();
  const { data: speechConfig } = useGetCustomConfigSpeechQuery({ enabled: true });
  const sttExternal = Boolean(speechConfig?.sttExternal);

  const lastDisplayedTranscript = useRef<string | null>(null);
  const activeTakeIdRef = useRef<number | undefined>(undefined);
  const ownsRecordingRef = useRef(false);
  const pendingCaptureRef = useRef<PendingCapture | null>(null);
  const discardTranscriptUntilCaptureRef = useRef(false);
  const recognizerQuarantinedRef = useRef(false);
  const captureGenerationRef = useRef(0);
  const abortCompletionRef = useRef<Promise<void> | null>(null);
  const startCompletionRef = useRef<Promise<void> | null>(null);
  const detachAudioEventsRef = useRef<(() => void) | null>(null);
  const recognitionRef = useRef<EventTarget | null>(null);
  const pendingStopRef = useRef<PendingStop | null>(null);
  const stopRecordingRef = useRef<(() => Promise<void>) | null>(null);
  const inFlightStopRef = useRef<Promise<void> | null>(null);
  const capturePhaseRef = useRef<'idle' | 'starting' | 'capturing' | 'restarting' | 'stopping'>(
    'idle',
  );
  const timeoutRef = useRef<NodeJS.Timeout | null>();
  const [pendingCapture, setPendingCapture] = useState<PendingCapture | null>(null);
  const [capturePhase, setCapturePhase] = useState<
    'idle' | 'starting' | 'capturing' | 'restarting' | 'stopping'
  >('idle');
  const [languageSTT] = useRecoilState<string>(store.languageSTT);
  // The static value covers clients talking to a server that predates the config field.
  const configuredStopTimeoutMs = Number(speechConfig?.browserRestartStopTimeoutMs ?? 5000);
  const stopTimeoutMs =
    Number.isInteger(configuredStopTimeoutMs) &&
    configuredStopTimeoutMs >= 500 &&
    configuredStopTimeoutMs <= 30_000
      ? configuredStopTimeoutMs
      : 5000;

  const failStop = useCallback(() => {
    recognizerQuarantinedRef.current = true;
    discardTranscriptUntilCaptureRef.current = true;
    captureGenerationRef.current += 1;
    ownsRecordingRef.current = false;
    activeTakeIdRef.current = undefined;
    capturePhaseRef.current = 'idle';
    setCapturePhase('idle');
    abortNativeRecognition(recognitionRef.current);
    console.error('[SpeechToText] Browser recognizer could not stop cleanly');
  }, []);

  const {
    listening,
    finalTranscript,
    resetTranscript,
    interimTranscript,
    isMicrophoneAvailable,
    browserSupportsSpeechRecognition,
  } = useSpeechRecognition();
  const isListening = listening && capturePhase === 'capturing';
  const isListeningRef = useRef(listening);
  isListeningRef.current = listening;
  const resetTranscriptRef = useRef(resetTranscript);
  resetTranscriptRef.current = resetTranscript;

  useEffect(
    () => () => {
      captureGenerationRef.current += 1;
      pendingCaptureRef.current = null;
      if (pendingStopRef.current) clearTimeout(pendingStopRef.current.timer);
      pendingStopRef.current?.reject(new Error('VOICE_RECOGNIZER_UNMOUNTED'));
      pendingStopRef.current = null;
      detachAudioEventsRef.current?.();
      detachAudioEventsRef.current = null;
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      if (!ownsRecordingRef.current) return;
      ownsRecordingRef.current = false;
      activeTakeIdRef.current = undefined;
      try {
        if (hasSpeechRecognitionController(SpeechRecognition)) {
          const stopping =
            typeof SpeechRecognition.abortListening === 'function'
              ? SpeechRecognition.abortListening()
              : SpeechRecognition.stopListening();
          void Promise.resolve(stopping).catch(() => {
            console.error('[SpeechToText] Browser recognizer cleanup failed');
          });
        }
      } catch {
        console.error('[SpeechToText] Browser recognizer cleanup failed');
      }
      try {
        resetTranscriptRef.current();
      } catch {
        console.error('[SpeechToText] Browser transcript cleanup failed');
      }
    },
    [],
  );

  useEffect(() => {
    if (
      discardTranscriptUntilCaptureRef.current ||
      (finalTranscript == null && interimTranscript == null)
    ) {
      return;
    }

    const transcript = combineTranscriptParts(finalTranscript, interimTranscript);
    if (transcript === '' || lastDisplayedTranscript.current === transcript) {
      return;
    }

    setText(transcript, activeTakeIdRef.current);
    lastDisplayedTranscript.current = transcript;
  }, [setText, finalTranscript, interimTranscript]);

  useEffect(() => {
    if (
      discardTranscriptUntilCaptureRef.current ||
      finalTranscript == null ||
      finalTranscript === ''
    ) {
      return;
    }

    if (autoSendText < 0) {
      return;
    }

    const takeId = activeTakeIdRef.current;
    const captureGeneration = captureGenerationRef.current;
    const transcript = combineTranscriptParts(finalTranscript, interimTranscript);
    timeoutRef.current = setTimeout(() => {
      if (
        captureGenerationRef.current !== captureGeneration ||
        discardTranscriptUntilCaptureRef.current
      ) {
        return;
      }
      onTranscriptionComplete(transcript, takeId);
      resetTranscript();
      lastDisplayedTranscript.current = null;
      timeoutRef.current = null;
    }, autoSendText * 1000);

    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, [autoSendText, finalTranscript, interimTranscript, onTranscriptionComplete, resetTranscript]);

  /**
   * The recognizer's final result lands in `useSpeechRecognition`'s reducer before
   * `stopListening` resolves, but reaches `setText` only through the effect above.
   * Settling from an effect declared after it, off a state update queued behind that
   * result, keeps the take busy until the final transcript is in the composer.
   */
  const [stoppedTake, setStoppedTake] = useState<{ takeId?: number } | null>(null);
  useEffect(() => {
    if (stoppedTake == null) {
      return;
    }
    setStoppedTake(null);
    ownsRecordingRef.current = false;
    activeTakeIdRef.current = undefined;
    onTranscriptionSettled(stoppedTake.takeId);
  }, [stoppedTake, onTranscriptionSettled]);

  useEffect(() => {
    if (pendingCapture == null || abortCompletionRef.current != null) return;

    if (captureGenerationRef.current !== pendingCapture.generation) {
      pendingCaptureRef.current = null;
      setPendingCapture(null);
      return;
    }

    // The recognizer has no source ID; wait until the cancelled take is reset
    // before assigning any late transcript callback to the next take.
    if (finalTranscript !== '' || interimTranscript !== '' || recognizerQuarantinedRef.current) {
      return;
    }

    if (!hasSpeechRecognitionController(SpeechRecognition)) {
      pendingCaptureRef.current = null;
      setPendingCapture(null);
      discardTranscriptUntilCaptureRef.current = true;
      return;
    }

    pendingCaptureRef.current = null;
    setPendingCapture(null);
    discardTranscriptUntilCaptureRef.current = false;
    activeTakeIdRef.current = pendingCapture.takeId;
    lastDisplayedTranscript.current = null;
    ownsRecordingRef.current = true;

    let recognition: EventTarget | null | undefined;
    try {
      recognition = SpeechRecognition?.getRecognition?.();
    } catch {
      console.error('[SpeechToText] Browser audio-start observation failed');
    }
    if (
      !recognition ||
      typeof recognition.addEventListener !== 'function' ||
      typeof recognition.removeEventListener !== 'function'
    ) {
      ownsRecordingRef.current = false;
      activeTakeIdRef.current = undefined;
      discardTranscriptUntilCaptureRef.current = true;
      setCapturePhase('idle');
      console.error('[SpeechToText] Browser audio-start observation unavailable');
      showToast({ message: localize('com_ui_speech_start_failed'), status: 'error' });
      return;
    }
    const onAudioStart = () => {
      if (recognizerQuarantinedRef.current) {
        abortNativeRecognition(recognitionRef.current);
        return;
      }
      if (captureGenerationRef.current === pendingCapture.generation && ownsRecordingRef.current) {
        capturePhaseRef.current = 'capturing';
        setCapturePhase('capturing');
        const pendingStop = pendingStopRef.current;
        if (pendingStop) {
          pendingStopRef.current = null;
          clearTimeout(pendingStop.timer);
          const stop = stopRecordingRef.current;
          if (stop) {
            void stop().then(pendingStop.resolve, pendingStop.reject);
          } else {
            failStop();
            pendingStop.reject(new Error('VOICE_RECOGNIZER_STOP_UNAVAILABLE'));
          }
        }
      }
    };
    const onAudioEnd = () => {
      if (
        captureGenerationRef.current === pendingCapture.generation &&
        ownsRecordingRef.current &&
        capturePhaseRef.current !== 'stopping'
      ) {
        capturePhaseRef.current = 'restarting';
        setCapturePhase('restarting');
      }
    };
    recognition.addEventListener('audiostart', onAudioStart);
    recognition.addEventListener('audioend', onAudioEnd);
    recognitionRef.current = recognition;
    detachAudioEventsRef.current?.();
    detachAudioEventsRef.current = () => {
      recognition.removeEventListener('audiostart', onAudioStart);
      recognition.removeEventListener('audioend', onAudioEnd);
    };

    try {
      const starting = SpeechRecognition.startListening({
        language: languageSTT,
        continuous: true,
      });
      if (starting != null) {
        const startCompletion = Promise.resolve(starting);
        startCompletionRef.current = startCompletion;
        void startCompletion.then(
          () => {
            if (startCompletionRef.current === startCompletion) {
              startCompletionRef.current = null;
            }
          },
          () => {
            if (startCompletionRef.current === startCompletion) {
              startCompletionRef.current = null;
            }
            if (captureGenerationRef.current === pendingCapture.generation) {
              ownsRecordingRef.current = false;
              activeTakeIdRef.current = undefined;
              discardTranscriptUntilCaptureRef.current = true;
              detachAudioEventsRef.current?.();
              detachAudioEventsRef.current = null;
              setCapturePhase('idle');
              showToast({ message: localize('com_ui_speech_start_failed'), status: 'error' });
            }
            console.error('[SpeechToText] Browser recognizer start failed');
          },
        );
      }
    } catch {
      ownsRecordingRef.current = false;
      activeTakeIdRef.current = undefined;
      discardTranscriptUntilCaptureRef.current = true;
      detachAudioEventsRef.current?.();
      detachAudioEventsRef.current = null;
      setCapturePhase('idle');
      console.error('[SpeechToText] Browser recognizer start failed');
      showToast({ message: localize('com_ui_speech_start_failed'), status: 'error' });
    }
  }, [
    failStop,
    finalTranscript,
    interimTranscript,
    languageSTT,
    localize,
    pendingCapture,
    showToast,
  ]);

  const startRecording = useCallback(
    (takeId?: number) => {
      if (recognizerQuarantinedRef.current) {
        showToast({ message: localize('com_ui_speech_stop_failed'), status: 'error' });
        return;
      }
      if (
        listening ||
        isListeningRef.current ||
        ownsRecordingRef.current ||
        pendingCaptureRef.current != null
      ) {
        return;
      }

      if (!browserSupportsSpeechRecognition) {
        showToast({
          message: sttExternal
            ? localize('com_ui_speech_not_supported_use_external')
            : localize('com_ui_speech_not_supported'),
          status: 'error',
        });
        return;
      }

      if (!isMicrophoneAvailable) {
        showToast({
          message: localize('com_ui_microphone_unavailable'),
          status: 'error',
        });
        return;
      }

      if (!hasSpeechRecognitionController(SpeechRecognition)) {
        showToast({
          message: sttExternal
            ? localize('com_ui_speech_not_supported_use_external')
            : localize('com_ui_speech_not_supported'),
          status: 'error',
        });
        return;
      }

      const nextCapture = { generation: ++captureGenerationRef.current, takeId };
      capturePhaseRef.current = 'starting';
      setCapturePhase('starting');
      pendingCaptureRef.current = nextCapture;
      setPendingCapture(nextCapture);
      discardTranscriptUntilCaptureRef.current = true;
      activeTakeIdRef.current = undefined;
      lastDisplayedTranscript.current = null;

      if (abortCompletionRef.current == null) resetTranscript();
    },
    [
      browserSupportsSpeechRecognition,
      listening,
      isMicrophoneAvailable,
      localize,
      resetTranscript,
      showToast,
      sttExternal,
    ],
  );

  const stopRecording = useCallback((): Promise<void> => {
    const takeId = activeTakeIdRef.current;
    if (!ownsRecordingRef.current) {
      setStoppedTake({ takeId });
      return Promise.resolve();
    }
    if (pendingStopRef.current) return pendingStopRef.current.promise;
    if (inFlightStopRef.current) return inFlightStopRef.current;
    if (capturePhaseRef.current === 'restarting') {
      let resolveStop!: () => void;
      let rejectStop!: (error: Error) => void;
      const promise = new Promise<void>((resolve, reject) => {
        resolveStop = resolve;
        rejectStop = reject;
      });
      const pending: PendingStop = {
        promise,
        resolve: resolveStop,
        reject: rejectStop,
        timer: setTimeout(() => {
          if (pendingStopRef.current !== pending) return;
          pendingStopRef.current = null;
          failStop();
          rejectStop(new Error('VOICE_RECOGNIZER_RESTART_TIMEOUT'));
        }, stopTimeoutMs),
      };
      pendingStopRef.current = pending;
      return promise;
    }
    const stopGeneration = captureGenerationRef.current;
    capturePhaseRef.current = 'stopping';
    setCapturePhase('stopping');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('VOICE_RECOGNIZER_STOP_TIMEOUT')), stopTimeoutMs);
    });
    const stopping = Promise.race([
      Promise.resolve().then(() => {
        if (!hasSpeechRecognitionController(SpeechRecognition)) {
          throw new Error('VOICE_RECOGNIZER_STOP_UNAVAILABLE');
        }
        return SpeechRecognition.stopListening();
      }),
      timeout,
    ])
      .then(() => {
        if (captureGenerationRef.current !== stopGeneration) {
          throw new Error('VOICE_RECOGNIZER_STOP_CANCELLED');
        }
        detachAudioEventsRef.current?.();
        detachAudioEventsRef.current = null;
        capturePhaseRef.current = 'idle';
        setCapturePhase('idle');
        setStoppedTake({ takeId });
      })
      .catch((error: Error) => {
        if (captureGenerationRef.current === stopGeneration) failStop();
        throw error;
      })
      .finally(() => {
        if (timer) clearTimeout(timer);
        if (inFlightStopRef.current === stopping) inFlightStopRef.current = null;
      });
    inFlightStopRef.current = stopping;
    return stopping;
  }, [failStop, stopTimeoutMs]);
  stopRecordingRef.current = stopRecording;

  /**
   * Drops the take without emitting a transcript. `abortListening` discards the
   * recogniser's buffered result, and the pending auto-send timer is cleared so
   * a transcript that already landed cannot fire after the user cancelled.
   */
  const abortListening = useCallback(() => {
    const ownsRecording = ownsRecordingRef.current;
    const hasPendingCapture = pendingCaptureRef.current != null;
    if (!ownsRecording && !hasPendingCapture) return;
    const wasRestarting = capturePhaseRef.current === 'restarting';

    captureGenerationRef.current += 1;
    if (pendingStopRef.current) clearTimeout(pendingStopRef.current.timer);
    pendingStopRef.current?.reject(new Error('VOICE_RECOGNIZER_CANCELLED'));
    pendingStopRef.current = null;
    pendingCaptureRef.current = null;
    setPendingCapture(null);
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    lastDisplayedTranscript.current = null;
    detachAudioEventsRef.current?.();
    detachAudioEventsRef.current = null;
    capturePhaseRef.current = 'idle';
    setCapturePhase('idle');
    ownsRecordingRef.current = false;
    discardTranscriptUntilCaptureRef.current = true;
    activeTakeIdRef.current = undefined;

    if (!ownsRecording) return;

    if (wasRestarting) {
      abortNativeRecognition(recognitionRef.current);
      resetTranscriptRef.current();
      return;
    }

    if (hasSpeechRecognitionController(SpeechRecognition)) {
      const stopOwnedRecognizer = () =>
        typeof SpeechRecognition.abortListening === 'function'
          ? SpeechRecognition.abortListening()
          : SpeechRecognition.stopListening();
      const startCompletion = startCompletionRef.current;
      let stopping: void | Promise<void>;
      try {
        stopping = startCompletion
          ? startCompletion.then(stopOwnedRecognizer, stopOwnedRecognizer)
          : stopOwnedRecognizer();
      } catch {
        stopping = Promise.reject(new Error('VOICE_RECOGNIZER_ABORT_FAILED'));
      }

      const abortCompletion = Promise.resolve(stopping).catch(async () => {
        console.error('[SpeechToText] Browser recognizer abort failed; retrying with stop');
        await SpeechRecognition.stopListening();
      });
      abortCompletionRef.current = abortCompletion;
      void abortCompletion.then(
        () => {
          if (abortCompletionRef.current !== abortCompletion) return;
          abortCompletionRef.current = null;
          const pending = pendingCaptureRef.current;
          if (pending && captureGenerationRef.current === pending.generation) {
            resetTranscript();
            const refreshedPending = { ...pending };
            pendingCaptureRef.current = refreshedPending;
            setPendingCapture(refreshedPending);
          }
        },
        () => {
          if (abortCompletionRef.current === abortCompletion) {
            abortCompletionRef.current = null;
          }
          recognizerQuarantinedRef.current = true;
          pendingCaptureRef.current = null;
          setPendingCapture(null);
          console.error('[SpeechToText] Browser recognizer could not be safely stopped');
        },
      );
    }
    resetTranscript();
  }, [resetTranscript]);

  useEffect(() => {
    if (isMicrophoneAvailable || capturePhase === 'idle') return;
    abortListening();
    showToast({ message: localize('com_ui_microphone_unavailable'), status: 'error' });
  }, [abortListening, capturePhase, isMicrophoneAvailable, localize, showToast]);

  return {
    isListening,
    isLoading: false,
    isStarting: capturePhase === 'starting',
    isRestarting: capturePhase === 'restarting',
    startRecording,
    stopRecording,
    abortRecording: abortListening,
  };
};

export default useSpeechToTextBrowser;
