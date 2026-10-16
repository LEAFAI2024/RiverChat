import { act, renderHook } from '@testing-library/react';
import useSpeechToTextBrowser from './useSpeechToTextBrowser';

const mockStart = jest.fn();
const mockStop = jest.fn();
const mockToast = jest.fn();
const mockResetTranscript = jest.fn();
let mockListening = false;
let mockAvailable = true;
let mockFinalTranscript = '';
let mockInterimTranscript = '';
let mockAutoSendText = -1;
jest.mock('react-speech-recognition', () => ({
  __esModule: true,
  default: {
    startListening: (...args: unknown[]) => mockStart(...args),
    stopListening: () => mockStop(),
  },
  useSpeechRecognition: () => ({
    listening: mockListening,
    finalTranscript: mockFinalTranscript,
    interimTranscript: mockInterimTranscript,
    resetTranscript: () => mockResetTranscript(),
    isMicrophoneAvailable: mockAvailable,
    browserSupportsSpeechRecognition: true,
  }),
}));
jest.mock('recoil', () => ({
  useRecoilState: (key: string) => [key === 'language' ? 'zh-TW' : mockAutoSendText],
}));
jest.mock('~/store', () => ({
  __esModule: true,
  default: { languageSTT: 'language', autoSendText: 'send' },
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('@librechat/client', () => ({ useToastContext: () => ({ showToast: mockToast }) }));
jest.mock('librechat-data-provider/react-query', () => ({
  useGetCustomConfigSpeechQuery: () => ({ data: {} }),
}));

describe('native browser recording controls', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockListening = false;
    mockAvailable = true;
    mockFinalTranscript = '';
    mockInterimTranscript = '';
    mockAutoSendText = -1;
  });
  afterEach(() => jest.useRealTimers());
  it('starts continuous dictation with the selected language', () => {
    const { result } = renderHook(() => useSpeechToTextBrowser(jest.fn(), jest.fn()));
    act(() => result.current.startRecording());
    expect(mockStart).toHaveBeenCalledWith({ language: 'zh-TW', continuous: true });
    expect(mockStop).not.toHaveBeenCalled();
  });
  it('does not stop when start is requested while already listening', () => {
    mockListening = true;
    const { result } = renderHook(() => useSpeechToTextBrowser(jest.fn(), jest.fn()));
    act(() => result.current.startRecording());
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockStop).not.toHaveBeenCalled();
  });
  it('never starts the microphone when stop is requested while idle', () => {
    const { result } = renderHook(() => useSpeechToTextBrowser(jest.fn(), jest.fn()));
    act(() => result.current.stopRecording());
    expect(mockStop).toHaveBeenCalledTimes(1);
    expect(mockStart).not.toHaveBeenCalled();
  });
  it('blocks recording and reports unavailable microphone', () => {
    mockAvailable = false;
    const { result } = renderHook(() => useSpeechToTextBrowser(jest.fn(), jest.fn()));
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
    const { rerender } = renderHook(() => useSpeechToTextBrowser(setText, onTranscriptionComplete));

    mockInterimTranscript = 'Hello again';
    mockFinalTranscript = 'Hello again';
    rerender();
    expect(setText).toHaveBeenCalledTimes(2);
    act(() => jest.runOnlyPendingTimers());
    expect(onTranscriptionComplete).toHaveBeenNthCalledWith(1, 'Hello again');
    expect(mockResetTranscript).toHaveBeenCalledTimes(1);

    mockInterimTranscript = '';
    mockFinalTranscript = '';
    rerender();
    mockInterimTranscript = 'Hello again';
    mockFinalTranscript = 'Hello again';
    rerender();

    expect(setText).toHaveBeenCalledTimes(4);
    act(() => jest.runOnlyPendingTimers());
    expect(onTranscriptionComplete).toHaveBeenNthCalledWith(2, 'Hello again');
    expect(mockResetTranscript).toHaveBeenCalledTimes(2);
  });
});
