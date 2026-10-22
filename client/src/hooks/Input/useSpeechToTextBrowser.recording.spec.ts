import { act, renderHook } from '@testing-library/react';
import useSpeechToTextBrowser from './useSpeechToTextBrowser';

const mockStart = jest.fn();
const mockStop = jest.fn();
const mockAbort = jest.fn();
const mockToast = jest.fn();
const mockResetTranscript = jest.fn();
let mockListening = false;
let mockAvailable = true;
let mockFinalTranscript = '';
let mockInterimTranscript = '';
let mockSupported = true;
let mockAutoTranscribeAudio = true;
let mockPendingAbort: Promise<void> | null = null;
let mockRecognizer: EventTarget | null;
const emitAudioEvent = (type: string) => {
  if (!mockRecognizer) throw new Error('Recognizer is unavailable');
  mockRecognizer.dispatchEvent(new Event(type));
};
jest.mock('react-speech-recognition', () => ({
  __esModule: true,
  default: {
    startListening: (...args: unknown[]) => mockStart(...args),
    stopListening: () => mockStop(),
    abortListening: () => mockAbort(),
    getRecognition: () => mockRecognizer,
  },
  useSpeechRecognition: () => ({
    listening: mockListening,
    finalTranscript: mockFinalTranscript,
    interimTranscript: mockInterimTranscript,
    resetTranscript: () => {
      mockResetTranscript();
      mockFinalTranscript = '';
      mockInterimTranscript = '';
    },
    isMicrophoneAvailable: mockAvailable,
    browserSupportsSpeechRecognition: mockSupported,
  }),
}));
jest.mock('recoil', () => ({
  useRecoilState: (key: string) => [key === 'language' ? 'zh-TW' : mockAutoTranscribeAudio],
}));
jest.mock('~/store', () => ({
  __esModule: true,
  default: { languageSTT: 'language', autoTranscribeAudio: 'continuous' },
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('@librechat/client', () => ({ useToastContext: () => ({ showToast: mockToast }) }));
jest.mock('librechat-data-provider/react-query', () => ({
  useGetCustomConfigSpeechQuery: () => ({ data: {} }),
}));

describe('browser speech recognition', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockListening = false;
    mockAvailable = true;
    mockFinalTranscript = '';
    mockInterimTranscript = '';
    mockSupported = true;
    mockAutoTranscribeAudio = true;
    mockPendingAbort = null;
    mockRecognizer = new EventTarget();
    mockAbort.mockImplementation(() => mockPendingAbort ?? Promise.resolve());
  });

  afterEach(() => jest.useRealTimers());

  it('starts the browser recognizer immediately with the selected language and continuous setting', () => {
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(23));

    expect(mockStart).toHaveBeenCalledWith({ language: 'zh-TW', continuous: true });
    expect(mockStop).not.toHaveBeenCalled();
  });

  it('keeps browser recognition continuous when silence auto-transcription is disabled', () => {
    mockAutoTranscribeAudio = false;
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording());

    expect(mockStart).toHaveBeenCalledWith({ language: 'zh-TW', continuous: true });
  });

  it('waits for browser audio capture before showing the recording state', () => {
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(36));
    mockListening = true;
    rerender();
    expect(result.current.isStarting).toBe(true);
    expect(result.current.isListening).toBe(false);

    act(() => emitAudioEvent('audiostart'));
    expect(result.current.isStarting).toBe(false);
    expect(result.current.isListening).toBe(true);

    act(() => emitAudioEvent('audioend'));
    expect(result.current.isStarting).toBe(true);
    expect(result.current.isListening).toBe(false);

    act(() => emitAudioEvent('audiostart'));
    expect(result.current.isStarting).toBe(false);
    expect(result.current.isListening).toBe(true);
  });

  it('does not react to late audio events after cancellation', () => {
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(37));
    mockListening = true;
    rerender();
    act(() => result.current.abortRecording());
    act(() => emitAudioEvent('audiostart'));

    expect(result.current.isStarting).toBe(false);
    expect(result.current.isListening).toBe(false);
  });

  it('does not take over a recognizer that was already listening', () => {
    mockListening = true;
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(38));

    expect(mockStart).not.toHaveBeenCalled();
    expect(result.current.isStarting).toBe(false);
  });

  it('does not start without a verifiable browser audio-start signal', () => {
    mockRecognizer = null;
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(39));

    expect(mockStart).not.toHaveBeenCalled();
    expect(result.current.isStarting).toBe(false);
    expect(result.current.isListening).toBe(false);
    expect(mockToast).toHaveBeenCalledWith({
      message: 'com_ui_speech_start_failed',
      status: 'error',
    });
  });

  it('clears the requesting state when recognition start rejects', async () => {
    mockStart.mockRejectedValueOnce(new Error('start failed'));
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    await act(async () => {
      result.current.startRecording(40);
      await Promise.resolve();
    });

    expect(result.current.isStarting).toBe(false);
    expect(result.current.isListening).toBe(false);
    expect(mockToast).toHaveBeenCalledWith({
      message: 'com_ui_speech_start_failed',
      status: 'error',
    });
  });

  it('does not report an old start failure after its take was cancelled', async () => {
    let rejectStart!: (reason: Error) => void;
    mockStart.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectStart = reject;
        }),
    );
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(42));
    act(() => result.current.abortRecording());
    await act(async () => rejectStart(new Error('late start failure')));

    expect(result.current.isStarting).toBe(false);
    expect(mockToast).not.toHaveBeenCalledWith({
      message: 'com_ui_speech_start_failed',
      status: 'error',
    });
  });

  it('leaves the requesting state if microphone access is lost', () => {
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(41));
    mockAvailable = false;
    rerender();

    expect(result.current.isStarting).toBe(false);
    expect(result.current.isListening).toBe(false);
    expect(mockAbort).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith({
      message: 'com_ui_microphone_unavailable',
      status: 'error',
    });
  });

  it('reports unsupported browsers without starting recognition', () => {
    mockSupported = false;
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording());

    expect(mockStart).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith({
      message: 'com_ui_speech_not_supported',
      status: 'error',
    });
  });

  it('reports an unavailable microphone without starting recognition', () => {
    mockAvailable = false;
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording());

    expect(mockStart).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith({
      message: 'com_ui_microphone_unavailable',
      status: 'error',
    });
  });

  it('delivers interim and final text with the active take ID', () => {
    const setText = jest.fn();
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(setText, jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(24));
    mockInterimTranscript = 'Hello';
    rerender();
    mockFinalTranscript = 'Hello there';
    rerender();

    expect(setText).toHaveBeenNthCalledWith(1, 'Hello', 24);
    expect(setText).toHaveBeenNthCalledWith(2, 'Hello there', 24);
  });

  it('keeps earlier final words while a later phrase is interim', () => {
    const setText = jest.fn();
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(setText, jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(33));
    act(() => emitAudioEvent('audiostart'));
    mockFinalTranscript = 'I need to fly';
    rerender();
    mockInterimTranscript = 'from Kuala Lumpur';
    rerender();
    mockFinalTranscript = 'I need to fly from Kuala Lumpur';
    mockInterimTranscript = '';
    rerender();

    expect(setText).toHaveBeenNthCalledWith(1, 'I need to fly', 33);
    expect(setText).toHaveBeenNthCalledWith(2, 'I need to fly from Kuala Lumpur', 33);
    expect(setText).toHaveBeenCalledTimes(2);
  });

  it('does not duplicate a committed phrase echoed in the next interim result', () => {
    const setText = jest.fn();
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(setText, jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(34));
    act(() => emitAudioEvent('audiostart'));
    mockFinalTranscript = '我要去';
    rerender();
    mockInterimTranscript = '我要去吉隆坡';
    rerender();

    expect(setText).toHaveBeenLastCalledWith('我要去吉隆坡', 34);
  });

  it('keeps the final sentence delivered as recognition stops', async () => {
    const setText = jest.fn();
    const onTranscriptionSettled = jest.fn();
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(setText, jest.fn(), onTranscriptionSettled, -1),
    );

    act(() => result.current.startRecording(35));
    act(() => emitAudioEvent('audiostart'));
    mockFinalTranscript = 'I need to fly';
    rerender();
    mockInterimTranscript = 'from Kuala Lumpur';
    rerender();

    mockStop.mockImplementationOnce(async () => {
      mockFinalTranscript = 'I need to fly from Kuala Lumpur';
      mockInterimTranscript = '';
      rerender();
    });
    await act(async () => result.current.stopRecording());

    expect(setText).toHaveBeenLastCalledWith('I need to fly from Kuala Lumpur', 35);
    expect(onTranscriptionSettled).toHaveBeenCalledWith(35);
  });

  it('sends the final transcript after the configured auto-send delay', () => {
    jest.useFakeTimers();
    const onTranscriptionComplete = jest.fn();
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), onTranscriptionComplete, jest.fn(), 0),
    );

    act(() => result.current.startRecording(25));
    mockFinalTranscript = 'Recognized words';
    rerender();
    act(() => jest.runOnlyPendingTimers());

    expect(onTranscriptionComplete).toHaveBeenCalledWith('Recognized words', 25);
    expect(mockResetTranscript).toHaveBeenCalledTimes(2);
  });

  it('stops the recognizer and settles the stopped take', async () => {
    const onTranscriptionSettled = jest.fn();
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), onTranscriptionSettled, -1),
    );

    act(() => result.current.startRecording(26));
    await act(async () => result.current.stopRecording());

    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(onTranscriptionSettled).toHaveBeenCalledWith(26);
  });

  it('does not stop a shared recognizer when this hook did not start a take', async () => {
    mockListening = true;
    const onTranscriptionSettled = jest.fn();
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), onTranscriptionSettled, -1),
    );

    act(() => result.current.abortRecording());
    await act(async () => result.current.stopRecording());

    expect(mockAbort).not.toHaveBeenCalled();
    expect(mockStop).not.toHaveBeenCalled();
    expect(mockResetTranscript).not.toHaveBeenCalled();
    expect(onTranscriptionSettled).toHaveBeenCalledTimes(1);
  });

  it('cleans up only its own active recognizer when unmounted', () => {
    const { result, unmount } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(28));
    unmount();

    expect(mockAbort).toHaveBeenCalledTimes(1);
    expect(mockResetTranscript).toHaveBeenCalledTimes(2);
  });

  it('aborts the recognizer, clears pending auto-send and resets its transcript', () => {
    jest.useFakeTimers();
    const onTranscriptionComplete = jest.fn();
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), onTranscriptionComplete, jest.fn(), 0),
    );

    act(() => result.current.startRecording(27));
    mockFinalTranscript = 'Discard this';
    rerender();
    act(() => result.current.abortRecording());
    act(() => jest.runOnlyPendingTimers());

    expect(mockAbort).toHaveBeenCalledTimes(1);
    expect(mockResetTranscript).toHaveBeenCalledTimes(2);
    expect(onTranscriptionComplete).not.toHaveBeenCalled();
  });

  it('waits for cancellation to finish before starting the next take', async () => {
    let finishAbort!: () => void;
    mockPendingAbort = new Promise<void>((resolve) => {
      finishAbort = resolve;
    });
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(29));
    act(() => result.current.abortRecording());
    act(() => result.current.startRecording(30));

    expect(mockStart).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishAbort();
      await mockPendingAbort;
    });

    expect(mockStart).toHaveBeenCalledTimes(2);
    expect(mockStart).toHaveBeenLastCalledWith({ language: 'zh-TW', continuous: true });
  });

  it('does not restart a queued take if cancellation is requested again', async () => {
    let finishAbort!: () => void;
    mockPendingAbort = new Promise<void>((resolve) => {
      finishAbort = resolve;
    });
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), -1),
    );

    act(() => result.current.startRecording(31));
    act(() => result.current.abortRecording());
    act(() => result.current.startRecording(32));
    act(() => result.current.abortRecording());

    await act(async () => {
      finishAbort();
      await mockPendingAbort;
    });

    expect(mockStart).toHaveBeenCalledTimes(1);
  });
});
