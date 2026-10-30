import { createVoicePcmBenchmark } from './benchmark';

describe('Off disposal ownership', () => {
  const originalContext = window.AudioContext;
  const originalStream = window.MediaStream;
  afterEach(() => {
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: originalContext });
    Object.defineProperty(window, 'MediaStream', { configurable: true, value: originalStream });
    jest.restoreAllMocks();
  });
  function setup(close: () => Promise<void>, disconnect = jest.fn()) {
    const node = { connect: jest.fn(), disconnect, gain: { value: 0 }, fftSize: 512 };
    const context = {
      state: 'running',
      destination: {},
      onstatechange: null,
      createGain: () => node,
      createMediaStreamSource: () => node,
      createAnalyser: () => node,
      close: jest.fn(close),
    };
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: jest.fn(() => context),
    });
    Object.defineProperty(window, 'MediaStream', { configurable: true, value: jest.fn() });
    jest.spyOn(window, 'requestAnimationFrame').mockReturnValue(1);
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined);
    const mark = jest.fn();
    const benchmark = createVoicePcmBenchmark(mark);
    benchmark.attach('remote', { readyState: 'live' } as MediaStreamTrack);
    return { benchmark, mark, context };
  }
  it.each([false, true])(
    'shares the exact pending disposal and its rejection (%s)',
    async (rejectClose) => {
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      const pending = new Promise<void>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      const { benchmark, mark, context } = setup(() => pending);
      const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const first = benchmark.dispose();
      expect(benchmark.dispose()).toBe(first);
      let settled = false;
      const observed = first.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      for (let i = 0; i < 12; i++) await Promise.resolve();
      expect(settled).toBe(false);
      const cause = new DOMException('Browser context close rejected', 'InvalidStateError');
      if (rejectClose) reject(cause);
      else resolve();
      await observed;
      if (rejectClose) {
        await expect(first).rejects.toBe(cause);
        await expect(benchmark.dispose()).rejects.toBe(cause);
        expect(logged).toHaveBeenCalledWith(
          '[NaturalVoice] Benchmark context close failed',
          { state: 'running' },
          cause,
        );
        expect(mark).toHaveBeenCalledWith(
          'benchmark.close_failed',
          undefined,
          'VOICE_BENCHMARK_CLOSE_FAILED',
        );
      } else await expect(first).resolves.toBeUndefined();
      expect(benchmark.dispose()).toBe(first);
      expect(context.close).toHaveBeenCalledTimes(1);
      expect(context.onstatechange).toBeNull();
    },
  );
  it('still attempts context close when disconnect throws, retaining both original failures', async () => {
    const disconnectError = new Error('disconnect rejected');
    const closeError = new Error('close rejected');
    const { benchmark, context } = setup(
      () => Promise.reject(closeError),
      jest.fn(() => {
        throw disconnectError;
      }),
    );
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(benchmark.dispose()).rejects.toMatchObject({
      errors: expect.arrayContaining([disconnectError, closeError]),
    });
    expect(context.close).toHaveBeenCalledTimes(1);
  });
});

it('stops sampling while AudioContext is suspended and resumes sampling when it recovers', async () => {
  const originalContext = window.AudioContext;
  const originalStream = window.MediaStream;
  const originalFrame = window.requestAnimationFrame;
  const originalCancel = window.cancelAnimationFrame;
  let state: AudioContextState = 'suspended';
  let nextFrame: FrameRequestCallback | undefined;
  let frameId = 0;
  const source = { connect: jest.fn(), disconnect: jest.fn() };
  const analyser = {
    fftSize: 512,
    connect: jest.fn(),
    disconnect: jest.fn(),
    getFloatTimeDomainData: jest.fn((buffer: Float32Array) => buffer.fill(0)),
  };
  const output = { gain: { value: 0 }, connect: jest.fn(), disconnect: jest.fn() };
  const context = {
    get state() {
      return state;
    },
    destination: {},
    onstatechange: null as (() => void) | null,
    createGain: jest.fn(() => output),
    createMediaStreamSource: jest.fn(() => source),
    createAnalyser: jest.fn(() => analyser),
    resume: jest
      .fn<Promise<void>, []>()
      .mockRejectedValueOnce(new Error('resume blocked'))
      .mockImplementation(async () => {
        state = 'running';
        context.onstatechange?.();
      }),
    close: jest.fn().mockResolvedValue(undefined),
  };
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    value: jest.fn(() => context),
  });
  Object.defineProperty(window, 'MediaStream', { configurable: true, value: jest.fn() });
  window.requestAnimationFrame = jest.fn((callback: FrameRequestCallback) => {
    nextFrame = callback;
    frameId += 1;
    return frameId;
  });
  window.cancelAnimationFrame = jest.fn();

  try {
    const mark = jest.fn();
    const benchmark = createVoicePcmBenchmark(mark);
    benchmark.attach('remote', { readyState: 'live' } as MediaStreamTrack);
    await Promise.resolve();
    await Promise.resolve();

    expect(context.resume).toHaveBeenCalledTimes(1);
    expect(mark).toHaveBeenCalledWith(
      'benchmark.context_unavailable',
      undefined,
      'VOICE_BENCHMARK_CONTEXT_RESUME_FAILED',
    );
    expect(window.requestAnimationFrame).not.toHaveBeenCalled();

    await benchmark.resume();
    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(nextFrame).toEqual(expect.any(Function));

    nextFrame!(16);
    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(2);
    state = 'suspended';
    context.onstatechange?.();
    expect(window.cancelAnimationFrame).toHaveBeenCalledWith(2);

    await benchmark.resume();
    expect(window.requestAnimationFrame).toHaveBeenCalledTimes(3);
    await benchmark.dispose();
  } finally {
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: originalContext,
    });
    Object.defineProperty(window, 'MediaStream', {
      configurable: true,
      value: originalStream,
    });
    window.requestAnimationFrame = originalFrame;
    window.cancelAnimationFrame = originalCancel;
  }
});

