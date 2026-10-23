import { RecoilRoot } from 'recoil';
import { act, renderHook } from '@testing-library/react';
import SpeechRecognition from 'react-speech-recognition';
import useSpeechToTextBrowser from './useSpeechToTextBrowser';
import NativeRecognizer from './__tests__/nativeRecognizer';

jest.mock('react-speech-recognition/lib/NativeSpeechRecognition', () => {
  const Native = jest.requireActual('./__tests__/nativeRecognizer').default;
  return { __esModule: true, default: Native, isNative: (value: object) => value === Native };
});
jest.mock('~/store', () => ({
  __esModule: true,
  default: {
    languageSTT: jest.requireActual('recoil').atom({ key: 'sdkLanguage', default: 'en-US' }),
  },
}));
jest.mock('~/hooks', () => ({ useLocalize: () => (key: string) => key }));
jest.mock('@librechat/client', () => ({ useToastContext: () => ({ showToast: jest.fn() }) }));
jest.mock('librechat-data-provider/react-query', () => ({
  useGetCustomConfigSpeechQuery: () => ({ data: {} }),
}));

describe('browser dictation with the real recognition SDK', () => {
  beforeEach(() => SpeechRecognition.removePolyfill());
  afterEach(() => jest.useRealTimers());

  it('retains separate final phrases across the continuous restart boundary', async () => {
    const setText = jest.fn();
    const { result } = renderHook(() => useSpeechToTextBrowser(setText, jest.fn(), jest.fn(), -1), {
      wrapper: RecoilRoot,
    });
    await act(async () => result.current.startRecording(71));
    const native = NativeRecognizer.current;
    act(() => native.dispatchEvent(new Event('audiostart')));
    act(() => native.result('I need to fly', true));
    await act(async () => native.end());
    act(() => native.dispatchEvent(new Event('audiostart')));
    act(() => native.result('from Kuala Lumpur to Bangkok.', true));

    expect(native.lang).toBe('en-US');
    expect(native.starts).toBe(2);
    expect(setText).toHaveBeenLastCalledWith('I need to fly from Kuala Lumpur to Bangkok.', 71);
    await act(async () => result.current.abortRecording());
  });

  it('stops after a real SDK restart without losing the final result', async () => {
    const setText = jest.fn();
    const settled = jest.fn();
    const { result } = renderHook(() => useSpeechToTextBrowser(setText, jest.fn(), settled, -1), {
      wrapper: RecoilRoot,
    });
    await act(async () => result.current.startRecording(72));
    const native = NativeRecognizer.current;
    act(() => native.dispatchEvent(new Event('audiostart')));
    act(() => native.dispatchEvent(new Event('audioend')));
    let stopping!: Promise<void>;
    act(() => {
      stopping = result.current.stopRecording();
    });
    expect(native.stops).toBe(0);
    await act(async () => native.end());
    await act(async () => native.dispatchEvent(new Event('audiostart')));
    expect(native.stops).toBe(1);
    await act(async () => {
      native.result('A complete final sentence.', true);
      native.end();
      await stopping;
    });
    expect(setText).toHaveBeenLastCalledWith('A complete final sentence.', 72);
    expect(settled).toHaveBeenCalledWith(72);
    expect(native.starts).toBe(2);
  });

  it('can start a fresh take after cancelling during a continuous restart', async () => {
    const setText = jest.fn();
    const { result } = renderHook(() => useSpeechToTextBrowser(setText, jest.fn(), jest.fn(), -1), {
      wrapper: RecoilRoot,
    });
    await act(async () => result.current.startRecording(73));
    const native = NativeRecognizer.current;
    act(() => native.dispatchEvent(new Event('audiostart')));
    act(() => native.result('Cancelled phrase', false));
    act(() => native.dispatchEvent(new Event('audioend')));
    await act(async () => result.current.abortRecording());
    await act(async () => result.current.startRecording(74));
    act(() => native.dispatchEvent(new Event('audiostart')));
    act(() => native.result('A new phrase', false));
    act(() => native.result('A new phrase.', true));
    expect(setText).toHaveBeenLastCalledWith('A new phrase.', 74);
    await act(async () => result.current.abortRecording());
  });

  it.each([
    ['I need to fly', 'from Kuala Lumpur', 'I need to fly from Kuala Lumpur'],
    ['我要去', '吉隆坡', '我要去吉隆坡'],
    ['very', 'very good', 'very very good'],
  ])(
    'retains both final results in the same native session: %s / %s',
    async (first, second, expected) => {
      const setText = jest.fn();
      const { result } = renderHook(
        () => useSpeechToTextBrowser(setText, jest.fn(), jest.fn(), -1),
        {
          wrapper: RecoilRoot,
        },
      );
      await act(async () => result.current.startRecording(75));
      const native = NativeRecognizer.current;
      act(() => native.dispatchEvent(new Event('audiostart')));
      act(() => native.result(first, true));
      act(() => native.result(second, true));
      expect(setText).toHaveBeenLastCalledWith(expected, 75);
      await act(async () => result.current.abortRecording());
    },
  );

  it('revises only the interim result and preserves all finalized words', async () => {
    const setText = jest.fn();
    const { result } = renderHook(() => useSpeechToTextBrowser(setText, jest.fn(), jest.fn(), -1), {
      wrapper: RecoilRoot,
    });
    await act(async () => result.current.startRecording(76));
    const native = NativeRecognizer.current;
    act(() => native.dispatchEvent(new Event('audiostart')));
    act(() => native.result('Please book', true));
    act(() => native.result('a fly', false));
    act(() => native.result('a flight to Bangkok.', true));
    expect(setText).toHaveBeenLastCalledWith('Please book a flight to Bangkok.', 76);
    await act(async () => result.current.abortRecording());
  });

  it('clears prior native sessions when auto-send resets the transcript', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask'] });
    const complete = jest.fn();
    const setText = jest.fn();
    const { result } = renderHook(() => useSpeechToTextBrowser(setText, complete, jest.fn(), 3), {
      wrapper: RecoilRoot,
    });
    await act(async () => result.current.startRecording(77));
    const native = NativeRecognizer.current;
    act(() => native.dispatchEvent(new Event('audiostart')));
    act(() => native.result('First sentence.', true));
    await act(async () => native.end());
    act(() => native.dispatchEvent(new Event('audiostart')));
    await act(async () => jest.advanceTimersByTime(3000));
    expect(complete).toHaveBeenLastCalledWith('First sentence.', 77);
    act(() => native.dispatchEvent(new Event('audiostart')));
    act(() => native.result('Second sentence.', true));
    expect(setText).toHaveBeenLastCalledWith('Second sentence.', 77);
    await act(async () => result.current.abortRecording());
    jest.useRealTimers();
  });
});
