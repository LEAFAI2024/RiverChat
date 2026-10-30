type Channel = 'input' | 'remote' | 'output' | 'output_input';
type Event = 'start' | 'end' | 'track_removed' | 'unavailable';
type Levels = {
  sample_rms?: number;
  sample_peak?: number;
  input_output_envelope_correlation?: number;
  input_output_lag_ms?: number;
};
type Mark = (event: string, sampleIntervalMs?: number, errorCode?: string, levels?: Levels) => void;

const START_RMS = 0.01;
const END_RMS = 0.005;

type Probe = {
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  samples: Float32Array<ArrayBuffer>;
  active: boolean;
};

export function createVoicePcmBenchmark(mark: Mark) {
  let context: AudioContext | undefined;
  let silentOutput: GainNode | undefined;
  let frame: number | undefined;
  let lastSample: number | undefined;
  let disposed = false;
  let disposal: Promise<void> | undefined;
  const probes = new Map<Channel, Probe>();
  const capturedStreams = new Map<Channel, MediaStream>();
  const envelopes: Array<{ input: number; output: number; time: number }> = [];
  let lastCorrelation = 0;

  const event = (
    channel: Channel,
    name: Event,
    sampleIntervalMs?: number,
    errorCode?: string,
    levels?: Levels,
  ) => {
    const eventName = `benchmark.${channel}_${name}`;
    if (levels) mark(eventName, sampleIntervalMs, errorCode, levels);
    else mark(eventName, sampleIntervalMs, errorCode);
  };

  const correlateEnvelopes = () => {
    if (envelopes.length < 24) return undefined;
    let best = { correlation: -1, lag: 0 };
    for (let lag = -24; lag <= 24; lag++) {
      const pairs: Array<[number, number]> = [];
      for (let index = 0; index < envelopes.length; index++) {
        const inputIndex = index + lag;
        if (inputIndex >= 0 && inputIndex < envelopes.length) {
          pairs.push([envelopes[inputIndex].input, envelopes[index].output]);
        }
      }
      if (pairs.length < 12) continue;
      const inputMean = pairs.reduce((sum, pair) => sum + pair[0], 0) / pairs.length;
      const outputMean = pairs.reduce((sum, pair) => sum + pair[1], 0) / pairs.length;
      let covariance = 0;
      let inputVariance = 0;
      let outputVariance = 0;
      for (const [input, output] of pairs) {
        const inputDelta = input - inputMean;
        const outputDelta = output - outputMean;
        covariance += inputDelta * outputDelta;
        inputVariance += inputDelta * inputDelta;
        outputVariance += outputDelta * outputDelta;
      }
      const denominator = Math.sqrt(inputVariance * outputVariance);
      const correlation = denominator > 1e-12 ? covariance / denominator : -1;
      if (correlation > best.correlation) best = { correlation, lag };
    }
    const first = envelopes[0];
    const last = envelopes[envelopes.length - 1];
    const interval = (last.time - first.time) / (envelopes.length - 1);
    return best.correlation < 0
      ? undefined
      : { correlation: best.correlation, lagMs: best.lag * interval };
  };

  const stopSampling = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    lastSample = undefined;
  };

  function scheduleSample() {
    if (!disposed && context?.state === 'running' && probes.size && frame === undefined) {
      frame = requestAnimationFrame(sample);
    }
  }

  const remove = (channel: Channel) => {
    const probe = probes.get(channel);
    const capturedStream = capturedStreams.get(channel);
    if (!probe && !capturedStream) return;
    if (probe) {
      probe.source.disconnect();
      probe.analyser.disconnect();
      probes.delete(channel);
      envelopes.length = 0;
      event(channel, 'track_removed');
    }
    if (capturedStream) {
      capturedStreams.delete(channel);
      capturedStream.getTracks().forEach((track) => track.stop());
    }
    if (!probes.size) stopSampling();
  };

  const resume = async () => {
    if (!context || disposed) return;
    if (context.state === 'running') {
      scheduleSample();
      return;
    }
    try {
      await context.resume();
      if ((context as AudioContext).state === 'running') {
        scheduleSample();
        return;
      }
    } catch {
      mark('benchmark.context_unavailable', undefined, 'VOICE_BENCHMARK_CONTEXT_RESUME_FAILED');
      return;
    }
    mark('benchmark.context_unavailable', undefined, 'VOICE_BENCHMARK_CONTEXT_SUSPENDED');
  };

  const sample = (now: number) => {
    frame = undefined;
    if (disposed) return;
    if (context?.state !== 'running') {
      lastSample = undefined;
      return;
    }
    const interval = lastSample === undefined ? undefined : now - lastSample;
    lastSample = now;
    let inputRms: number | undefined;
    let outputRms: number | undefined;
    for (const [channel, probe] of probes) {
      try {
        probe.analyser.getFloatTimeDomainData(probe.samples);
        let sum = 0;
        let peak = 0;
        for (const value of probe.samples) {
          sum += value * value;
          peak = Math.max(peak, Math.abs(value));
        }
        const rms = Math.sqrt(sum / probe.samples.length);
        if (!probe.active && rms >= START_RMS) {
          probe.active = true;
          event(channel, 'start', interval, undefined, { sample_rms: rms, sample_peak: peak });
        } else if (probe.active && rms < END_RMS) {
          probe.active = false;
          event(channel, 'end', interval, undefined, { sample_rms: rms, sample_peak: peak });
        }
        if (channel === 'input') inputRms = rms;
        if (channel === 'output') outputRms = rms;
      } catch {
        event(channel, 'unavailable', interval, 'VOICE_BENCHMARK_SAMPLE_FAILED');
        remove(channel);
      }
    }
    if (
      inputRms !== undefined &&
      outputRms !== undefined &&
      probes.get('input')?.active &&
      probes.get('output')?.active
    ) {
      envelopes.push({ input: inputRms, output: outputRms, time: now });
      if (envelopes.length > 90) envelopes.shift();
      if (now - lastCorrelation >= 1000) {
        lastCorrelation = now;
        const result = correlateEnvelopes();
        if (result) {
          mark('benchmark.input_output_correlation', interval, undefined, {
            input_output_envelope_correlation: result.correlation,
            input_output_lag_ms: result.lagMs,
          });
        }
      }
    } else {
      envelopes.length = 0;
      lastCorrelation = now;
    }
    if (probes.size) scheduleSample();
    else lastSample = undefined;
  };

  const attach = (
    channel: Channel,
    track: MediaStreamTrack | undefined,
    sourceStream?: MediaStream,
  ) => {
    if (disposed) {
      sourceStream?.getTracks().forEach((sourceTrack) => sourceTrack.stop());
      return;
    }
    remove(channel);
    if (!track || track.readyState !== 'live' || typeof AudioContext === 'undefined') {
      sourceStream?.getTracks().forEach((sourceTrack) => sourceTrack.stop());
      event(channel, 'unavailable', undefined, 'VOICE_BENCHMARK_TRACK_UNAVAILABLE');
      return;
    }
    try {
      if (!context) {
        context = new AudioContext();
        context.onstatechange = () => {
          if (disposed) return;
          if (context?.state === 'running') scheduleSample();
          else stopSampling();
          mark(
            context?.state === 'running'
              ? 'benchmark.context_running'
              : 'benchmark.context_unavailable',
            undefined,
            context?.state === 'running' ? undefined : 'VOICE_BENCHMARK_CONTEXT_SUSPENDED',
          );
        };
      }
      if (!silentOutput) {
        silentOutput = context.createGain();
        silentOutput.gain.value = 0;
        silentOutput.connect(context.destination);
      }
      const source = context.createMediaStreamSource(sourceStream ?? new MediaStream([track]));
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      analyser.connect(silentOutput);
      probes.set(channel, {
        source,
        analyser,
        samples: new Float32Array(
          new ArrayBuffer(analyser.fftSize * Float32Array.BYTES_PER_ELEMENT),
        ),
        active: false,
      });
      if (sourceStream) capturedStreams.set(channel, sourceStream);
      void resume();
      scheduleSample();
    } catch {
      sourceStream?.getTracks().forEach((sourceTrack) => sourceTrack.stop());
      event(channel, 'unavailable', undefined, 'VOICE_BENCHMARK_ATTACH_FAILED');
    }
  };

  const attachOutput = (audio: HTMLAudioElement) => {
    remove('output');
    remove('output_input');
    if (disposed) return;
    const attachedStream = audio.srcObject;
    if (typeof MediaStream !== 'undefined' && attachedStream instanceof MediaStream) {
      const attachedTrack = attachedStream
        .getAudioTracks()
        .find((candidate) => candidate.readyState === 'live');
      if (attachedTrack) {
        // This is the decoded track feeding the audio element, not rendered speaker output.
        // Keep it distinct from captureStream so its onset is not mislabeled as playback.
        attach('output_input', attachedTrack);
      }
    }
    const captureStream = (audio as HTMLAudioElement & { captureStream?: () => MediaStream })
      .captureStream;
    if (typeof captureStream !== 'function') {
      event('output', 'unavailable', undefined, 'VOICE_BENCHMARK_CAPTURE_STREAM_UNAVAILABLE');
      return;
    }
    let stream: MediaStream;
    try {
      stream = captureStream.call(audio);
    } catch {
      event('output', 'unavailable', undefined, 'VOICE_BENCHMARK_CAPTURE_STREAM_FAILED');
      return;
    }
    const track = stream.getAudioTracks().find((candidate) => candidate.readyState === 'live');
    if (!track) {
      stream.getTracks().forEach((candidate) => candidate.stop());
      event('output', 'unavailable', undefined, 'VOICE_BENCHMARK_OUTPUT_TRACK_UNAVAILABLE');
      return;
    }
    attach('output', track, stream);
  };

  const dispose = () => {
    if (disposal) return disposal;
    disposed = true;
    disposal = Promise.allSettled([
      Promise.resolve().then(() => {
        if (frame !== undefined) cancelAnimationFrame(frame);
        frame = undefined;
      }),
      Promise.resolve().then(() => remove('input')),
      Promise.resolve().then(() => remove('remote')),
      Promise.resolve().then(() => remove('output')),
      Promise.resolve().then(() => remove('output_input')),
      Promise.resolve().then(() => silentOutput?.disconnect()),
      Promise.resolve().then(async () => {
        if (!context) return;
        context.onstatechange = null;
        try {
          await context.close();
        } catch (error) {
          console.error(
            '[NaturalVoice] Benchmark context close failed',
            { state: context.state },
            error,
          );
          mark('benchmark.close_failed', undefined, 'VOICE_BENCHMARK_CLOSE_FAILED');
          throw error;
        }
      }),
    ]).then((results) => {
      const failures = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      );
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, 'VOICE_BENCHMARK_CLEANUP_FAILED');
    });
    return disposal;
  };

  return { attach, attachOutput, remove, resume, dispose };
}