it('records remote PCM edges without routing assistant audio into the speaker', async () => {
  const originalContext = window.AudioContext;
  const originalStream = window.MediaStream;
  const originalFrame = window.requestAnimationFrame;
  const originalCancel = window.cancelAnimationFrame;
  let nextFrame: FrameRequestCallback | undefined;
  let amplitude = 0;
  const source = { connect: jest.fn(), disconnect: jest.fn() };
  const analyser = {
    fftSize: 0,
    connect: jest.fn(),
    disconnect: jest.fn(),
    getFloatTimeDomainData: jest.fn((buffer: Float32Array) => buffer.fill(amplitude)),
  };
  const silentOutput = { gain: { value: 1 }, connect: jest.fn(), disconnect: jest.fn() };
  const context = {
    state: 'running',
    destination: {},
    createGain: jest.fn(() => silentOutput),
    createMediaStreamSource: jest.fn(() => source),
    createAnalyser: jest.fn(() => analyser),
    close: jest.fn().mockResolvedValue(undefined),
  };
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    value: jest.fn(() => context),
  });
  Object.defineProperty(window, 'MediaStream', {
    configurable: true,
    value: jest.fn(),
  });
  window.requestAnimationFrame = jest.fn((callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  window.cancelAnimationFrame = jest.fn();
  try {
    const mark = jest.fn();
    const benchmark = createVoicePcmBenchmark(mark);
    benchmark.attach('remote', { readyState: 'live' } as MediaStreamTrack);
    expect(silentOutput.gain.value).toBe(0);
    expect(source.connect).toHaveBeenCalledWith(analyser);
    expect(analyser.connect).toHaveBeenCalledWith(silentOutput);
    expect(silentOutput.connect).toHaveBeenCalledWith(context.destination);

    nextFrame!(0);
    amplitude = 0.1;
    nextFrame!(16);
    amplitude = 0;
    nextFrame!(32);
    expect(mark).toHaveBeenCalledWith('benchmark.remote_start', 16, undefined, {
      sample_rms: expect.any(Number),
      sample_peak: expect.any(Number),
    });
    expect(mark).toHaveBeenCalledWith('benchmark.remote_end', 16, undefined, {
      sample_rms: expect.any(Number),
      sample_peak: expect.any(Number),
    });

    analyser.getFloatTimeDomainData.mockImplementationOnce(() => {
      throw new Error('sample unavailable');
    });
    nextFrame!(48);
    expect(mark).toHaveBeenCalledWith(
      'benchmark.remote_unavailable',
      16,
      'VOICE_BENCHMARK_SAMPLE_FAILED',
    );
    expect(mark).toHaveBeenCalledWith('benchmark.remote_track_removed', undefined, undefined);
    await Promise.all([benchmark.dispose(), benchmark.dispose()]);
    await benchmark.dispose();
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(mark).not.toHaveBeenCalledWith(
      'benchmark.close_failed',
      undefined,
      'VOICE_BENCHMARK_CLOSE_FAILED',
    );
  } finally {
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: originalContext,
    });
    Object.defineProperty(window, 'MediaStream', {
      configurable: true,
      value: originalStream,
    });
    window.requestAnimationFrame = originalFrame;
    window.cancelAnimationFrame = originalCancel;
  }
});

