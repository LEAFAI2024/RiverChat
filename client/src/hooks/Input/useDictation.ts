import { useRef, useMemo, useState, useEffect, useCallback } from 'react';
import { useToastContext } from '@librechat/client';
import type { TAskFunction } from '~/common';
import { useChatFormContext } from '~/Providers';
import { isFocusedChatPane } from '~/utils/pane';
import useSpeechToText from './useSpeechToText';
import { globalAudioId } from '~/common';
import useLocalize from '../useLocalize';

/** How the in-flight transcription should be spent once recording ends. */
type StopMode = 'compose' | 'send' | 'cancel';

export interface Dictation {
  active: boolean;
  starting: boolean;
  restarting: boolean;
  transcribing: boolean;
  /** The composer is free, but a discarded external request still owns STT. */
  startDisabled: boolean;
  elapsed: number;
  captureStream?: MediaStream | null;
  start: () => void;
  /** Keep manual composer edits from being overwritten by a live STT take. */
  onComposerEdit: (value: string) => void;
  /** Drop the take and restore its pre-recording draft unless it was edited. */
  cancel: () => void;
  /** Transcribe into the composer and stop, leaving the turn unsent. */
  stopToComposer: () => void;
  /** Transcribe and send in one action. */
  stopAndSend: () => void;
}

/**
 * Speech capture for the composer, owning the whole recording lifecycle so the
 * bar can hand its existing buttons over to it: `+` becomes cancel, the mic
 * becomes stop, and send transcribes and sends in one action.
 *
 * Stopping and sending are deliberately separate. Previously the only control
 * submitted whatever had been heard, with no way to review it first and no way
 * to back out at all.
 */
