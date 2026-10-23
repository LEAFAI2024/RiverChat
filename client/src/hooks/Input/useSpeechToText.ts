import useSpeechToTextExternal from './useSpeechToTextExternal';
import useSpeechToTextBrowser from './useSpeechToTextBrowser';
import useGetAudioSettings from './useGetAudioSettings';

const useSpeechToText = (
  setText: (text: string, takeId?: number) => void,
  onTranscriptionComplete: (text: string, takeId?: number) => void,
  onTranscriptionSettled: (takeId?: number) => void,
  /** Host-owned Auto Send Text preference. */
  autoSendText: number,
): {
  isLoading?: boolean;
  isListening?: boolean;
  isStarting?: boolean;
  isRestarting?: boolean;
  captureStream: MediaStream | null;
  stopRecording: () => void | Promise<void>;
  startRecording: (takeId?: number) => void | Promise<void>;
  /** Ends capture without producing a transcript. */
  abortRecording: () => void;
} => {
  const { speechToTextEndpoint } = useGetAudioSettings();
  const externalSpeechToText = speechToTextEndpoint === 'external';

  const {
    isListening: speechIsListeningBrowser,
    isLoading: speechIsLoadingBrowser,
    isStarting: speechIsStartingBrowser,
    isRestarting: speechIsRestartingBrowser,
    startRecording: startSpeechRecordingBrowser,
    stopRecording: stopSpeechRecordingBrowser,
    abortRecording: abortSpeechRecordingBrowser,
  } = useSpeechToTextBrowser(
    setText,
    onTranscriptionComplete,
    onTranscriptionSettled,
    autoSendText,
  );

  const {
    isListening: speechIsListeningExternal,
    isLoading: speechIsLoadingExternal,
    isStarting: speechIsStartingExternal,
    captureStream,
    externalStartRecording: startSpeechRecordingExternal,
    externalStopRecording: stopSpeechRecordingExternal,
    externalAbortRecording: abortSpeechRecordingExternal,
  } = useSpeechToTextExternal(
    setText,
    onTranscriptionComplete,
    onTranscriptionSettled,
    autoSendText,
  );

  const isListening = externalSpeechToText ? speechIsListeningExternal : speechIsListeningBrowser;
  const isLoading = externalSpeechToText ? speechIsLoadingExternal : speechIsLoadingBrowser;
  const isStarting = externalSpeechToText ? speechIsStartingExternal : speechIsStartingBrowser;
  const isRestarting = !externalSpeechToText && speechIsRestartingBrowser;

  const startRecording = externalSpeechToText
    ? startSpeechRecordingExternal
    : startSpeechRecordingBrowser;
  const stopRecording = externalSpeechToText
    ? stopSpeechRecordingExternal
    : stopSpeechRecordingBrowser;

  const abortRecording = externalSpeechToText
    ? abortSpeechRecordingExternal
    : abortSpeechRecordingBrowser;

  return {
    isLoading,
    isListening,
    isStarting,
    isRestarting,
    captureStream: externalSpeechToText ? captureStream : null,
    stopRecording,
    startRecording,
    abortRecording,
  };
};

export default useSpeechToText;