it('records audio-element PCM output separately and releases its capture track', async () => {
  const originalContext = window.AudioContext;
  const originalFrame = window.requestAnimationFrame;
  const originalCancel = window.cancelAnimationFrame;
  let nextFrame: FrameRequestCallback | undefined;
  let amplitude = 0;
  const source = { connect: jest.fn(), disconnect: jest.fn() };
  const analyser = {
    fftSize: 512,
    connect: jest.fn(),
    disconnect: jest.fn(),
    getFloatTimeDomainData: jest.fn((buffer: Float32Array) => buffer.fill(amplitude)),
  };
  const silentOutput = { gain: { value: 1 }, connect: jest.fn(), disconnect: jest.fn() };
  const context = {
    state: 'running',
    destination: {},
    onstatechange: null,
    createGain: jest.fn(() => silentOutput),
    createMediaStreamSource: jest.fn(() => source),
    createAnalyser: jest.fn(() => analyser),
    close: jest.fn().mockResolvedValue(undefined),
  };
  const captureTrack = { readyState: 'live', stop: jest.fn() };
  const capturedStream = {
    getAudioTracks: () => [captureTrack],
    getTracks: () => [captureTrack],
  } as unknown as MediaStream;
  const captureStream = jest.fn(() => capturedStream);
  const audio = { captureStream } as unknown as HTMLAudioElement;
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    value: jest.fn(() => context),
  });
  window.requestAnimationFrame = jest.fn((callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  window.cancelAnimationFrame = jest.fn();

  try {
    const mark = jest.fn();
    const benchmark = createVoicePcmBenchmark(mark);
    benchmark.attachOutput(audio);

    expect(captureStream).toHaveBeenCalledTimes(1);
    expect(context.createMediaStreamSource).toHaveBeenCalledWith(capturedStream);
    expect(silentOutput.gain.value).toBe(0);
    nextFrame!(0);
    amplitude = 0.1;
    nextFrame!(16);
    expect(mark).toHaveBeenCalledWith('benchmark.output_start', 16, undefined, {
      sample_rms: expect.any(Number),
      sample_peak: expect.any(Number),
    });

    benchmark.remove('output');
    expect(captureTrack.stop).toHaveBeenCalledTimes(1);
    expect(mark).toHaveBeenCalledWith('benchmark.output_track_removed', undefined, undefined);
    await benchmark.dispose();
    expect(context.close).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: originalContext,
    });
    window.requestAnimationFrame = originalFrame;
    window.cancelAnimationFrame = originalCancel;
  }
});

it('observes the playback-owned stream without stopping its track', async () => {
  const originalContext = window.AudioContext;
  const originalStream = window.MediaStream;
  const originalFrame = window.requestAnimationFrame;
  const originalCancel = window.cancelAnimationFrame;
  let nextFrame: FrameRequestCallback | undefined;
  let amplitude = 0;
  const source = { connect: jest.fn(), disconnect: jest.fn() };
  const analyser = {
    fftSize: 512,
    connect: jest.fn(),
    disconnect: jest.fn(),
    getFloatTimeDomainData: jest.fn((buffer: Float32Array) => buffer.fill(amplitude)),
  };
  const silentOutput = { gain: { value: 1 }, connect: jest.fn(), disconnect: jest.fn() };
  const context = {
    state: 'running',
    destination: {},
    onstatechange: null,
    createGain: jest.fn(() => silentOutput),
    createMediaStreamSource: jest.fn((_stream: MediaStream) => source),
    createAnalyser: jest.fn(() => analyser),
    close: jest.fn().mockResolvedValue(undefined),
  };
  const playbackTrack = { readyState: 'live', stop: jest.fn() };
  const captureTrack = { readyState: 'live', stop: jest.fn() };
  class TestMediaStream {
    constructor(readonly tracks: MediaStreamTrack[] = []) {}

    getAudioTracks() {
      return this.tracks;
    }

    getTracks() {
      return this.tracks;
    }
  }
  const playbackStream = new TestMediaStream([playbackTrack as unknown as MediaStreamTrack]);
  const renderedStream = new TestMediaStream([captureTrack as unknown as MediaStreamTrack]);
  const captureStream = jest.fn(() => renderedStream as unknown as MediaStream);
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    value: jest.fn(() => context),
  });
  Object.defineProperty(window, 'MediaStream', {
    configurable: true,
    value: TestMediaStream,
  });
  window.requestAnimationFrame = jest.fn((callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  window.cancelAnimationFrame = jest.fn();

  try {
    const mark = jest.fn();
    const benchmark = createVoicePcmBenchmark(mark);
    benchmark.attachOutput({
      srcObject: playbackStream,
      captureStream,
    } as unknown as HTMLAudioElement);

    expect(captureStream).toHaveBeenCalledTimes(1);
    expect(context.createMediaStreamSource).toHaveBeenCalledTimes(2);
    const analyzedStreams = context.createMediaStreamSource.mock.calls.map(([stream]) => stream);
    expect(analyzedStreams).toEqual([playbackStream, renderedStream]);
    nextFrame!(0);
    amplitude = 0.1;
    nextFrame!(16);
    expect(mark).toHaveBeenCalledWith('benchmark.output_input_start', 16, undefined, {
      sample_rms: expect.any(Number),
      sample_peak: expect.any(Number),
    });
    expect(mark).toHaveBeenCalledWith('benchmark.output_start', 16, undefined, {
      sample_rms: expect.any(Number),
      sample_peak: expect.any(Number),
    });

    benchmark.remove('output_input');
    expect(playbackTrack.stop).not.toHaveBeenCalled();
    benchmark.remove('output');
    expect(captureTrack.stop).toHaveBeenCalledTimes(1);
    await benchmark.dispose();
    expect(playbackTrack.stop).not.toHaveBeenCalled();
    expect(captureTrack.stop).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(window, 'AudioContext', {
      configurable: true,
      value: originalContext,
    });
    Object.defineProperty(window, 'MediaStream', {
      configurable: true,
      value: originalStream,
    });
    window.requestAnimationFrame = originalFrame;
    window.cancelAnimationFrame = originalCancel;
  }
});

