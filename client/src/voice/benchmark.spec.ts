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
    expect(mark).toHaveBeenCalledWith('benchmark.remote_start', 16, undefined);
    expect(mark).toHaveBeenCalledWith('benchmark.remote_end', 16, undefined);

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
