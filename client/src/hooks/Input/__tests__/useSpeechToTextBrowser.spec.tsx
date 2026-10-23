import React from 'react';
import { RecoilRoot } from 'recoil';
import { act, renderHook } from '@testing-library/react';
import useSpeechToTextBrowser from '../useSpeechToTextBrowser';

/**
 * Dropping a take. The auto-send timer is the load-bearing part: a transcript
 * that already landed will fire it after the user has cancelled, sending words
 * they just discarded.
 */

const mockAbortListening = jest.fn();
const mockStopListening = jest.fn();
const mockStartListening = jest.fn();
const mockResetTranscript = jest.fn();
let mockListening = false;
let mockFinalTranscript = '';
let mockInterimTranscript = '';
const mockRecognizer = new EventTarget();
/** Delivers a recognizer result the way the library does: a reducer update that
 *  reaches the consumer only on React's next commit. */
let mockDeliverFinal: (transcript: string) => void = () => undefined;
let mockDeliverInterim: (transcript: string) => void = () => undefined;

jest.mock('react-speech-recognition', () => {
  const { useState, useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: {
      startListening: (...args: unknown[]) => mockStartListening(...args),
      stopListening: (...args: unknown[]) => mockStopListening(...args),
      abortListening: (...args: unknown[]) => mockAbortListening(...args),
      getRecognition: () => mockRecognizer,
    },
    useSpeechRecognition: () => {
      const [finalTranscript, setFinalTranscript] = useState(mockFinalTranscript);
      const [interimTranscript, setInterimTranscript] = useState(mockInterimTranscript);
      mockDeliverFinal = setFinalTranscript;
      mockDeliverInterim = setInterimTranscript;
      useEffect(() => {
        mockRecognizer.dispatchEvent(
          Object.assign(new Event('result'), {
            results: [
              { 0: { transcript: finalTranscript }, isFinal: true },
              { 0: { transcript: interimTranscript }, isFinal: false },
            ],
          }),
        );
      }, [finalTranscript, interimTranscript]);
      return {
        listening: mockListening,
        finalTranscript,
        interimTranscript,
        resetTranscript: () => {
          mockResetTranscript();
          setFinalTranscript('');
          setInterimTranscript('');
        },
        isMicrophoneAvailable: true,
        browserSupportsSpeechRecognition: true,
      };
    },
  };
});

jest.mock('@librechat/client', () => ({
  useToastContext: () => ({ showToast: jest.fn() }),
}));

jest.mock('recoil', () => ({
  ...jest.requireActual('recoil'),
  useRecoilState: (key: string) => [key === 'language' ? 'en-US' : false],
}));
jest.mock('~/store', () => ({
  __esModule: true,
  default: { languageSTT: 'language' },
}));

jest.mock('librechat-data-provider/react-query', () => ({
  useGetCustomConfigSpeechQuery: () => ({ data: { sttExternal: false } }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
}));

const AUTO_SEND_SECONDS = 3;

function setup() {
  const setText = jest.fn();
  const onTranscriptionComplete = jest.fn();
  const onTranscriptionSettled = jest.fn();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <RecoilRoot>{children}</RecoilRoot>
  );
  const rendered = renderHook(
    () =>
      useSpeechToTextBrowser(
        setText,
        onTranscriptionComplete,
        onTranscriptionSettled,
        AUTO_SEND_SECONDS,
      ),
    { wrapper },
  );
  return { ...rendered, setText, onTranscriptionComplete, onTranscriptionSettled };
}