it('does not claim remote audio onset when the track is unavailable', async () => {
  const mark = jest.fn();
  const benchmark = createVoicePcmBenchmark(mark);
  benchmark.attach('remote', undefined);
  expect(mark).toHaveBeenCalledWith(
    'benchmark.remote_unavailable',
    undefined,
    'VOICE_BENCHMARK_TRACK_UNAVAILABLE',
  );
  expect(mark).not.toHaveBeenCalledWith('benchmark.remote_start', expect.anything(), undefined);
  await benchmark.dispose();
});

it('records bounded mic/playback envelope correlation with estimated lag, without PCM', async () => {
  const originalContext = window.AudioContext;
  const originalStream = window.MediaStream;
  const originalFrame = window.requestAnimationFrame;
  const originalCancel = window.cancelAnimationFrame;
  let nextFrame: FrameRequestCallback | undefined;
  let frameIndex = 0;
  let currentChannel = '';
  const samples = Array.from(
    { length: 100 },
    (_, index) => 0.04 + Math.sin(index * 1.7) * 0.012 + Math.cos(index * 0.41) * 0.008,
  );
  class TestMediaStream {
    constructor(readonly tracks: Array<{ role: string }> = []) {}
    getTracks() {
      return this.tracks;
    }
  }
  const context = {
    state: 'running',
    destination: {},
    onstatechange: null,
    createGain: () => ({ gain: { value: 1 }, connect: jest.fn(), disconnect: jest.fn() }),
    createMediaStreamSource: (stream: TestMediaStream) => {
      currentChannel = stream.tracks[0]?.role ?? '';
      return { connect: jest.fn(), disconnect: jest.fn() };
    },
    createAnalyser: () => {
      const channel = currentChannel;
      const analyser = {
        fftSize: 512,
        connect: jest.fn(),
        disconnect: jest.fn(),
        getFloatTimeDomainData: (buffer: Float32Array) => {
          const sourceIndex = channel === 'input' ? frameIndex - 3 : frameIndex;
          buffer.fill(sourceIndex < 0 ? 0 : samples[sourceIndex % samples.length]);
        },
      };
      return analyser;
    },
    close: jest.fn().mockResolvedValue(undefined),
  };
  Object.defineProperty(window, 'AudioContext', {
    configurable: true,
    value: jest.fn(() => context),
  });
  Object.defineProperty(window, 'MediaStream', { configurable: true, value: TestMediaStream });
  window.requestAnimationFrame = jest.fn((callback: FrameRequestCallback) => {
    nextFrame = callback;
    return 1;
  });
  window.cancelAnimationFrame = jest.fn();
  try {
    const mark = jest.fn();
    const benchmark = createVoicePcmBenchmark(mark);
    benchmark.attach('input', { readyState: 'live', role: 'input' } as unknown as MediaStreamTrack);
    benchmark.attach('output', {
      readyState: 'live',
      role: 'output',
    } as unknown as MediaStreamTrack);
    for (frameIndex = 0; frameIndex < 80; frameIndex++) nextFrame!(frameIndex * 20);
    const correlation = mark.mock.calls.find(
      ([name]) => name === 'benchmark.input_output_correlation',
    );
    expect(correlation).toBeDefined();
    expect(correlation?.[3].input_output_envelope_correlation).toBeGreaterThan(0.9);
    expect(correlation?.[3].input_output_lag_ms).toBeCloseTo(60, 0);
    expect(JSON.stringify(mark.mock.calls)).not.toContain('pcm');
    await benchmark.dispose();
  } finally {
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: originalContext });
    Object.defineProperty(window, 'MediaStream', { configurable: true, value: originalStream });
    window.requestAnimationFrame = originalFrame;
    window.cancelAnimationFrame = originalCancel;
  }
});