export default function useDictation({
  ask,
  duringRunSubmit,
  methods,
  isSubmitting,
  filesLoading = false,
  deferComposerReset = false,
  disabled = false,
  autoSendText,
  speechToText,
  index = 0,
}: {
  ask: TAskFunction;
  /** Optional host route for a take that completes while generation is active. */
  duringRunSubmit?: (text: string) => boolean | void;
  methods: ReturnType<typeof useChatFormContext>;
  isSubmitting: boolean;
  /** Attachments still uploading. Send and steer both refuse to submit while
   *  this is true, and a dictated turn must not be the one path that lets a
   *  half-uploaded file ride along. */
  filesLoading?: boolean;
  /** The accepted submission owns composer cleanup asynchronously. Keep this
   *  take spent while leaving its transcript until that owner confirms it. */
  deferComposerReset?: boolean;
  /** Host-owned speech and composer gates, including settings hydration. */
  disabled?: boolean;
  /** Host-owned Auto Send Text preference. */
  autoSendText: number;
  /** Host-owned Speech to Text preference. */
  speechToText: boolean;
  /** The chat pane this composer belongs to; only the focused pane answers the shortcut. */
  index?: number;
}): Dictation {
  const { setValue, reset, getValues } = methods;
  const localize = useLocalize();
  const { showToast } = useToastContext();
  /** The Auto Send Text setting, which submits a plain recording once its
   * transcript settles. A stop that was never asked to send still honours it. */
  const autoSendEnabled = autoSendText > -1;

  const latestTranscriptRef = useRef('');
  const draftBeforeTakeRef = useRef('');
  const projectedTextRef = useRef<string | null>(null);
  const writingRecognitionRef = useRef(false);
  const composerEditedRef = useRef(false);
  const transcriptMergedRef = useRef(false);
  const stopRequestedRef = useRef(false);
  const autoSendSuppressedRef = useRef(false);
  const takeIdRef = useRef(0);
  const isSubmittingRef = useRef(isSubmitting);
  isSubmittingRef.current = isSubmitting;
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const duringRunSubmitRef = useRef(duringRunSubmit);
  duringRunSubmitRef.current = duringRunSubmit;
  const filesLoadingRef = useRef(filesLoading);
  filesLoadingRef.current = filesLoading;
  const deferComposerResetRef = useRef(deferComposerReset);
  deferComposerResetRef.current = deferComposerReset;
  /** Read when the transcription lands, which is after the stop that set it.
   *  The speech hooks have no notion of cancelling or of deferring a send. */
  const modeRef = useRef<StopMode>('compose');
  /** One submission per take. Both the settle fallback below and a late
   *  auto-send callback can reach the same transcript, and whichever gets
   *  there first is the one that spends it. */
  const spentRef = useRef(false);
  /** Whether this take produced any words at all. A transcription that fails,
   *  or a take too short to reach the engine, reports nothing back and leaves
   *  the composer holding the draft that was there before recording, which an
   *  armed stop-and-send would then send as if it had been dictated. */
  const heardRef = useRef(false);
  const writeRecognitionToComposer = useCallback(
    (text: string, projectedText: string | null) => {
      projectedTextRef.current = projectedText;
      writingRecognitionRef.current = true;
      try {
        setValue('text', text, { shouldValidate: true });
      } finally {
        writingRecognitionRef.current = false;
      }
    },
    [setValue],
  );
  /** Keep each recognition revision in the editable composer, replacing the
   * prior preview instead of appending duplicate interim text. */
  const mergeTranscript = useCallback(
    (text: string) => {
      const draft = getValues('text') || '';
      if (!text.trim() || transcriptMergedRef.current || composerEditedRef.current) {
        return draft;
      }
      const combined = appendTranscript(draftBeforeTakeRef.current, text);
      transcriptMergedRef.current = true;
      writeRecognitionToComposer(combined, combined);
      return combined;
    },
    [getValues, writeRecognitionToComposer],
  );
  const submit = useCallback(
    (text: string) => {
      if (spentRef.current || !text) {
        return;
      }
      if (disabledRef.current) {
        /** Retain the transcript for manual send; lifting the hold must not replay this take. */
        spentRef.current = true;
        return;
      }
      const runSubmit = duringRunSubmitRef.current;
      if (isSubmittingRef.current && runSubmit == null) {
        showToast({ message: localize('com_ui_speech_while_submitting'), status: 'error' });
        return;
      }
      /* The transcript stays in the composer so the turn can be sent by hand
         once the upload finishes, rather than going out without its file. */
      if (filesLoadingRef.current) {
        showToast({ message: localize('com_ui_speech_while_uploading'), status: 'error' });
        return;
      }
      spentRef.current = true;
      const globalAudio = document.getElementById(globalAudioId) as HTMLAudioElement | null;
      if (globalAudio) {
        globalAudio.muted = false;
      }
      const submitted = runSubmit?.(text) ?? ask({ text });
      if (submitted === false) {
        spentRef.current = false;
        return;
      }
      if (deferComposerResetRef.current) {
        return;
      }
      reset({ text: '' });
    },
    [ask, reset, showToast, localize],
  );
  const onTranscriptionComplete = useCallback(
    (text: string, takeId?: number) => {
      if (takeId != null && takeId !== takeIdRef.current) {
        return;
      }
      const mode = modeRef.current;

      if (mode === 'cancel' || spentRef.current || composerEditedRef.current) return;
      if (!text.trim()) {
        latestTranscriptRef.current = '';
        heardRef.current = false;
        if (projectedTextRef.current !== null) {
          writeRecognitionToComposer(draftBeforeTakeRef.current, null);
        }
        return;
      }

      heardRef.current = true;

      latestTranscriptRef.current = text;

      const finalText = mergeTranscript(text);

      if (mode === 'compose' && (!autoSendEnabled || autoSendSuppressedRef.current)) {
        return;
      }

      submit(finalText);
    },
    [autoSendEnabled, mergeTranscript, submit, writeRecognitionToComposer],
  );

  const setText = useCallback((text: string, takeId?: number) => {
    if (takeId != null && takeId !== takeIdRef.current) {
      return;
    }
    if (
      modeRef.current === 'cancel' ||
      spentRef.current ||
      transcriptMergedRef.current ||
      composerEditedRef.current
    ) {
      return;
    }
    latestTranscriptRef.current = text;
    heardRef.current = Boolean(text.trim());
    if (!text.trim()) {
      if (projectedTextRef.current !== null) {
        writeRecognitionToComposer(draftBeforeTakeRef.current, null);
      }
      return;
    }
    const projected = appendTranscript(draftBeforeTakeRef.current, text);
    writeRecognitionToComposer(projected, projected);
  }, [writeRecognitionToComposer]);

  const [settling, setSettling] = useState(false);
  const onTranscriptionSettled = useCallback(
    (takeId?: number) => {
      if (takeId == null || takeId === takeIdRef.current) {
        if (modeRef.current !== 'cancel' && !spentRef.current && !composerEditedRef.current) {
          mergeTranscript(latestTranscriptRef.current);
        }
        setSettling(false);
      }
    },
    [mergeTranscript],
  );
  const {
    isListening,
    isLoading,
    isStarting,
    isRestarting,
    captureStream,
    startRecording,
    stopRecording,
    abortRecording,
  } = useSpeechToText(setText, onTranscriptionComplete, onTranscriptionSettled, autoSendText);

  const restarting = isRestarting === true;
  const active = isListening === true || restarting;
  const starting = isStarting === true;

  /* Bridges the gap between the recorder being told to stop and the upload
     starting: `isListening` clears synchronously, while the recorder's own
     `stop` event, which is what begins the transcription request, arrives a
     tick later. Without this the composer reads as idle for that tick and every
     control it had put away flashes back in and out again. */
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!active) {
      setElapsed(0);
      return;
    }
    const timer = setInterval(() => setElapsed((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);

  /* The engines only report a completed transcription when Auto Send Text is
     configured, so an explicit stop-and-send cannot wait for that callback:
     with the default setting it never arrives. Instead the send is armed here
     and spent once the take has fully settled, reading whatever the transcript
     put in the composer. */
  const [pendingSend, setPendingSend] = useState(false);
  useEffect(() => {
    if (!pendingSend || active || isLoading === true || settling) {
      return;
    }
    setPendingSend(false);
    /* Nothing was heard: the request failed, or the take never reached the
       engine. The engines report that themselves, so the send simply stands
       down rather than sending the pre-recording draft in its place. */
    if (!heardRef.current) {
      return;
    }
    submit(getValues('text') || '');
  }, [pendingSend, active, isLoading, settling, submit, getValues]);
  /* A discarded request can remain in React Query's loading state until the
     network settles. It no longer owns the composer once cancel is pressed. */
  const [discarded, setDiscarded] = useState(false);

  const start = useCallback(() => {
    if (disabled || isLoading === true || settling) {
      /* Do not re-arm the canceled take before its late callback arrives. */
      return;
    }
    const takeId = takeIdRef.current + 1;
    takeIdRef.current = takeId;
    modeRef.current = 'compose';
    autoSendSuppressedRef.current = false;
    spentRef.current = false;
    heardRef.current = false;
    transcriptMergedRef.current = false;
    stopRequestedRef.current = false;
    latestTranscriptRef.current = '';
    draftBeforeTakeRef.current = getValues('text') || '';
    projectedTextRef.current = null;
    composerEditedRef.current = false;
    setDiscarded(false);
    setPendingSend(false);
    startRecording(takeId);
  }, [disabled, getValues, isLoading, settling, startRecording]);

  /* Only a running take can be stopped. The bar disables stop and send once a
     transcription is in flight, and this hook keeps the same boundary. */
  const activeRef = useRef(active);
  activeRef.current = active;
  const stopWith = useCallback(
    (mode: StopMode) => {
      if (
        !activeRef.current ||
        stopRequestedRef.current ||
        (mode === 'send' && disabledRef.current)
      ) {
        return;
      }
      stopRequestedRef.current = true;
      modeRef.current = mode;
      const takeId = takeIdRef.current;
      setSettling(true);
      if (mode === 'send') {
        setPendingSend(true);
      }
      const onStopFailed = () => {
        if (takeId !== takeIdRef.current || modeRef.current === 'cancel') return;
        mergeTranscript(latestTranscriptRef.current);
        spentRef.current = true;
        setPendingSend(false);
        setSettling(false);
        showToast({ message: localize('com_ui_speech_stop_failed'), status: 'error' });
      };
      try {
        void Promise.resolve(stopRecording()).catch(onStopFailed);
      } catch {
        onStopFailed();
      }
    },
    [localize, mergeTranscript, showToast, stopRecording],
  );

  const freezeForComposerEdit = useCallback(() => {
    if (composerEditedRef.current) return;
    composerEditedRef.current = true;
    modeRef.current = 'compose';
    autoSendSuppressedRef.current = true;
    setPendingSend(false);
    if (activeRef.current) stopWith('compose');
  }, [stopWith]);

  const onComposerEdit = useCallback(
    (value: string) => {
      if (modeRef.current === 'cancel' || spentRef.current) return;
      if (projectedTextRef.current === null) {
        const changed = value !== draftBeforeTakeRef.current;
        draftBeforeTakeRef.current = value;
        if (
          changed &&
          (activeRef.current || modeRef.current === 'send' || settling || isLoading === true)
        ) {
          autoSendSuppressedRef.current = true;
          if (modeRef.current === 'send') {
            modeRef.current = 'compose';
            setPendingSend(false);
          }
        }
        return;
      }
      if (value !== projectedTextRef.current) freezeForComposerEdit();
    },
    [freezeForComposerEdit, isLoading, settling],
  );

  useEffect(() => {
    const subscription = methods.watch((values, { name }) => {
      if (name != null && name !== 'text') return;
      if (writingRecognitionRef.current) return;
      if (modeRef.current === 'cancel' || spentRef.current || composerEditedRef.current) return;

      const text = values.text ?? '';
      if (projectedTextRef.current === null) {
        if (text !== draftBeforeTakeRef.current) freezeForComposerEdit();
        return;
      }

      /* Any external composer write (restored answers or consumed draft resets)
       * wins over a live STT preview. Manual typing updates the baseline first. */
      freezeForComposerEdit();
    });
    return () => subscription.unsubscribe();
  }, [freezeForComposerEdit, methods]);

  /* A real abort, not a stop that throws the result away. The token invalidates
     callbacks from this take even if an external request settles later. */
  const cancel = useCallback(() => {
    takeIdRef.current += 1;
    modeRef.current = 'cancel';
    spentRef.current = true;
    stopRequestedRef.current = true;
    setDiscarded(true);
    setSettling(false);
    setPendingSend(false);
    abortRecording();
    latestTranscriptRef.current = '';
    if (!composerEditedRef.current) {
      setValue('text', draftBeforeTakeRef.current, { shouldValidate: true });
    }
    projectedTextRef.current = null;
    composerEditedRef.current = false;
  }, [abortRecording, setValue]);

  const stopToComposer = useCallback(() => stopWith('compose'), [stopWith]);
  const stopAndSend = useCallback(() => stopWith('send'), [stopWith]);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (
        disabled ||
        speechToText !== true ||
        !isFocusedChatPane(index) ||
        event.code !== 'KeyL' ||
        !event.shiftKey ||
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return;
      }
      event.preventDefault();
      if (activeRef.current) {
        stopToComposer();
      } else {
        start();
      }
    };
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [disabled, index, speechToText, start, stopToComposer]);

  /* Memoized so `memo(Bar)` has something that can compare equal: a fresh
     object here re-rendered the whole bar on every keystroke in the composer. */
  return useMemo(
    () => ({
      active,
      starting,
      restarting,
      transcribing: !discarded && ((isLoading === true && !starting) || settling),
      startDisabled: disabled || isLoading === true || settling,
      elapsed,
      captureStream,
      start,
      onComposerEdit,
      cancel,
      stopToComposer,
      stopAndSend,
    }),
    [
      active,
      starting,
      restarting,
      discarded,
      disabled,
      isLoading,
      settling,
      elapsed,
      captureStream,
      start,
      onComposerEdit,
      cancel,
      stopToComposer,
      stopAndSend,
    ],
  );
}

function appendTranscript(draft: string, transcript: string): string {
  if (!transcript) return draft;
  if (!draft) return transcript;
  const needsSpace = !/\s$/u.test(draft) && !/^\s/u.test(transcript);
  return `${draft}${needsSpace ? ' ' : ''}${transcript}`;
}
