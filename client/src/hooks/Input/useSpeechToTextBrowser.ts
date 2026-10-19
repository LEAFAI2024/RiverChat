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
  Partial<Pick<typeof SpeechRecognitionImport, 'abortListening'>>;
type SpeechRecognitionModule = Partial<SpeechRecognitionController> & {
  default?: Partial<SpeechRecognitionController>;
};
type PendingCapture = { generation: number; takeId?: number };

const hasSpeechRecognitionController = (
  controller?: Partial<SpeechRecognitionController>,
): controller is SpeechRecognitionController =>
  typeof controller?.startListening === 'function' &&
  typeof controller.stopListening === 'function';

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

  const lastTranscript = useRef<string | null>(null);
  const lastInterim = useRef<string | null>(null);
  const activeTakeIdRef = useRef<number | undefined>(undefined);
  const ownsRecordingRef = useRef(false);
  const pendingCaptureRef = useRef<PendingCapture | null>(null);
  const discardTranscriptUntilCaptureRef = useRef(false);
  const recognizerQuarantinedRef = useRef(false);
  const captureGenerationRef = useRef(0);
  const abortCompletionRef = useRef<Promise<void> | null>(null);
  const startCompletionRef = useRef<Promise<void> | null>(null);
  const timeoutRef = useRef<NodeJS.Timeout | null>();
  const [pendingCapture, setPendingCapture] = useState<PendingCapture | null>(null);
  const [languageSTT] = useRecoilState<string>(store.languageSTT);
  const [autoTranscribeAudio] = useRecoilState<boolean>(store.autoTranscribeAudio);

  const {
    listening,
    finalTranscript,
    resetTranscript,
    interimTranscript,
    isMicrophoneAvailable,
    browserSupportsSpeechRecognition,
  } = useSpeechRecognition();
  const isListening = listening;
  const isListeningRef = useRef(isListening);
  isListeningRef.current = isListening;
  const resetTranscriptRef = useRef(resetTranscript);
  resetTranscriptRef.current = resetTranscript;

  useEffect(
    () => () => {
      captureGenerationRef.current += 1;
      if (!ownsRecordingRef.current) return;
      ownsRecordingRef.current = false;
      activeTakeIdRef.current = undefined;
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      lastTranscript.current = null;
      lastInterim.current = null;
      try {
        if (hasSpeechRecognitionController(SpeechRecognition)) {
          const stopping =
            typeof SpeechRecognition.abortListening === 'function'
              ? SpeechRecognition.abortListening()
              : SpeechRecognition.stopListening();
          void Promise.resolve(stopping).catch((error: unknown) => {
            console.error('[SpeechToText] Browser recognizer cleanup failed', error);
          });
        }
      } catch (error) {
        console.error('[SpeechToText] Browser recognizer cleanup failed', error);
      }
      try {
        resetTranscriptRef.current();
      } catch (error) {
        console.error('[SpeechToText] Browser transcript cleanup failed', error);
      }
    },
    [],
  );

  useEffect(() => {
    if (
      discardTranscriptUntilCaptureRef.current ||
      interimTranscript == null ||
      interimTranscript === ''
    ) {
      return;
    }

    if (lastInterim.current === interimTranscript) {
      return;
    }

    setText(interimTranscript, activeTakeIdRef.current);
    lastInterim.current = interimTranscript;
  }, [setText, interimTranscript]);

  useEffect(() => {
    if (
      discardTranscriptUntilCaptureRef.current ||
      finalTranscript == null ||
      finalTranscript === ''
    ) {
      return;
    }

    if (lastTranscript.current === finalTranscript) {
      return;
    }

    const takeId = activeTakeIdRef.current;
    const captureGeneration = captureGenerationRef.current;
    setText(finalTranscript, takeId);
    lastTranscript.current = finalTranscript;
    if (autoSendText > -1 && finalTranscript.length > 0) {
      timeoutRef.current = setTimeout(() => {
        if (captureGenerationRef.current !== captureGeneration) {
          return;
        }
        onTranscriptionComplete(finalTranscript, takeId);
        resetTranscript();
        lastTranscript.current = null;
        lastInterim.current = null;
      }, autoSendText * 1000);
    }

    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, [setText, onTranscriptionComplete, resetTranscript, finalTranscript, autoSendText]);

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
    if (pendingCapture == null || abortCompletionRef.current != null) {
      return;
    }

    if (captureGenerationRef.current !== pendingCapture.generation) {
      pendingCaptureRef.current = null;
      setPendingCapture(null);
      return;
    }

    // react-speech-recognition exposes accumulated text without a source session
    // ID. Do not start the next generation until the previous transcript reset has
    // committed, so a queued result from the old capture cannot inherit the new ID.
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
    lastTranscript.current = null;
    lastInterim.current = null;
    ownsRecordingRef.current = true;

    try {
      const starting = SpeechRecognition.startListening({
        language: languageSTT,
        continuous: autoTranscribeAudio,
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
          (error: unknown) => {
            if (startCompletionRef.current === startCompletion) {
              startCompletionRef.current = null;
            }
            if (captureGenerationRef.current === pendingCapture.generation) {
              ownsRecordingRef.current = false;
              activeTakeIdRef.current = undefined;
              discardTranscriptUntilCaptureRef.current = true;
            }
            console.error('[SpeechToText] Browser recognizer start failed', error);
          },
        );
      }
    } catch (error) {
      ownsRecordingRef.current = false;
      activeTakeIdRef.current = undefined;
      discardTranscriptUntilCaptureRef.current = true;
      console.error('[SpeechToText] Browser recognizer start failed', error);
    }
  }, [autoTranscribeAudio, finalTranscript, interimTranscript, languageSTT, pendingCapture]);

  const startRecording = useCallback(
    (takeId?: number) => {
      if (
        isListening ||
        isListeningRef.current ||
        ownsRecordingRef.current ||
        pendingCaptureRef.current != null ||
        recognizerQuarantinedRef.current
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

      const nextCapture = {
        generation: ++captureGenerationRef.current,
        takeId,
      };
      pendingCaptureRef.current = nextCapture;
      setPendingCapture(nextCapture);
      discardTranscriptUntilCaptureRef.current = true;
      activeTakeIdRef.current = undefined;
      lastTranscript.current = null;
      lastInterim.current = null;

      if (abortCompletionRef.current == null) {
        resetTranscript();
      }
    },
    [
      browserSupportsSpeechRecognition,
      isListening,
      isMicrophoneAvailable,
      localize,
      resetTranscript,
      showToast,
      sttExternal,
    ],
  );

  const stopRecording = useCallback(async () => {
    const takeId = activeTakeIdRef.current;
    try {
      if (hasSpeechRecognitionController(SpeechRecognition)) {
        await SpeechRecognition.stopListening();
      }
    } finally {
      setStoppedTake({ takeId });
    }
  }, []);

  /**
   * Drops the take without emitting a transcript. `abortListening` discards the
   * recogniser's buffered result, and the pending auto-send timer is cleared so
   * a transcript that already landed cannot fire after the user cancelled.
   */
  const abortListening = useCallback(() => {
    const ownsRecording = ownsRecordingRef.current;
    const hasPendingCapture = pendingCaptureRef.current != null;
    if (!ownsRecording && !hasPendingCapture) {
      return;
    }

    captureGenerationRef.current += 1;
    pendingCaptureRef.current = null;
    setPendingCapture(null);
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    lastTranscript.current = null;
    lastInterim.current = null;
    ownsRecordingRef.current = false;
    discardTranscriptUntilCaptureRef.current = true;
    activeTakeIdRef.current = undefined;

    if (!ownsRecording) {
      return;
    }

    if (hasSpeechRecognitionController(SpeechRecognition)) {
      const stopOwnedRecognizer = () => {
        if (typeof SpeechRecognition.abortListening === 'function') {
          return SpeechRecognition.abortListening();
        }
        return SpeechRecognition.stopListening();
      };
      const startCompletion = startCompletionRef.current;
      let stopping: void | Promise<void>;
      try {
        stopping = startCompletion
          ? startCompletion.then(stopOwnedRecognizer, stopOwnedRecognizer)
          : stopOwnedRecognizer();
      } catch (error) {
        stopping = Promise.reject(error);
      }

      const abortCompletion = Promise.resolve(stopping).catch(async (error: unknown) => {
        console.error('[SpeechToText] Browser recognizer abort failed; retrying with stop', error);
        await SpeechRecognition.stopListening();
      });
      abortCompletionRef.current = abortCompletion;
      void abortCompletion.then(
        () => {
          if (abortCompletionRef.current !== abortCompletion) {
            return;
          }
          abortCompletionRef.current = null;
          const pending = pendingCaptureRef.current;
          if (pending && captureGenerationRef.current === pending.generation) {
            resetTranscript();
            const refreshedPending = { ...pending };
            pendingCaptureRef.current = refreshedPending;
            setPendingCapture(refreshedPending);
          }
        },
        (error: unknown) => {
          if (abortCompletionRef.current === abortCompletion) {
            abortCompletionRef.current = null;
          }
          recognizerQuarantinedRef.current = true;
          pendingCaptureRef.current = null;
          setPendingCapture(null);
          console.error('[SpeechToText] Browser recognizer could not be safely stopped', error);
        },
      );
    }
    resetTranscript();
  }, [resetTranscript]);

  return {
    isListening,
    isLoading: false,
    startRecording,
    stopRecording,
    abortRecording: abortListening,
  };
};

export default useSpeechToTextBrowser;
