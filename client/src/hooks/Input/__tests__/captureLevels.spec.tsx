import { act, renderHook } from '@testing-library/react';
import { captureStream } from './captureStream';
import useAudioLevels from '../useAudioLevels';

describe('capture-owned visualization', () => {
  function graph(resume?: () => Promise<void>) {
    const disconnect = jest.fn();
    const connect = jest.fn();
    const close = jest.fn(async () => undefined);
    const analyser = {
      fftSize: 1024,
      getByteTimeDomainData: (buffer: Uint8Array) => buffer.fill(128),
    };
    const createMediaStreamSource = jest.fn(() => ({ connect, disconnect }));
    const context = jest.fn(() => ({
      state: resume ? 'suspended' : 'running',
      resume,
      close,
      createMediaStreamSource,
      createAnalyser: () => analyser,
    }));
    const previous = Object.getOwnPropertyDescriptor(window, 'AudioContext');
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: context });
    return {
      disconnect,
      close,
      createMediaStreamSource,
      restore: () => {
        if (previous) Object.defineProperty(window, 'AudioContext', previous);
        else Reflect.deleteProperty(window, 'AudioContext');
      },
    };
  }

  it('closes a failed audio graph without claiming a silent measurement', async () => {
    const fixture = graph(async () => {
      throw new Error('fixture-only failure');
    });
    const diagnostic = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const stream = captureStream();
      const { result, unmount } = renderHook(() => useAudioLevels(true, stream));
      await act(async () => undefined);
      expect(result.current()).toBeNull();
      expect(fixture.createMediaStreamSource).not.toHaveBeenCalled();
      expect(fixture.close).toHaveBeenCalledTimes(1);
      expect(diagnostic).toHaveBeenCalledWith('[SpeechToText] Capture visualization unavailable');
      unmount();
      expect(fixture.close).toHaveBeenCalledTimes(1);
    } finally {
      fixture.restore();
      diagnostic.mockRestore();
    }
  });

  it('does not attach a late resumed graph after unmount', async () => {
    let finish: () => void = () => {
      throw new Error('resume not requested');
    };
    const fixture = graph(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    try {
      const stream = captureStream();
      const { unmount } = renderHook(() => useAudioLevels(true, stream));
      unmount();
      await act(async () => finish());
      expect(fixture.createMediaStreamSource).not.toHaveBeenCalled();
      expect(fixture.close).toHaveBeenCalledTimes(1);
    } finally {
      fixture.restore();
    }
  });

  it('analyses the supplied capture and releases only its graph', () => {
    const fixture = graph();
    const stream = captureStream();
    const getTracks = jest.spyOn(stream, 'getTracks');
    try {
      const { result, unmount } = renderHook(() => useAudioLevels(true, stream));
      expect(fixture.createMediaStreamSource).toHaveBeenCalledWith(stream);
      expect(result.current()).toBe(0);
      unmount();
      expect(fixture.disconnect).toHaveBeenCalledTimes(1);
      expect(fixture.close).toHaveBeenCalledTimes(1);
      expect(getTracks).not.toHaveBeenCalled();
    } finally {
      fixture.restore();
    }
  });

  it('drops the old graph when capture is replaced or becomes inactive', async () => {
    const fixture = graph();
    const first = captureStream();
    const second = captureStream();
    try {
      const { result, rerender, unmount } = renderHook(
        ({ active, stream }) => useAudioLevels(active, stream),
        { initialProps: { active: true, stream: first } },
      );
      rerender({ active: true, stream: second });
      expect(fixture.createMediaStreamSource).toHaveBeenLastCalledWith(second);
      expect(fixture.close).toHaveBeenCalledTimes(1);
      await act(async () => rerender({ active: false, stream: second }));
      expect(result.current()).toBeNull();
      expect(fixture.close).toHaveBeenCalledTimes(2);
      unmount();
    } finally {
      fixture.restore();
    }
  });

  it('does not acquire another microphone for a recognizer without exposed PCM', () => {
    const getUserMedia = jest.fn();
    const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    try {
      const { result, unmount } = renderHook(() => useAudioLevels(true));
      expect(getUserMedia).not.toHaveBeenCalled();
      expect(result.current()).toBeNull();
      unmount();
    } finally {
      if (previous) Object.defineProperty(navigator, 'mediaDevices', previous);
      else Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });
});
