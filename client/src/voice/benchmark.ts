type Channel = 'input' | 'remote';
type Event = 'start' | 'end' | 'track_removed' | 'unavailable';
type Mark = (event: string, sampleIntervalMs?: number, errorCode?: string) => void;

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

  const event = (channel: Channel, name: Event, sampleIntervalMs?: number, errorCode?: string) =>
    mark(`benchmark.${channel}_${name}`, sampleIntervalMs, errorCode);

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
    if (!probe) return;
    probe.source.disconnect();
    probe.analyser.disconnect();
    probes.delete(channel);
    event(channel, 'track_removed');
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
    for (const [channel, probe] of probes) {
      try {
        probe.analyser.getFloatTimeDomainData(probe.samples);
        let sum = 0;
        for (const value of probe.samples) sum += value * value;
        const rms = Math.sqrt(sum / probe.samples.length);
        if (!probe.active && rms >= START_RMS) {
          probe.active = true;
          event(channel, 'start', interval);
        } else if (probe.active && rms < END_RMS) {
          probe.active = false;
          event(channel, 'end', interval);
        }
      } catch {
        event(channel, 'unavailable', interval, 'VOICE_BENCHMARK_SAMPLE_FAILED');
        remove(channel);
      }
    }
    if (probes.size) scheduleSample();
    else lastSample = undefined;
  };

  const attach = (channel: Channel, track: MediaStreamTrack | undefined) => {
    if (disposed) return;
    remove(channel);
    if (!track || track.readyState !== 'live' || typeof AudioContext === 'undefined') {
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
      const source = context.createMediaStreamSource(new MediaStream([track]));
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
      void resume();
      scheduleSample();
    } catch {
      event(channel, 'unavailable', undefined, 'VOICE_BENCHMARK_ATTACH_FAILED');
    }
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

  return { attach, remove, resume, dispose };
}