describe('useSpeechToTextBrowser', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers();
    mockFinalTranscript = '';
    mockInterimTranscript = '';
    mockListening = false;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('sends a landed transcript once the auto-send delay passes', () => {
    const { result, onTranscriptionComplete } = setup();
    act(() => result.current.startRecording());
    act(() => mockDeliverFinal('the words that landed'));

    act(() => {
      jest.advanceTimersByTime(AUTO_SEND_SECONDS * 1000);
    });
    expect(onTranscriptionComplete).toHaveBeenCalledWith('the words that landed', undefined);
  });

  it('keeps the finalized words visible alongside the current interim words', () => {
    const { result, rerender, setText } = setup();

    act(() => result.current.startRecording(23));
    mockListening = true;
    rerender();

    act(() => mockDeliverFinal('the first committed words'));
    act(() => mockDeliverInterim('and the next phrase'));

    expect(setText).toHaveBeenLastCalledWith('the first committed words and the next phrase', 23);
  });

  it('auto-sends finalized and current interim words together', () => {
    const { result, rerender, onTranscriptionComplete } = setup();

    act(() => result.current.startRecording(24));
    mockListening = true;
    rerender();
    act(() => mockDeliverFinal('the complete sentence'));
    act(() => mockDeliverInterim('with the final phrase'));
    act(() => jest.advanceTimersByTime(AUTO_SEND_SECONDS * 1000));

    expect(onTranscriptionComplete).toHaveBeenCalledWith(
      'the complete sentence with the final phrase',
      24,
    );
  });

  it('starts browser recognition in English continuous mode independent of silence auto-stop', () => {
    const { result } = setup();

    act(() => result.current.startRecording(25));

    expect(mockStartListening).toHaveBeenCalledWith({ language: 'en-US', continuous: true });
  });

  /* The take is cancelled after the transcript arrived but before the delay
     elapsed, which is the window where the words are already staged. */
  it('does not send a transcript after the take has been dropped', () => {
    mockFinalTranscript = 'the words that landed';
    const { result, onTranscriptionComplete } = setup();

    act(() => result.current.startRecording(8));
    mockListening = true;
    act(() => {
      result.current.abortRecording();
    });
    act(() => {
      jest.advanceTimersByTime(AUTO_SEND_SECONDS * 1000);
    });

    expect(onTranscriptionComplete).not.toHaveBeenCalled();
    expect(mockAbortListening).toHaveBeenCalled();
    expect(mockResetTranscript).toHaveBeenCalled();
  });

  /* `abortListening` is optional on the recogniser module, and stopping still
     has to drop the take rather than leaving the microphone running. */
  it('falls back to stopping when the module cannot abort', () => {
    const speech = jest.requireMock('react-speech-recognition').default as Record<string, unknown>;
    const abort = speech.abortListening;
    delete speech.abortListening;

    mockFinalTranscript = 'the words that landed';
    const { result, onTranscriptionComplete } = setup();
    act(() => result.current.startRecording(9));
    mockListening = true;
    act(() => {
      result.current.abortRecording();
    });
    act(() => {
      jest.advanceTimersByTime(AUTO_SEND_SECONDS * 1000);
    });

    expect(mockStopListening).toHaveBeenCalled();
    expect(onTranscriptionComplete).not.toHaveBeenCalled();
    speech.abortListening = abort;
  });

  it('settles only after the recognizer finishes stopping', async () => {
    let finishStop: () => void = () => undefined;
    mockStopListening.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishStop = resolve;
      }),
    );
    const { result, onTranscriptionSettled } = setup();

    let stopping: Promise<void> | undefined;
    act(() => result.current.startRecording(18));
    act(() => {
      stopping = result.current.stopRecording();
    });
    expect(onTranscriptionSettled).not.toHaveBeenCalled();

    await act(async () => {
      finishStop();
      await stopping;
    });
    expect(onTranscriptionSettled).toHaveBeenCalledTimes(1);
  });

  /* The final result arrives before the stop resolves, as the Web Speech API orders
     `result` ahead of `end`, but React has not committed it yet. Settling in that gap
     let an armed stop-and-send read the interim text, or nothing at all. */
  it('settles only after the final transcript reaches the composer', async () => {
    let finishStop: () => void = () => undefined;
    mockStopListening.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishStop = resolve;
      }),
    );
    const { result, setText, onTranscriptionSettled } = setup();

    let stopping: Promise<void> | undefined;
    act(() => result.current.startRecording(19));
    act(() => {
      stopping = result.current.stopRecording();
    });

    await act(async () => {
      mockRecognizer.dispatchEvent(
        Object.assign(new Event('result'), {
          results: [{ 0: { transcript: 'the final words' }, isFinal: true }],
        }),
      );
      finishStop();
      await stopping;
      expect(onTranscriptionSettled).not.toHaveBeenCalled();
    });

    expect(setText).toHaveBeenCalledWith('the final words', 19);
    expect(onTranscriptionSettled).toHaveBeenCalledTimes(1);
    expect(setText.mock.invocationCallOrder[0]).toBeLessThan(
      onTranscriptionSettled.mock.invocationCallOrder[0],
    );
  });

  it('stops only its own browser recognizer and clears pending send work on unmount', () => {
    mockFinalTranscript = 'the words that landed';
    const { result, unmount, onTranscriptionComplete } = setup();
    act(() => result.current.startRecording(17));

    unmount();
    jest.advanceTimersByTime(AUTO_SEND_SECONDS * 1000);

    expect(mockStartListening).toHaveBeenCalledTimes(1);
    expect(mockAbortListening).toHaveBeenCalledTimes(1);
    expect(mockResetTranscript).toHaveBeenCalled();
    expect(onTranscriptionComplete).not.toHaveBeenCalled();
  });

  it('does not stop a shared recognizer when this hook never started capture', () => {
    mockListening = true;
    const { result, unmount } = setup();

    act(() => result.current.abortRecording());
    expect(mockAbortListening).not.toHaveBeenCalled();
    expect(mockStopListening).not.toHaveBeenCalled();
    expect(mockResetTranscript).not.toHaveBeenCalled();

    unmount();

    expect(mockAbortListening).not.toHaveBeenCalled();
    expect(mockStopListening).not.toHaveBeenCalled();
  });
});
