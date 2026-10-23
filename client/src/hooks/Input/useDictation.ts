import { useRef, useMemo, useState, useEffect, useCallback } from 'react';
import { useToastContext } from '@librechat/client';
import type { TAskFunction } from '~/common';
import useGetAudioSettings from './useGetAudioSettings';
import { useChatFormContext } from '~/Providers';
import { isFocusedChatPane } from '~/utils/pane';
import useSpeechToText from './useSpeechToText';
import { globalAudioId } from '~/common';
import useLocalize from '../useLocalize';

const isExternalSTT = (speechToTextEndpoint: string) => speechToTextEndpoint === 'external';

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
  start: () => void;
  /** Drop the take and restore whatever draft was there before. */
  cancel: () => void;
  /** Transcribe into the composer and stop, leaving the turn unsent. */
  stopToComposer: () => void;
  /** Transcribe and send in one action. */
  stopAndSend: () => void;
  /** Preserve text manually entered while the recognizer updates the draft. */
  noteManualEdit: (text: string) => void;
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
  const { speechToTextEndpoint } = useGetAudioSettings();
  /** The Auto Send Text setting, which submits a plain recording once its
   * transcript settles. A stop that was never asked to send still honours it. */
  const autoSendEnabled = autoSendText > -1;

  const existingTextRef = useRef<string>('');
  const latestTranscriptRef = useRef('');
  const displayedTranscriptRef = useRef('');
  const manualEditRef = useRef(false);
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
      existingTextRef.current = '';
    },
    [ask, reset, showToast, localize],
  );
  const onTranscriptionComplete = useCallback(
    (text: string, takeId?: number) => {
      if (takeId != null && takeId !== takeIdRef.current) {
        return;
      }
      const mode = modeRef.current;

      if (mode === 'cancel') {
        reset({ text: existingTextRef.current });
        return;
      }

      if (text) {
        heardRef.current = true;
      }

      latestTranscriptRef.current = text;

      if (manualEditRef.current) {
        const draft = getValues('text') || '';
        const delta = getTranscriptDelta(displayedTranscriptRef.current, text);
        const nextDraft = appendTranscript(draft, delta);
        displayedTranscriptRef.current = text;
        if (mode === 'send') {
          submit(nextDraft);
        } else {
          setValue('text', nextDraft, { shouldValidate: true });
        }
        return;
      }

      /** For external STT, append existing text to the transcription */
      const finalText =
        isExternalSTT(speechToTextEndpoint) && existingTextRef.current
          ? `${existingTextRef.current} ${text}`
          : text;

      if (mode === 'compose' && !autoSendEnabled) {
        if (finalText) {
          setValue('text', finalText, { shouldValidate: true });
        }
        existingTextRef.current = '';
        return;
      }

      submit(finalText);
    },
    [autoSendEnabled, getValues, reset, setValue, submit, speechToTextEndpoint],
  );

  const setText = useCallback(
    (text: string, takeId?: number) => {
      if (takeId != null && takeId !== takeIdRef.current) {
        return;
      }
      latestTranscriptRef.current = text;
      if (modeRef.current === 'cancel') {
        return;
      }
      if (manualEditRef.current) {
        return;
      }
      if (text) {
        heardRef.current = true;
      }
      displayedTranscriptRef.current = text;
      setValue('text', existingTextRef.current ? `${existingTextRef.current} ${text}` : text, {
        shouldValidate: true,
      });
    },
    [setValue],
  );

  const [settling, setSettling] = useState(false);
  const onTranscriptionSettled = useCallback(
    (takeId?: number) => {
      if (takeId == null || takeId === takeIdRef.current) {
        if (manualEditRef.current && latestTranscriptRef.current) {
          const draft = getValues('text') || '';
          const delta = getTranscriptDelta(
            displayedTranscriptRef.current,
            latestTranscriptRef.current,
          );
          if (delta) {
            setValue('text', appendTranscript(draft, delta), { shouldValidate: true });
          }
          displayedTranscriptRef.current = latestTranscriptRef.current;
        }
        setSettling(false);
      }
    },
    [getValues, setValue],
  );
  const {
    isListening,
    isLoading,
    isStarting,
    isRestarting,
    startRecording,
    stopRecording,
    abortRecording,
  } = useSpeechToText(setText, onTranscriptionComplete, onTranscriptionSettled, autoSendText);

  const restarting = isRestarting === true;
  const active = isListening === true || restarting;
  const starting = isStarting === true;
  const captureStartedRef = useRef(false);
  captureStartedRef.current = active || starting || settling;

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
    spentRef.current = false;
    heardRef.current = false;
    manualEditRef.current = false;
    latestTranscriptRef.current = '';
    displayedTranscriptRef.current = '';
    setDiscarded(false);
    setPendingSend(false);
    existingTextRef.current = getValues('text') || '';
    captureStartedRef.current = true;
    startRecording(takeId);
  }, [disabled, getValues, isLoading, settling, startRecording]);

  /* Only a running take can be stopped. The bar disables stop and send once a
     transcription is in flight, and this hook keeps the same boundary. */
  const activeRef = useRef(active);
  activeRef.current = active;
  const stopWith = useCallback(
    (mode: StopMode) => {
      if (!activeRef.current || (mode === 'send' && disabledRef.current)) {
        return;
      }
      modeRef.current = mode;
      const takeId = takeIdRef.current;
      setSettling(true);
      if (mode === 'send') {
        setPendingSend(true);
      }
      const onStopFailed = () => {
        if (takeId !== takeIdRef.current || modeRef.current === 'cancel') return;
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
    [localize, showToast, stopRecording],
  );

  /* A real abort, not a stop that throws the result away. The token invalidates
     callbacks from this take even if an external request settles later. */
  const cancel = useCallback(() => {
    const draftAtCancel = getValues('text') || '';
    takeIdRef.current += 1;
    modeRef.current = 'cancel';
    spentRef.current = true;
    setDiscarded(true);
    setSettling(false);
    setPendingSend(false);
    abortRecording();
    reset({ text: manualEditRef.current ? draftAtCancel : existingTextRef.current });
    manualEditRef.current = false;
    latestTranscriptRef.current = '';
    displayedTranscriptRef.current = '';
  }, [abortRecording, getValues, reset]);

  const noteManualEdit = useCallback(
    (_text: string) => {
      if (captureStartedRef.current || activeRef.current || isStarting === true || settling) {
        manualEditRef.current = true;
      }
    },
    [isStarting, settling],
  );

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
      start,
      cancel,
      stopToComposer,
      stopAndSend,
      noteManualEdit,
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
      start,
      cancel,
      stopToComposer,
      stopAndSend,
      noteManualEdit,
    ],
  );
}

function getTranscriptDelta(previous: string, next: string): string {
  if (next.startsWith(previous)) return next.slice(previous.length);
  let sharedPrefixLength = 0;
  while (
    sharedPrefixLength < previous.length &&
    sharedPrefixLength < next.length &&
    previous[sharedPrefixLength] === next[sharedPrefixLength]
  ) {
    sharedPrefixLength += 1;
  }
  return next.slice(sharedPrefixLength);
}

function appendTranscript(draft: string, transcript: string): string {
  if (!transcript) return draft;
  if (!draft) return transcript;
  const lastDraftCharacter = draft.slice(-1);
  const firstTranscriptCharacter = transcript.slice(0, 1);
  const hasCjk = /[\u2E80-\u2FFF\u3000-\u30FF\u3100-\u31FF\u3400-\u9FFF\uF900-\uFAFF]/u;
  const needsSpace =
    !hasCjk.test(lastDraftCharacter) &&
    !hasCjk.test(firstTranscriptCharacter) &&
    /[\p{L}\p{N}]$/u.test(draft) &&
    /^[\p{L}\p{N}]/u.test(transcript);
  return `${draft}${needsSpace ? ' ' : ''}${transcript}`;
}
