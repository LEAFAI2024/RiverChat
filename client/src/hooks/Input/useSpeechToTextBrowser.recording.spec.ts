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
let mockAutoSendText = -1;
let mockAutoTranscribeAudio = true;
jest.mock('react-speech-recognition', () => ({
  __esModule: true,
  default: {
    startListening: (...args: unknown[]) => mockStart(...args),
    stopListening: () => mockStop(),
    abortListening: () => mockAbort(),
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
    browserSupportsSpeechRecognition: true,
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

describe('native browser recording controls', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAbort.mockResolvedValue(undefined);
    mockListening = false;
    mockAvailable = true;
    mockFinalTranscript = '';
    mockInterimTranscript = '';
    mockAutoSendText = -1;
    mockAutoTranscribeAudio = true;
  });
  afterEach(() => jest.useRealTimers());
  it('starts continuous dictation with the selected language', () => {
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), mockAutoSendText),
    );
    act(() => result.current.startRecording());
    expect(mockStart).toHaveBeenCalledWith({ language: 'zh-TW', continuous: true });
    expect(mockStop).not.toHaveBeenCalled();
  });
  it('does not stop when start is requested while already listening', () => {
    mockListening = true;
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), mockAutoSendText),
    );
    act(() => result.current.startRecording());
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockStop).not.toHaveBeenCalled();
  });
  it('settles a stop request made while idle without starting the microphone', async () => {
    const onTranscriptionSettled = jest.fn();
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), onTranscriptionSettled, mockAutoSendText),
    );
    await act(async () => result.current.stopRecording());
    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(mockStart).not.toHaveBeenCalled();
    expect(onTranscriptionSettled).toHaveBeenCalledTimes(1);
  });
  it('blocks recording and reports unavailable microphone', () => {
    mockAvailable = false;
    const { result } = renderHook(() =>
      useSpeechToTextBrowser(jest.fn(), jest.fn(), jest.fn(), mockAutoSendText),
    );
    act(() => result.current.startRecording());
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith({
      message: 'com_ui_microphone_unavailable',
      status: 'error',
    });
  });
  it('processes identical interim and final transcripts after auto-send resets them', () => {
    jest.useFakeTimers();
    mockAutoSendText = 0;
    const setText = jest.fn();
    const onTranscriptionComplete = jest.fn();
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(setText, onTranscriptionComplete, jest.fn(), mockAutoSendText),
    );

    act(() => result.current.startRecording(23));
    mockInterimTranscript = 'Hello again';
    mockFinalTranscript = 'Hello again';
    rerender();
    expect(setText).toHaveBeenCalledTimes(2);
    act(() => jest.runOnlyPendingTimers());
    expect(onTranscriptionComplete).toHaveBeenNthCalledWith(1, 'Hello again', 23);
    expect(mockResetTranscript).toHaveBeenCalledTimes(2);

    mockInterimTranscript = '';
    mockFinalTranscript = '';
    rerender();
    mockInterimTranscript = 'Hello again';
    mockFinalTranscript = 'Hello again';
    rerender();

    expect(setText).toHaveBeenCalledTimes(4);
    act(() => jest.runOnlyPendingTimers());
    expect(onTranscriptionComplete).toHaveBeenNthCalledWith(2, 'Hello again', 23);
    expect(mockResetTranscript).toHaveBeenCalledTimes(3);
  });

  it('accepts the same final transcript in consecutive recordings with auto-send off', async () => {
    const setText = jest.fn();
    const onTranscriptionSettled = jest.fn();
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(setText, jest.fn(), onTranscriptionSettled, mockAutoSendText),
    );

    act(() => result.current.startRecording(24));
    mockListening = true;
    rerender();
    mockFinalTranscript = 'same words';
    rerender();
    expect(setText).toHaveBeenNthCalledWith(1, 'same words', 24);

    await act(async () => result.current.stopRecording());
    mockListening = false;
    rerender();

    act(() => result.current.startRecording(25));
    mockListening = true;
    rerender();
    mockFinalTranscript = 'same words';
    rerender();

    expect(setText).toHaveBeenNthCalledWith(2, 'same words', 25);
  });

  it('does not apply a transcript that arrives after cancellation', () => {
    jest.useFakeTimers();
    mockAutoSendText = 0;
    const setText = jest.fn();
    const onTranscriptionComplete = jest.fn();
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(setText, onTranscriptionComplete, jest.fn(), mockAutoSendText),
    );

    act(() => result.current.startRecording(30));
    act(() => result.current.abortRecording());
    mockFinalTranscript = 'late cancelled words';
    rerender();

    expect(setText).not.toHaveBeenCalled();
    act(() => jest.runOnlyPendingTimers());
    expect(onTranscriptionComplete).not.toHaveBeenCalled();
  });

  it('ignores a cancelled result while the next capture waits for the old recognizer to end', async () => {
    jest.useFakeTimers();
    mockAutoSendText = 0;
    let finishAbort: () => void = () => undefined;
    mockAbort.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishAbort = resolve;
      }),
    );
    const setText = jest.fn();
    const onTranscriptionComplete = jest.fn();
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(setText, onTranscriptionComplete, jest.fn(), mockAutoSendText),
    );

    act(() => result.current.startRecording(31));
    expect(mockStart).toHaveBeenCalledTimes(1);
    mockListening = true;
    rerender();

    act(() => result.current.abortRecording());
    mockListening = false;
    rerender();
    act(() => result.current.startRecording(32));
    expect(mockStart).toHaveBeenCalledTimes(1);

    mockFinalTranscript = 'stale words from the cancelled capture';
    rerender();
    expect(setText).not.toHaveBeenCalled();
    act(() => jest.runOnlyPendingTimers());
    expect(onTranscriptionComplete).not.toHaveBeenCalled();

    await act(async () => {
      finishAbort();
      await Promise.resolve();
    });
    expect(mockStart).toHaveBeenCalledTimes(2);

    mockFinalTranscript = 'words from the new capture';
    rerender();
    expect(setText).toHaveBeenCalledWith('words from the new capture', 32);
    act(() => jest.runOnlyPendingTimers());
    expect(onTranscriptionComplete).toHaveBeenCalledTimes(1);
    expect(onTranscriptionComplete).toHaveBeenCalledWith('words from the new capture', 32);
  });

  it('recovers for a later capture when abort rejects but owned stop succeeds', async () => {
    mockAbort.mockRejectedValueOnce(new Error('abort did not complete'));
    mockStop.mockResolvedValueOnce(undefined);
    const setText = jest.fn();
    const { result, rerender } = renderHook(() =>
      useSpeechToTextBrowser(setText, jest.fn(), jest.fn(), mockAutoSendText),
    );

    act(() => result.current.startRecording(40));
    mockListening = true;
    rerender();
    act(() => result.current.abortRecording());
    mockListening = false;
    rerender();
    act(() => result.current.startRecording(41));
    expect(mockStart).toHaveBeenCalledTimes(1);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(mockStart).toHaveBeenCalledTimes(2);

    mockFinalTranscript = 'recovered capture';
    rerender();
    expect(setText).toHaveBeenCalledWith('recovered capture', 41);
  });
});
